import fs from 'node:fs';
import path from 'node:path';
import {AppError, probe, toolsFor} from './core.mjs';
import {backupPayload, prepareBackupRestore} from './backups.mjs';
import {readThumbnail} from './broadcast-images.mjs';
import {collectMigrationSidecars, restoreMigrationSidecars} from './migration-auxiliary.mjs';
import {validateMigrationInterface} from '../public/migration-preferences.js';

const invalid = () => new AppError('Os dados de migração são inválidos ou estão incompletos.');
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const safeId = value => typeof value === 'string' && /^[\w-]{1,100}$/.test(value) && !Object.hasOwn(Object.prototype,value);
const localKind = new Set(['media','download','recording']);
const choiceKey = value => typeof value === 'string' && /^(?:(?:recording|download):)?[\w-]{1,100}$/.test(value) && !Object.hasOwn(Object.prototype,value);
const shortText = (value,max) => typeof value === 'string' && value.trim() && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);

export function migrationMedia(manifest) {
  if (manifest?.kind !== 'streamland-migration' || manifest.version !== 1 || manifest.project?.scope !== 'all' ||
      !Array.isArray(manifest.choices) || !record(manifest.images) || !record(manifest.sidecars)) throw invalid();
  const seen = new Set();
  return manifest.choices.map(({id,filename,title,kind}) => {
    if (!choiceKey(id) || seen.has(id) || !localKind.has(kind) || !shortText(filename,255) ||
        filename !== path.win32.basename(filename) || !shortText(title,500)) throw invalid();
    seen.add(id);
    return {id,filename,title,kind};
  });
}

export async function collectMigration(store,vault,interfacePrefs) {
  const preferences = validateMigrationInterface(interfacePrefs);
  const project = backupPayload(store,vault,{scope:'all',interface:preferences});
  const data = project.data;
  const choices = [], sourceIds = new Map(), images = Object.create(null), files = [], imageSources = new Map();
  function registerVideo(id,original,title,kind) {
    if (!choiceKey(id) || !localKind.has(kind) || typeof original !== 'string' ||
        !(path.win32.isAbsolute(original) || path.posix.isAbsolute(original))) throw invalid();
    // Missing originals can still be relinked on the receiving machine.
    let identity = original;
    try { identity = fs.realpathSync(original); } catch {}
    if (process.platform === 'win32') identity = identity.toLowerCase();
    if (sourceIds.has(identity)) return sourceIds.get(identity);
    const filename = path.win32.basename(original);
    choices.push({id,filename,title:title || filename,kind});
    sourceIds.set(identity,id);
    return id;
  }
  async function addImage(key,file) {
    const actual = fs.realpathSync(file);
    if (!imageSources.has(actual)) {
      await readThumbnail(file);
      const name = 'blob-' + (files.length + 1);
      files.push({name,path:actual});
      imageSources.set(actual,name);
    }
    images[key] = imageSources.get(actual);
  }
  for (const media of data.media) {
    if (!safeId(media.id)) throw invalid();
    delete media.managedPath;
    if (media.source) continue;
    media.choiceId = registerVideo(media.id,media.path,media.title,'media');
    delete media.path;
    const file = path.join(store.directory,'thumbs',media.id + '.jpg');
    if (media.thumbnail && fs.existsSync(file)) await addImage('media:' + media.id,file);
  }
  for (const download of data.downloads || []) {
    if (!safeId(download.id)) throw invalid();
    if (download.status === 'completed') {
      const original = download.path || path.join(store.directory,'downloads',download.id,'video.mp4');
      download.choiceId = registerVideo('download:' + download.id,original,download.title,'download');
      const file = path.join(store.directory,'downloads',download.id,'thumb.jpg');
      if (download.thumbnail && fs.existsSync(file)) await addImage('download:' + download.id,file);
    }
    delete download.path;
    delete download.managedPath;
    delete download.linkedVideo;
  }
  for (const channel of data.channels) {
    if (!safeId(channel.id)) throw invalid();
    const fields = channel.broadcastDetails?.fields;
    if (fields?.thumbnail && !fields.thumbnail.startsWith('data:')) {
      await addImage('broadcast:' + channel.id,fields.thumbnail);
      fields.thumbnail = path.extname(fields.thumbnail).toLowerCase();
    }
  }
  // Tool executables belong to the destination OS. Never transfer or invoke source paths.
  for (const key of ['ffmpeg','ffprobe','ytdlp']) if (Object.hasOwn(data.settings,key)) data.settings[key] = '';
  const sidecars = await collectMigrationSidecars(store,vault,() => {throw invalid();},registerVideo);
  const manifest = {kind:'streamland-migration',version:1,project,interface:preferences,sidecars,choices,images};
  migrationMedia(manifest);
  return {manifest,files};
}

function validateDecisions(choices,decisions) {
  if (!record(decisions) || Object.keys(decisions).length !== choices.length) throw invalid();
  for (const {id} of choices) {
    if (!Object.hasOwn(decisions,id)) throw invalid();
    const value = decisions[id];
    if (value !== null && (!shortText(value,4096) || !path.isAbsolute(value))) throw invalid();
  }
}

function removeSkippedReferences(data,skipped,preferences) {
  const emptied = new Set();
  for (const playlist of data.playlists) {
    const original = playlist.mediaIds;
    if (!Array.isArray(original)) throw invalid();
    playlist.mediaIds = original.filter(id => !skipped.has(id));
    if (original.length && !playlist.mediaIds.length) emptied.add(playlist.id);
  }
  if (data.videoGroups && skipped.size) {
    for (const group of data.videoGroups) {
      if (!Array.isArray(group?.mediaIds)) throw invalid();
      group.mediaIds = group.mediaIds.filter(id => !skipped.has(id));
    }
    data.videoGroups = data.videoGroups.filter(group => group.mediaIds.length);
  }
  const invalidSource = item => skipped.has(item.mediaId) || emptied.has(item.playlistId);
  let removedPlans = 0;
  for (const [channelId,plan] of Object.entries(data.channelPlans || {})) {
    if (invalidSource(plan)) { delete data.channelPlans[channelId]; removedPlans++; }
  }
  const count = data.schedules.length;
  data.schedules = data.schedules.filter(item => !(['pending','starting'].includes(item.status) && invalidSource(item)));
  for (const schedule of data.schedules) schedule.armed = false;
  for (const key of ['go-streams-scenes-bumpers','go-streams-recorder-scenes-bumpers']) {
    const bumpers = preferences.studioStorage?.[key];
    if (bumpers) for (const phase of ['intro','outro']) if (skipped.has(bumpers[phase])) bumpers[phase] = '';
  }
  return {skippedMedia:skipped.size,removedPlans,removedSchedules:count-data.schedules.length};
}

export async function restoreMigrationContent(manifest,staged,store,vault,targetDirectory,finalDirectory = targetDirectory,decisions) {
  const choices = migrationMedia(manifest);
  validateDecisions(choices,decisions);
  const project = structuredClone(manifest.project), data = project.data;
  const preferences = validateMigrationInterface(manifest.interface);
  if (!record(data) || !record(data.settings) || !['channels','media','playlists','schedules'].every(key => Array.isArray(data[key]))) throw invalid();
  for (const key of ['ffmpeg','ffprobe','ytdlp']) if (Object.hasOwn(data.settings,key)) data.settings[key] = '';
  const usedChoices = new Set(), probes = new Map(), archiveImages = new Set();
  function selection(id) {
    if (!choiceKey(id) || !Object.hasOwn(decisions,id)) throw invalid();
    usedChoices.add(id);
    return decisions[id];
  }
  async function video(file) {
    if (!probes.has(file)) probes.set(file,await probe(file,toolsFor({}).ffprobe));
    return probes.get(file);
  }
  async function image(key,relative,install = true) {
    const blob = manifest.images[key];
    if (!blob) return false;
    if (typeof blob !== 'string' || !staged.has(blob)) throw invalid();
    archiveImages.add(key);
    if (!install) return false;
    const destination = path.join(targetDirectory,relative);
    await fs.promises.mkdir(path.dirname(destination),{recursive:true});
    try { await fs.promises.copyFile(staged.get(blob),destination,fs.constants.COPYFILE_EXCL); }
    catch { throw new AppError('Não foi possível copiar um ficheiro da migração.'); }
    await readThumbnail(destination);
    return true;
  }
  const skipped = new Set(), mediaToKeep = [];
  for (const entry of data.media) {
    if (!safeId(entry.id) || entry.managedPath !== undefined) throw invalid();
    if (!entry.source) {
      if (entry.path !== undefined) throw invalid();
      const selected = selection(entry.choiceId);
      delete entry.choiceId;
      if (selected === null) {
        skipped.add(entry.id);
        await image('media:' + entry.id,'',false);
        continue;
      }
      const metadata = await video(selected);
      const sameVideo = entry.size === metadata.size && entry.duration === metadata.duration;
      entry.thumbnail = await image('media:' + entry.id,path.join('thumbs',entry.id + '.jpg'),sameVideo);
      Object.assign(entry,metadata);
    }
    mediaToKeep.push(entry);
  }
  data.media = mediaToKeep;
  let skippedDownloads = 0;
  for (const d of data.downloads || []) {
    if (!safeId(d.id) || d.path !== undefined || d.managedPath !== undefined) throw invalid();
    delete d.linkedVideo;
    if (d.status === 'completed') {
      const selected = selection(d.choiceId);
      delete d.choiceId;
      const key = 'download:' + d.id;
      if (selected === null) {
        await image(key,'',false);
        d.status = 'interrupted'; d.thumbnail = false; d.mediaId = null; d.progress = 0;
        d.error = 'Vídeo ignorado na migração.'; skippedDownloads++;
      } else {
        const metadata = await video(selected);
        const sameVideo = d.size === metadata.size && d.duration === metadata.duration;
        d.thumbnail = await image(key,path.join('downloads',d.id,'thumb.jpg'),sameVideo);
        Object.assign(d,metadata,{linkedVideo:true});
      }
    }
    if (skipped.has(d.mediaId)) d.mediaId = null;
  }
  for (const channel of data.channels) {
    if (!safeId(channel.id)) throw invalid();
    const fields = channel.broadcastDetails?.fields;
    if (!fields?.thumbnail || fields.thumbnail.startsWith('data:')) continue;
    if (!['.jpg','.jpeg','.png'].includes(fields.thumbnail)) throw invalid();
    const relative = path.join('broadcast-images','channel-' + channel.id + fields.thumbnail);
    if (!(await image('broadcast:' + channel.id,relative))) throw invalid();
    fields.thumbnail = path.join(finalDirectory,relative);
  }
  if (Object.keys(manifest.images).length !== archiveImages.size ||
      new Set(Object.values(manifest.images)).size !== staged.size) throw invalid();
  const summary = {...removeSkippedReferences(data,skipped,preferences),skippedDownloads};
  const restored = prepareBackupRestore(project,store.data,vault,targetDirectory);
  for (const row of manifest.sidecars.recordings || []) selection(row.choiceId);
  if (usedChoices.size !== choices.length) throw invalid();
  await restoreMigrationSidecars(manifest.sidecars,vault,targetDirectory,finalDirectory,() => {throw invalid();},restored.data.channels,decisions);
  return {data:restored.data,interface:preferences,summary};
}
