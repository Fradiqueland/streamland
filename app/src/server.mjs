import {googleErrors} from './youtube-oauth.mjs';
import {ChannelLogin} from './channel-login.mjs';
import {connectAccounts} from './connect-accounts.mjs';
import {BulkPublication} from './bulk-publication.mjs';
import {thumbnailPreview} from './broadcast-images.mjs';
import {BroadcastDetails} from './broadcast-details.mjs';
import {prepareOverlays,assetFile} from './overlays.mjs';
import {exportBackup,decryptBackup,prepareBackupRestore} from './backups.mjs';
import {MigrationSessions,activeProfile} from './migration-session.mjs';
import {restoreMigrationContent} from './migration-content.mjs';
import {RemoteSources} from './remote-sources.mjs';
import {LiveCapture} from './live-capture.mjs';
import {UnifiedChat} from './unified-chat.mjs';
import {LocalRecordings} from './local-recordings.mjs';
import {CaptureFeeds} from './capture-feeds.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {APP_VERSION, APP_EDITION} from './version.mjs';
import {nativePicker,nativeDirectoryPicker,showInFolder,openBrowser,defaultDataDirectory,showStartupError} from './desktop.mjs';
import { AppError, Store, Vault, Studio, isVideoPath, toolsFor, runProcess, atomicWrite } from './core.mjs';
import { validateEncoding } from './encoding.mjs';
import {operationSettings, validateOperations} from './operations.mjs';
import { Downloads } from './downloads.mjs';
import { Notifications } from './notifications.mjs';
import {handoff,ready} from './component-store.cjs';
import {DependencyChecks} from './dependency-check.mjs';
import {Updates} from './updates.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.ico': 'image/vnd.microsoft.icon', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png':'image/png', '.gif':'image/gif', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v':'video/mp4', '.mkv':'video/x-matroska', '.avi':'video/x-msvideo', '.ts':'video/mp2t' };
async function videosInFolder(directory, prefix) {
  const paths = [];
  const folders = [directory];
  let skipped = 0;
  while (folders.length) {
    const folder = folders.pop();
    let entries;
    try {
      entries = await fs.promises.readdir(folder, {withFileTypes:true});
    } catch (err) {
      if (!['EACCES','EPERM','ENOENT','ENOTDIR'].includes(err.code)) throw err;
      skipped++;
      continue;
    }
    for (const entry of entries) {
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) folders.push(file);
      else if (entry.isFile() && isVideoPath(file) && entry.name.toLowerCase().startsWith(prefix)) {
        if (/[\r\n]/.test(file)) skipped++;
        else paths.push(file);
      }
    }
  }
  paths.sort((a,b) => a.localeCompare(b, undefined, {numeric:true}));
  return {paths, skipped};
}
function csvCell(value) {
  let s = String(value ?? ''); if (/^[\s]*[=+@-]/.test(s) || /^[\t\r\n]/.test(s)) s = "'" + s;
  return `"${s.replaceAll('"', '""')}"`;
}
function json(res, value, status = 200) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); }
async function readJson(req,limit=1024*1024) {
  if (req.headers['content-type']?.split(';',1)[0].trim().toLowerCase() !== 'application/json') throw new AppError('É necessário enviar JSON.', 415);
  const chunks=[];let size=0;for await(const chunk of req){const data=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);size+=data.length;if(size>limit)throw new AppError('Pedido demasiado grande.',413);chunks.push(data);}
  const body=Buffer.concat(chunks).toString('utf8');
  try { const value = JSON.parse(body || '{}'); if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(); return value; } catch { throw new AppError('JSON inválido.'); }
}
function serveFile(req, res, file, contentType) {
  let stat; try { stat = fs.statSync(file); } catch { throw new AppError('Ficheiro não encontrado.', 404); }
  if (!stat.isFile()) throw new AppError('Ficheiro não encontrado.', 404);
  const range = mediaRange(req, res, stat.size, contentType || mime[path.extname(file).toLowerCase()] || 'application/octet-stream');
  if (!range) return;
  const stream = fs.createReadStream(file, range); stream.on('error', () => res.destroy()); res.on('close', () => stream.destroy()); stream.pipe(res);
}
function mediaRange(req, res, size, contentType) {
  const headers = { 'Content-Type': contentType, 'Accept-Ranges': 'bytes' };
  let start = 0, end = size - 1, status = 200;
  if (req.headers.range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (m && !m[1]) start = Math.max(0, size - Number(m[2]));
    if (m && m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(Number(m[2]), end); }
    if (!m || !m[1] && !m[2] || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return null;
    }
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`; status = 206;
  }
  headers['Content-Length'] = Math.max(0, end - start + 1); res.writeHead(status, headers);
  if (req.method === 'HEAD' || !size) { res.end(); return null; }
  return {start, end};
}
export async function createApplication({ directory = process.env.GO_STREAMS_DATA || defaultDataDirectory(root), port = 4317, portableVault, picker = nativePicker, folderPicker = nativeDirectoryPicker, clock = true, listen = true, downloadOptions, notificationOptions, updateOptions, dependencyOptions, remoteOptions, liveOptions, chatOptions, channelRequest, facebookLiveRequest = fetch } = {}) {
  const dependencies = new DependencyChecks({...dependencyOptions,directory});
  let store, vault, studio, downloads, notifications, updates, remoteSources, chat, recordings, feeds, details, bulk, login;
  const profileBase=path.resolve(directory), migrations=new MigrationSessions();
  directory=activeProfile(profileBase);
  let writing=0, migrationTask;
  const idleForMigration=()=>writing===1 && !shuttingDown && !restoring && !studio.closing && !studio.importingProject &&
    !studio.pendingImports.size && !studio.pendingPreparations.size && !studio.pendingOperations.size && !studio.tickTask &&
    ![...studio.jobs.values()].some(job=>!job.ended) && !downloads.active.size && !downloads.manualImports.size &&
    !feeds.active.size && !recordings.active.size && !recordings.finalizing.size && !details.applying.size &&
    !notifications.processing && !notifications.testing && !updates.operation && !chat.auth.operations.size &&
    !chat.auth.refreshing.size && !chat.auth.publication.refreshes.size && !chat.auth.publication.facebookPreparations.size;
  async function migrate(operation) {
    if (!idleForMigration()) throw new AppError('Termine as transmissões e aguarde as operações em curso antes da migração.',409);
    restoring=true;
    try { migrationTask=operation();return await migrationTask; }
    finally { migrationTask=null;restoring=false; }
  }
  const token = crypto.randomBytes(32).toString('hex'); let base = '', shuttingDown = false, restoring = false, healthCache, lastToolCheck = 0;
  const handler = async (req, res) => {
    let tracksWrite=false;
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self)');
    try {
      if (req.headers.host !== new URL(base).host) throw new AppError('Host recusado.', 403);
      if (req.headers.origin && req.headers.origin !== base) throw new AppError('Origem recusada.', 403);
      const url = new URL(req.url, base); const pathname = url.pathname;
      if (!['GET','HEAD'].includes(req.method) || pathname.startsWith('/oauth/')) { writing++;tracksWrite=true; }
      if (restoring && pathname.startsWith('/oauth/')) throw new AppError('A migração está em curso.',409);
      if(pathname.startsWith('/source/'))return await remoteSources.handle(req,res);
      if (pathname === '/oauth/channel' && req.method === 'GET') {
        const activeStudio=studio, publication=chat.auth.publication;
        const feedback = await login.callback(url.searchParams,(item,signal)=>connectAccounts(item,activeStudio,publication,facebookLiveRequest,signal));
        res.writeHead(200, {'Content-Type':'text/plain; charset=utf-8'});
        return res.end('Streamland · ' + feedback);
      }
      if(pathname==='/oauth/youtube'&&req.method==='GET'){
        try { await chat.auth.callback(url.searchParams); }
        catch(error) {
          res.writeHead(error instanceof AppError ? error.status : 500,{'Content-Type':'text/plain; charset=utf-8'});
          return res.end(error instanceof AppError ? error.message : googleErrors.unknown);
        }
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});return res.end('<!doctype html><html lang="en"><title>Streamland — Account connected</title><h1>YouTube account connected</h1><p>You can close this tab and return to Streamland.</p></html>');
      }
      if (req.method === 'GET' && pathname === '/' && url.searchParams.get('launch') === token) {
        res.setHeader('Set-Cookie', `go_streams=${token}; HttpOnly; SameSite=Strict; Path=/`); res.writeHead(303, { Location: '/' }); return res.end();
      }
      const cookie = req.headers.cookie?.split(';').map(c => c.trim()).find(c => c.startsWith('go_streams='))?.slice(11);
      if (cookie !== token) { res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Abra o Streamland pelo seu iniciador para entrar nesta sessão local.'); }
      if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-go-streams'] !== '1') throw new AppError('Pedido recusado.', 403);
      if (shuttingDown) throw new AppError('A aplicação está a encerrar.', 503);
      if(restoring&&!['GET','HEAD'].includes(req.method)&&pathname!=='/api/shutdown')throw new AppError('Aguarde o restauro da cópia de segurança.',409);
      if (pathname==='/api/migration/inspect' && req.method==='POST') {
        if (req.headers['content-type']?.split(';')[0]!=='application/octet-stream') throw new AppError('Selecione um ficheiro de migração.',415);
        const encoded=req.headers['x-streamland-password'];
        if (typeof encoded!=='string' || encoded.length>5600 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(encoded)) throw new AppError('Introduza a palavra-passe da migração.');
        return json(res,await migrations.inspect(req,Buffer.from(encoded,'base64').toString('utf8')));
      }
      const liveChunk = /^\/api\/live\/([\w-]+)\/chunks$/.exec(pathname);
      const captureChunk=/^\/api\/capture\/([\w-]+)\/chunks$/.exec(pathname);
      if(captureChunk&&req.method==='POST')return json(res,await feeds.ingest(captureChunk[1],url.searchParams.get('sequence'),req));
      if (liveChunk && req.method === 'POST') return json(res, await studio.liveCapture.ingest(liveChunk[1], url.searchParams.get('sequence'), req));
      const recordingChunk = /^\/api\/recordings\/([\w-]+)\/chunks$/.exec(pathname);
      if(recordingChunk&&req.method==='POST')return json(res,await recordings.ingest(recordingChunk[1],url.searchParams.get('sequence'),req));
      const broadcastRoute=/^\/api\/channels\/([\w-]+)\/details(?:\/(apply|choices))?$/.exec(pathname);
      const bulkBase='/api/broadcast-batches';
      const batchRoute=/^\/api\/broadcast-batches\/([a-f0-9-]{36})(?:\/(apply|recheck))?$/.exec(pathname);
      const accountRoute=/^\/api\/channels\/([\w-]+)\/publication-account(?:\/(authorize|facebook|forget))?$/.exec(pathname);
      const projectRequest=['/api/media/remove-selected','/api/media/links','/api/start','/api/import'].includes(pathname) || pathname==='/api/playlists' || /^\/api\/(?:playlists\/[\w-]+|jobs\/[\w-]+\/configuration)$/.test(pathname);
      const limit=pathname==='/api/backups/restore'||pathname.startsWith('/api/migration/')||projectRequest?24*1024*1024:pathname==='/api/settings'||broadcastRoute||pathname===bulkBase?6*1024*1024:1024*1024;
      const body = !['GET', 'HEAD'].includes(req.method) ? await readJson(req,limit) : {};
      if (shuttingDown) throw new AppError('A aplicação está a encerrar.', 503);
      if(restoring&&!['GET','HEAD'].includes(req.method)&&pathname!=='/api/shutdown')throw new AppError('Aguarde o restauro da cópia de segurança.',409);
      if (pathname === '/api/channel-login/providers' && req.method === 'GET') return json(res, await login.providers());
      if (pathname === '/api/channel-login/service/providers' && req.method === 'GET') return json(res, {edition:login.edition, ...await login.providers()});
      if (pathname === '/api/channel-login' && req.method === 'POST') return json(res, login.start(body.provider, new URL(base).port,body.connect===true,body.locale,body.businessPages===true));
      const loginRoute = /^\/api\/channel-login\/([A-Za-z0-9_-]{43})$/.exec(pathname);
      if (loginRoute && req.method === 'GET') return json(res, login.status(loginRoute[1]));
      if (loginRoute && req.method === 'DELETE') { login.discard(loginRoute[1]); return json(res,{ok:true}); }
      if (pathname === '/api/ready' && req.method === 'GET') { res.setHeader('X-Go-Streams-Ready', '1'); return json(res, { ready: true }); }
      if(pathname==='/api/capture/start'&&req.method==='POST')return json(res,feeds.create(body),201);
      const captureStop=/^\/api\/capture\/([\w-]+)\/stop$/.exec(pathname);
      if(captureStop&&req.method==='POST'){await feeds.stop(captureStop[1]);return json(res,{ok:true});}
      if (pathname === '/api/live/start' && req.method === 'POST') return json(res, await studio.liveCapture.start(body), 201);
      const liveStop = /^\/api\/live\/([\w-]+)\/stop$/.exec(pathname);
      if (liveStop && req.method === 'POST') { studio.liveCapture.stop(liveStop[1]); return json(res, {ok:true}); }
      if (pathname === '/api/state' && req.method === 'GET') {
        const state=studio.state();
        for(const [index,channel] of state.channels.entries()) {
          const identity=chat.auth.publication.identity(channel);
          if (identity) channel.connectedAccount=identity.name;
          channel.autoDestination = studio.automaticDestination(store.data.channels[index]);
        }
        return json(res, {...state,edition:APP_EDITION,dependencyStatus:dependencies.state,updateStatus:updates.state(),chat:chat.state(),recordings:recordings.state(),recordingPreferences:{...recordings.preferences}});
      }
      if(pathname==='/api/recordings/preferences'&&req.method==='PUT')return json(res,recordings.configure(body));
      if(pathname==='/api/recordings/pick-directory'&&req.method==='POST'){
       const initial=recordings.validDirectory(body.directory)&&fs.existsSync(body.directory)?body.directory:recordings.root;
       const directory=await folderPicker({directory:initial});if(directory!==null&&!recordings.validDirectory(directory))throw new AppError('The folder picker returned an invalid path.');
       return json(res,{directory});
      }
      if(pathname==='/api/recordings/start'&&req.method==='POST')return json(res,recordings.start(body),201);
      const removeRecording=/^\/api\/recordings\/([\w-]+)$/.exec(pathname);
      if(removeRecording&&req.method==='DELETE')return json(res,recordings.remove(removeRecording[1],{confirmed:body.confirmed===true}));
      const recordingFile=/^\/api\/recordings\/([\w-]+)\/(finish|file)$/.exec(pathname);
      if(recordingFile&&recordingFile[2]==='finish'&&req.method==='POST')return json(res,await recordings.finish(recordingFile[1],{discardEmpty:body.discardEmpty===true}));
      if(recordingFile&&recordingFile[2]==='file'&&['GET','HEAD'].includes(req.method)){const file=recordings.media(recordingFile[1]),ext=path.extname(file),audio=recordings.items.find(item=>item.id===recordingFile[1])?.kind==='audio';res.setHeader('Content-Disposition',`attachment; filename="Streamland-${recordingFile[1]}${ext}"`);return serveFile(req,res,file,ext==='.m4a'?'audio/mp4':ext==='.mp4'?'video/mp4':audio?'audio/webm':'video/webm');}
      if(pathname===bulkBase && req.method==='GET')return json(res,{channels:bulk.destinations()});
      if(pathname===bulkBase && req.method==='POST')return json(res,bulk.prepare(body),202);
      if(batchRoute){
        const [,id,action]=batchRoute;
        if(!action && req.method==='GET')return json(res,bulk.view(bulk.get(id)));
        if(action==='recheck' && req.method==='POST')return json(res,bulk.recheck(id),202);
        if(action==='apply' && req.method==='POST')return json(res,bulk.start(id,body),202);
      }
      if(accountRoute){
        const [,id,action]=accountRoute, c=details.channel(id), manager=chat.auth.publication;
        if(!['YouTube','Facebook'].includes(c.platform))throw new AppError('Campo indisponível nesta plataforma.');
        if(!action && req.method==='GET'){
          const google=c.platform==='YouTube'?chat.auth.data.settings.YouTube:null;
          return json(res,{linked:manager.identity(c),accounts:manager.available(c.platform),pending:manager.isPending(c.id),
            configured:c.platform==='Facebook'||Boolean(google?.clientId),...(c.platform==='YouTube'?{clientId:google?.clientId||'',
            hasClientSecret:Boolean(google?.clientSecret),authorizationError:manager.authorizationErrors.get(c.id)||''}:{})});
        }
        if(details.applying.has(id))throw new AppError('Aguarde a aplicação das definições.',409);
        if(!action && req.method==='PUT')return json(res,{linked:manager.bind(c,body.accountId)});
        if(action==='authorize' && req.method==='POST' && c.platform==='YouTube')return json(res,manager.begin(c));
        if (action==='facebook' && req.method==='POST' && c.platform==='Facebook' && body.loginState) {
          const page=login.selected(body.loginState, c.platform, body.accountId);
          bindPage(c, page);
          login.discard(body.loginState);
          return json(res,{linked:manager.identity(c)});
        }
        if(action==='facebook' && req.method==='POST' && c.platform==='Facebook')return json(res,{linked:await manager.connectPage(c,body.pageToken)});
        if(action==='forget' && req.method==='POST' && body.confirmed===true && manager.identity(c)?.id===body.accountId){
         manager.forget(c.platform,body.accountId);return json(res,{ok:true});
        }
      }
      if (broadcastRoute) {
        const [,id,action]=broadcastRoute;
        if (!action && req.method==='GET') return json(res,{...details.get(id),publicationAccount:chat.auth.publication.identity(details.channel(id))});
        if (!action && req.method==='PUT') return json(res,details.save(id,body));
        if (action==='apply' && req.method==='POST') return json(res,await details.apply(id,body));
        if (action==='choices' && req.method==='GET') return json(res,await details.choices(id,Object.fromEntries(url.searchParams)));
      }
      if(pathname==='/api/chat'&&req.method==='GET')return json(res,chat.state());
      if(pathname==='/api/chat/settings'&&req.method==='PUT')return json(res,chat.auth.configure(body.provider,body));
      if(pathname==='/api/chat/authorize'&&req.method==='POST')return json(res,await chat.auth.begin(body.provider,{broadcast:body.broadcast===true}));
      if(pathname==='/api/chat/account/disconnect'&&req.method==='POST'){chat.disconnectAccount(body.provider);return json(res,{ok:true});}
      if(pathname==='/api/chat/connect'&&req.method==='POST')return json(res,await chat.connect(body));
      if(pathname==='/api/chat/disconnect'&&req.method==='POST'){chat.disconnect(body.connectionId);return json(res,{ok:true});}
      if(pathname==='/api/chat/send'&&req.method==='POST')return json(res,await chat.send(body));
      if (pathname === '/api/health' && req.method === 'GET') {
        if (!healthCache || (url.searchParams.get('refresh') === '1' && Date.now() - lastToolCheck >= 10000)) {
          lastToolCheck = Date.now();
          healthCache = Promise.all(['ffmpeg', 'ffprobe','ytdlp'].map(async key => { try { const command = toolsFor(dependencies.tools(store.data.settings))[key]; const r = await runProcess(command, [key==='ytdlp'?'--version':'-version'], { timeout: 10000 }); return [key, { available: true, version: r.stdout.split(/\r?\n/)[0] }]; } catch (e) { return [key, { available: false, error: e.message }]; } })).then(results => ({ tools: Object.fromEntries(results), version: APP_VERSION, platform: os.platform(), secureStorage: process.platform === 'win32' && !portableVault ? 'Windows DPAPI' : 'Chave local privada', dataDirectory: directory }));
        }
        return json(res, await healthCache);
      }
      if (pathname === '/api/dependencies/check' && req.method === 'POST') return json(res,await dependencies.check(false));
      if (pathname === '/api/dependencies/update-all' && req.method === 'POST') {
        const result = await dependencies.installAll();
        healthCache = null;
        return json(res,result);
      }
      if(pathname==='/api/updates'&&req.method==='PUT')return json(res,updates.save(body));
      if(pathname==='/api/updates/check'&&req.method==='POST')return json(res,await updates.check());
      if(pathname==='/api/updates/download'&&req.method==='POST')return json(res,await updates.download({reuseCached:true}));
      if(pathname==='/api/media/links'&&req.method==='POST')return json(res,studio.saveLinks(body),201);
      if(pathname==='/api/media/link'&&req.method==='POST')return json(res,await studio.importRemote(body),201);
      if (pathname === '/api/media/import' && req.method === 'POST') return json(res, await studio.importMedia(body.paths,{convert:body.convert===true}));
      if (pathname === '/api/import' && req.method === 'POST') return json(res, await studio.importProject(body));
      if (pathname === '/api/downloads/pick-directory' && req.method === 'POST') {
        return json(res,{directory:await downloads.pickDirectory(folderPicker)});
      }
      const revealDownload = /^\/api\/downloads\/([\w-]+)\/reveal$/.exec(pathname);
      if (revealDownload && req.method === 'POST') {
        const file = downloads.file(revealDownload[1]);
        if (!fs.statSync(file,{throwIfNoEntry:false})?.isFile()) throw new AppError('O ficheiro de vídeo já não está nesta pasta.',404);
        try { await (downloadOptions?.revealFile || showInFolder)(file); }
        catch { throw new AppError('Não foi possível abrir a pasta do vídeo.'); }
        return json(res,{ok:true});
      }
      if (pathname === '/api/downloads' && req.method === 'POST') return json(res,downloads.start(body),202);
      const downloadAction=/^\/api\/downloads\/([\w-]+)\/(import|media|thumb)$/.exec(pathname);
      if(downloadAction&&req.method==='POST'&&downloadAction[2]==='import')return json(res,await downloads.addToLibrary(downloadAction[1]));
      if(downloadAction&&['GET','HEAD'].includes(req.method)&&downloadAction[2]!=='import')return serveFile(req,res,downloads.file(downloadAction[1],downloadAction[2]==='thumb'));
      const cancelDownload = /^\/api\/downloads\/([\w-]+)\/cancel$/.exec(pathname);
      if (cancelDownload && req.method==='POST') { downloads.cancel(cancelDownload[1]); return json(res,{ok:true}); }
      const removeDownload = /^\/api\/downloads\/([\w-]+)$/.exec(pathname);
      if(removeDownload && req.method==='DELETE'){downloads.remove(removeDownload[1]);return json(res,{ok:true});}
      if (pathname === '/api/notifications' && req.method==='PUT') return json(res,notifications.save(body));
      if (pathname === '/api/notifications/test' && req.method==='POST') {const result=await notifications.test(body.confirmed);return json(res,result,result.ok?200:400);}
      if(pathname==='/api/publication-thumbnail/pick'&&req.method==='POST'){
       const [file]=await picker({kind:'thumbnail'});
       return json(res,file?{path:file,preview:await thumbnailPreview(file)}:{path:null});
      }
      if(pathname==='/api/publication-thumbnail/preview'&&req.method==='POST'){
       if(typeof body.path!=='string'||body.path.startsWith('data:'))throw new AppError('Indique o caminho completo da miniatura original.');
       return json(res,{preview:await thumbnailPreview(body.path)});
      }
      if (pathname === '/api/media/pick-folder' && req.method === 'POST') {
        const directory = await folderPicker({kind:'videos'});
        if (!directory) return json(res, {paths:[], cancelled:true});
        if (!path.isAbsolute(directory)) throw new AppError('The folder picker returned an invalid path.');
        return json(res, await videosInFolder(directory, String(body.prefix || '').trim().toLowerCase()));
      }
      if (pathname === '/api/media/pick' && req.method === 'POST') return json(res, { paths: await picker() });
      if (pathname === '/api/channels' && req.method === 'POST') return json(res, { id: await saveChannel(body) }, 201);
      if (pathname === '/api/channel-groups' && req.method === 'POST') return json(res, studio.saveChannelGroup(body.name, undefined, body.channelIds), 201);
      if (pathname === '/api/channel-group-memberships' && req.method === 'PUT') return json(res, studio.moveChannelsToGroup(body.channelIds,body.groupId));
      const channelGroup = /^\/api\/channel-groups\/([\w-]+)$/.exec(pathname);
      if (channelGroup && req.method === 'PATCH') return json(res, studio.saveChannelGroup(body.name, channelGroup[1]));
      if (channelGroup && req.method === 'DELETE') {
        studio.removeChannelGroup(channelGroup[1]);
        return json(res, { ok: true });
      }
      const facebookStream = /^\/api\/channels\/([\w-]+)\/facebook-stream$/.exec(pathname);
      if (facebookStream && req.method === 'POST') {
        const channel=chat.auth.publication.checkChannel(facebookStream[1],'Facebook');
        if (!chat.auth.publication.identity(channel)) throw new AppError('Autorize a conta deste destino.',401);
        if (studio.busyChannel(channel.id)) throw new AppError('Pare a transmissão antes de editar o canal.',409);
        store.update(s=>{s.channels.find(c=>c.id===channel.id).facebookAuto=true;});
        return json(res,{ready:true});
      }
      const streamCredentials = /^\/api\/channels\/([\w-]+)\/stream-credentials$/.exec(pathname);
      if (streamCredentials && req.method === 'PUT') {
        const channel = details.channel(streamCredentials[1]);
        if (channel.platform !== body.platform || channel.secret) throw new AppError('O destino mudou. Atualize a lista.',409);
        if (!body.key || !body.url) throw new AppError('Configure a chave de transmissão deste canal.');
        studio.saveChannel({name:channel.name,platform:channel.platform,url:body.url,key:body.key},channel.id);
        chat.syncChannel(channel.id);
        return json(res,{ok:true});
      }
      const membership = /^\/api\/channels\/([\w-]+)\/group$/.exec(pathname);
      if (membership && req.method === 'PUT') return json(res, studio.moveChannelToGroup(membership[1], body.groupId));
      const plan=/^\/api\/channels\/([\w-]+)\/(plan|start)$/.exec(pathname);
      if(plan&&req.method==='PUT'&&plan[2]==='plan')return json(res,studio.saveChannelPlan(plan[1],body));
      if(plan&&req.method==='POST'&&plan[2]==='start')return json(res,{jobs:await studio.startChannelPlan(plan[1],body)});
      const reconfigure=/^\/api\/jobs\/([\w-]+)\/configuration$/.exec(pathname);
      if(reconfigure&&req.method==='PUT')return json(res,await studio.reconfigure(reconfigure[1],body));
      const playlistName=/^\/api\/playlists\/([\w-]+)\/name$/.exec(pathname);
      if(playlistName&&req.method==='PUT')return json(res,studio.renamePlaylist(playlistName[1],body.name));
      if (pathname === '/api/playlists' && req.method === 'POST') return json(res, { id: studio.savePlaylist(body) }, 201);
      if (pathname === '/api/media/remove-selected' && req.method === 'POST') {
        return json(res, studio.removeMedia(body.ids, {detachFromPlaylists:body.detachFromPlaylists === true, playlistIds:body.playlistIds ?? []}));
      }
      const entity = /^\/api\/(channels|playlists|media|schedules)\/([\w-]+)$/.exec(pathname);
      if (entity && req.method === 'DELETE') {
        const before=store.data;
        studio.remove(entity[1],entity[2],{detachFromPlaylists:body.detachFromPlaylists===true});
        if (entity[1]==='channels') {
          try { detachChannelAccount(entity[2]); }
          catch (error) {
            store.update(s=>{s.channels=before.channels;if(before.channelPlans)s.channelPlans=before.channelPlans;});
            throw error;
          }
          chat.syncChannel(entity[2]);
        }
        return json(res,{ok:true});
      }
      if (entity && req.method === 'PUT' && entity[1] === 'channels') { const id=await saveChannel(body, entity[2]);chat.syncChannel(id);return json(res, { id }); }
      if (entity && req.method === 'PUT' && entity[1] === 'playlists') return json(res, { id: studio.savePlaylist(body, entity[2]) });
      if (entity && req.method === 'PUT' && entity[1] === 'media') { studio.renameMedia(entity[2], body.title); return json(res, { ok: true }); }
      if (entity && req.method === 'PUT' && entity[1] === 'schedules') return json(res,studio.schedule(body,entity[2]));
      if (pathname === '/api/start' && req.method === 'POST') return json(res, { jobs: await studio.start(body) });
      const stop = /^\/api\/jobs\/([\w-]+)\/stop$/.exec(pathname);
      if (stop && req.method === 'POST') { studio.stop(stop[1]); return json(res, { ok: true }); }
      const control = /^\/api\/jobs\/([\w-]+)\/(pause|resume|restart)$/.exec(pathname);
      if (control && req.method === 'POST') {
        if (control[2] === 'pause') { studio.pause(control[1]); return json(res, { ok: true }); }
        if (control[2] === 'restart') return json(res,{jobs:await studio.restart(control[1],body.confirmed)});
        return json(res, studio.resume(control[1], body.confirmed));
      }
      if (pathname === '/api/history' && req.method === 'DELETE') { store.update(s => { s.history = []; }); return json(res, { ok: true }); }
      if (pathname === '/api/history.csv' && req.method === 'GET') {
        const columns = ['kind','platform','video','sequence','cycle','time', 'level', 'channel', 'playlist', 'started', 'ended', 'elapsed', 'result', 'retries', 'message', 'detail'];
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="streamland-history.csv"' });
        return res.end('\uFEFF' + [columns, ...store.data.history.map(row => columns.map(key => row[key]))].map(row => row.map(csvCell).join(';')).join('\r\n'));
      }
      if (pathname === '/api/stop-all' && req.method === 'POST') { for (const job of studio.jobs.values()) studio.stop(job.id); return json(res, { ok: true }); }
      if (pathname === '/api/schedules' && req.method === 'POST') return json(res, studio.schedule(body), 201);
      if (pathname === '/api/schedules' && req.method === 'DELETE') { if(store.data.schedules.some(s=>s.status==='starting'))throw new AppError('Aguarde o agendamento que está a iniciar.',409);store.update(s=>{s.schedules=[];});return json(res,{ok:true}); }
      const arm = /^\/api\/schedules\/([\w-]+)\/arm$/.exec(pathname);
      if (arm && req.method === 'POST') { studio.arm(arm[1], body.armed, body.confirmed); return json(res, { ok: true }); }
      const cancelConversion=/^\/api\/media-operations\/([\w-]+)\/cancel$/.exec(pathname);
      if(cancelConversion&&req.method==='POST'){studio.cancelMediaOperation(cancelConversion[1]);return json(res,{ok:true},202);}
      if (pathname === '/api/normalize' && req.method === 'POST') return json(res, await studio.normalize(body.mediaId));
      if (pathname === '/api/settings' && req.method === 'PUT') {
        const values = {};
        const changingTools = ['ffmpeg','ffprobe','ytdlp'].some(key => body[key] !== undefined && body[key] !== (store.data.settings[key] || ''));
        const guardToolChange = () => {
          if (changingTools && (feeds.active.size || recordings.active.size || recordings.finalizing.size || [...studio.jobs.values()].some(job => job.sourceType === 'live' && !job.ended))) throw new AppError('Finish live capture and local recordings before changing application tools.',409);
        };
        guardToolChange();
        for (const key of ['ffmpeg', 'ffprobe','ytdlp']) {
          if(body[key]===undefined)continue;
          const v = body[key]; if (typeof v !== 'string' || v.length > 3000 || /[\x00-\x1f]/.test(v)) throw new AppError('Caminho inválido.');
          if (v && (!path.isAbsolute(v) || !fs.existsSync(v) || !fs.statSync(v).isFile())) throw new AppError('Indique um caminho absoluto para uma ferramenta existente.');
          values[key] = v;
        }
        if (body.encoding !== undefined) values.encoding = validateEncoding(body.encoding);
        if (body.operations !== undefined) {
          values.operations = validateOperations(body.operations);
          if (values.operations.persistSchedules && !operationSettings(store.data.settings).persistSchedules && body.confirmed !== true) throw new AppError('Confirme a manutenção dos agendamentos ativos ao reabrir.');
        }
        if(body.overlays!==undefined){
          let finish;const pending=new Promise(resolve=>{finish=resolve;});studio.pendingImports.add(pending);
          try{values.overlays=await prepareOverlays(body.overlays,directory,runProcess,()=>toolsFor(dependencies.tools(store.data.settings)).ffprobe,()=>shuttingDown);}finally{studio.pendingImports.delete(pending);finish();}
        }
        guardToolChange();
        store.update(s => { s.settings = {...s.settings,...values}; }); healthCache = null; return json(res, { ok: true });
      }
      if(pathname==='/api/backups/export'&&req.method==='POST')return json(res,await exportBackup(store,vault,body));
      if (pathname==='/api/migration/export' && req.method==='POST') return json(res,await migrate(()=>migrations.export(store,vault,body)));
      const migrationFile=/^\/api\/migration\/files\/([\da-f-]{36})$/.exec(pathname);
      if (migrationFile && ['GET','HEAD'].includes(req.method)) {
        const entry=migrations.download(migrationFile[1]);
        res.once('close',entry.release);
        res.setHeader('Content-Disposition','attachment; filename="Streamland-Migration.streamland"');
        try { return serveFile(req,res,entry.file,'application/octet-stream'); }
        catch (error) { entry.release();throw error; }
      }
      if (migrationFile && req.method==='DELETE') { migrations.discard(migrationFile[1]);return json(res,{ok:true}); }
      if (pathname==='/api/migration/pick' && req.method==='POST') {
        const [file]=await picker({kind:'migration'});
        return json(res,{path:file||null});
      }
      if (pathname==='/api/migration/restore' && req.method==='POST') {
        if (body.confirmed!==true) throw new AppError('Confirme o restauro e a substituição dos dados.');
        return json(res,await migrate(()=>activateMigration(body)));
      }
      if(pathname==='/api/backups/restore'&&req.method==='POST'){
        if(body.confirmed!==true)throw new AppError('Confirme o restauro e a substituição dos dados.');
        const idle=(own)=>!details.applying.size&&!studio.closing&&!studio.importingProject&&![...studio.pendingImports].some(item=>item!==own)&&!studio.pendingPreparations.size&&!studio.pendingOperations.size&&!studio.tickTask&&![...studio.jobs.values()].some(j=>!j.ended)&&!downloads.active.size&&!downloads.manualImports.size&&!feeds.active.size&&!recordings.active.size&&!recordings.finalizing.size&&!notifications.processing&&!notifications.testing&&!updates.operation;
        if(!idle())throw new AppError('Pare as transmissões e aguarde as operações em curso antes de restaurar.',409);
        const payload=await decryptBackup(body.backup,body.password);
        if(!idle())throw new AppError('Uma operação começou durante a leitura. Tente novamente.',409);
        const restored=prepareBackupRestore(payload,store.data,vault,directory,{persistAssets:false});
        let finish;const pending=new Promise(resolve=>{finish=resolve;});restoring=true;studio.pendingImports.add(pending);
        try{
          if(restored.scope!=='project'&&restored.data.settings.overlays){
            const input=structuredClone(restored.data.settings.overlays);
            for(const key of ['top','bottom','image']){const data=payload.overlayAssets?.[input[key].asset];if(data)input[key].data=data;}
            // Use the portable probe even when restoring unavailable custom tool paths.
            restored.data.settings.overlays=await prepareOverlays(input,directory,runProcess,()=>toolsFor(dependencies.tools({})).ffprobe,()=>shuttingDown);
          }
          if(shuttingDown)throw new AppError('A aplicação está a encerrar.',503);
          if(!idle(pending))throw new AppError('Uma operação começou durante a leitura. Tente novamente.',409);
          store.update(s=>{for(const key of Object.keys(s))delete s[key];Object.assign(s,restored.data);});
          for(const id of [...chat.connections.keys()])chat.syncChannel(id);
          if(restored.scope!=='settings'){studio.memoryPreviews.clear();studio.jobs.clear();studio.contexts.clear();}
          notifications.pending=[];if(restored.scope!=='project'){updates.release=null;updates.status={state:'idle'};updates.startTimer();}healthCache=null;
          return json(res,{ok:true,scope:restored.scope,interface:restored.interface});
        }finally{restoring=false;studio.pendingImports.delete(pending);finish();}
      }
      const overlayAsset=/^\/api\/overlays\/([a-f0-9]{64}\.(?:png|jpg|gif|webp))$/.exec(pathname);
      if(overlayAsset&&['GET','HEAD'].includes(req.method))return serveFile(req,res,assetFile(directory,overlayAsset[1]));
      if (pathname === '/api/export' && req.method === 'GET') {
        const state = studio.state(); const backup = { version: 1, exported: new Date().toISOString(), videoGroups:state.videoGroups||[], channelGroups:state.channelGroups, channelPlans:state.channelPlans||{}, media: state.media, playlists: state.playlists, channels: store.data.channels.map(({ secret, ...c }) => c), schedules: state.schedules.filter(s => (s.mediaId ? state.media.some(m => m.id===s.mediaId) : state.playlists.some(p => p.id === s.playlistId)) && s.channelIds.every(cid => state.channels.some(c => c.id === cid))).map(s => ({ ...s, armed: false })) };
        res.setHeader('Content-Disposition', 'attachment; filename="streamland-project.json"'); return json(res, backup);
      }
      const asset = /^\/api\/(media|thumb|preview)\/([\w-]+)$/.exec(pathname);
      if (asset && ['GET', 'HEAD'].includes(req.method)) {
        if (asset[1] === 'preview') {
          const job = studio.jobs.get(asset[2]); if (!job?.preview || !job.output || job.status !== 'completed') throw new AppError('Pré-visualização indisponível.', 404);
          const bytes = studio.memoryPreviews.get(job);
          if (bytes) {
            const range = mediaRange(req, res, bytes.length, 'video/mp4');
            if (range) res.end(bytes.subarray(range.start, range.end + 1));
            return;
          }
          return serveFile(req, res, path.join(directory, 'previews', job.output), 'video/mp4');
        }
        const media = store.data.media.find(m => m.id === asset[2]); if (!media) throw new AppError('Vídeo não encontrado.', 404);
        if(media.source&&asset[1]==='media')return await remoteSources.serve(req,res,remoteSources.entry(media));
        return serveFile(req, res, asset[1] === 'thumb' ? path.join(directory, 'thumbs', `${media.id}.jpg`) : media.path);
      }
      if (pathname === '/api/shutdown' && req.method === 'POST') { json(res, { ok: true }); setImmediate(() => close().catch(()=>{console.error('O encerramento terminou com falhas.');process.exitCode=1;})); return; }
      if(pathname==='/program.png'&&['GET','HEAD'].includes(req.method))return serveFile(req,res,path.join(root,'src','assets','program.png'));
      if (['GET', 'HEAD'].includes(req.method) && ['/', '/boot.js', '/app.js', '/channel-guide.js', '/channel-login.js', '/recorder.js', '/recording-upload.js', '/recorder-geometry.js', '/video-geometry.js', '/broadcast-fields.js', '/broadcast-editor.js', '/bulk-editor.js', '/live-capture.js', '/live-production.js', '/production-bumpers.js', '/unified-chat.js', '/youtube-oauth.js', '/extras.js', '/studio-ui.js', '/overlays-ui.js', '/timezones.js', '/i18n.js', '/i18n-data.js', '/ui-help.js', '/style.css', '/icon.svg', '/icon.ico', '/icon.webp', '/icon.png', '/antonio-fradique.webp'].includes(pathname)) return serveFile(req, res, path.join(root, 'public', pathname === '/' ? 'index.html' : pathname.slice(1)));
      if (['GET','HEAD'].includes(req.method) && ['/migration-ui.js','/migration-preferences.js','/scene-values.js'].includes(pathname)) return serveFile(req,res,path.join(root,'public',pathname.slice(1)));
      throw new AppError('Não encontrado.', 404);
    } catch (e) { if (!res.headersSent) json(res, { error: e.code==='ENOSPC'?'Espaço em disco insuficiente.':e instanceof AppError ? e.message : 'Ocorreu um erro interno. Os dados existentes foram preservados.' }, e.code==='ENOSPC'?507:e.status || 500); else res.destroy(); }
    finally { if (tracksWrite) writing--; }
  };
  function bindPage(channel, page) {
    if (!page.pageToken) throw new AppError('Autorize a conta deste destino.');
    const manager=chat.auth.publication;
    manager.put(channel,{id:page.id,name:page.name,accessToken:page.pageToken,generation:crypto.randomUUID()});
    manager.cancel(channel.id);
  }
  function detachChannelAccount(id) {
    const manager=chat.auth.publication, binding=manager.store().bindings[id];
    if (binding) manager.bind({id,platform:binding.platform},'');
    else manager.cancel(id);
  }
  async function saveChannel(input, id) {
    const before=store.data.channels;
    const previous=before.find(c=>c.id===id);
    const account=input.loginState ? login.selected(input.loginState,input.platform,input.accountId) : null;
    if (account && !account.key && !input.key && (previous?.secret || !['Facebook','Instagram'].includes(input.platform))) throw new AppError('Configure a chave de transmissão deste canal.');
    const saved=studio.saveChannel(account ? {...input,url:account.url || input.url,key:account.key || input.key} : input,id,{authorizedAccount:Boolean(account)});
    try {
      const channel=details.channel(saved);
      if (account) {
        if (channel.platform==='Facebook') {
          if (account.pageToken) bindPage(channel,account);
          else {
            const manager=chat.auth.publication;
            const known=manager.account('Facebook',account.id);
            if (known?.accessToken) manager.bind(channel,account.id);
            else if (manager.store().bindings[saved]) detachChannelAccount(saved);
          }
        } else {
          chat.auth.publication.put(channel,{id:account.id,name:account.name,generation:crypto.randomUUID()});
          chat.auth.publication.cancel(saved);
        }
        login.discard(input.loginState);
      } else if (previous && previous.platform!==channel.platform) detachChannelAccount(saved);
    } catch (error) {
      store.update(s=>{s.channels=before;});
      throw error;
    }

    return saved;
  }
  const server = http.createServer(handler);
  server.requestTimeout = 0; server.headersTimeout = 15000;
  if (listen) await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${listen ? server.address().port : port || 4317}`;
  const sessionFile = path.join(profileBase, 'session.url');
  async function drainProfile(profile) {
    profile.login?.close();
    const results=await Promise.allSettled([profile.updates,profile.notifications,profile.downloads,profile.studio].filter(Boolean).map(service=>Promise.resolve().then(()=>service.shutdown())));
    return results.filter(result=>result.status==='rejected').map(result=>result.reason);
  }
  async function openProfile(profileStore,profileVault) {
    const p={store:profileStore,vault:profileVault};
    try {
      const toolSettings=()=>dependencies.tools(p.store.data.settings);
      p.store.toolSettings=toolSettings;
      p.remoteSources=new RemoteSources({base,settings:toolSettings,execute:runProcess,...remoteOptions});
      p.studio=new Studio(p.store,p.vault,{remoteSources:p.remoteSources});
      p.feeds=new CaptureFeeds(p.studio,{clock});new LiveCapture(p.studio,{clock,...liveOptions});
      p.chat=new UnifiedChat(p.studio,{base,clock,...chatOptions});p.studio.chat=p.chat;
      p.studio.automaticDestination=channel=>p.chat.auth.publication.usesAutomaticFacebook(channel);
      p.studio.resolveDestination=(channel,signal)=>p.chat.auth.publication.prepareFacebookStream(channel.id,facebookLiveRequest,signal);
      p.login=new ChannelLogin(channelRequest);
      p.details=new BroadcastDetails(p.studio,p.chat.auth);
      p.bulk=new BulkPublication(p.details);
      p.recordings=new LocalRecordings(p.studio,{clock});p.studio.recordings=p.recordings;
      p.downloads=new Downloads(p.studio,{...downloadOptions,settings:toolSettings});
      p.studio.downloads=p.downloads;
      p.notifications=new Notifications(p.studio,notificationOptions);
      p.updates=new Updates(p.store,updateOptions);
      p.studio.onStatus=(job,status)=>p.notifications.enqueue(job,status);
      p.studio.onScheduleStatus=event=>p.notifications.enqueueSchedule(event);
      return p;
    } catch (error) {
      const failures=await drainProfile(p);
      if (failures.length) throw new AggregateError([error,...failures],error.message,{cause:error});
      throw error;
    }
  }
  function useProfile(p) {
    ({store,vault,studio,downloads,notifications,updates,remoteSources,chat,recordings,feeds,details,bulk,login}=p);
    studio.prepareSavedLinks();
    directory=store.directory;
    healthCache=null;
  }
  async function activateMigration(body) {
    const entry=migrations.get(body.id,'import');
    entry.busy=true;
    const id=crypto.randomUUID(), target=path.join(profileBase,'profiles',id);
    let replacement,activated=false,created=false;
    try {
      fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});
      fs.mkdirSync(target,{mode:0o700});
      created=true;
      const nextStore=new Store(target), nextVault=new Vault(target,{portable:portableVault});
      const restored=await restoreMigrationContent(entry.manifest,entry.staged,nextStore,nextVault,target,target,body.decisions);
      nextStore.update(s=>Object.assign(s,restored.data));
      replacement=await openProfile(nextStore,nextVault);
      if (shuttingDown) throw new AppError('A aplicação está a encerrar.',503);
      // Both the existing and the replacement profile are complete on disk. A single
      // pointer switches every service, including recording and account sidecars.
      atomicWrite(path.join(profileBase,'active-profile.json'),JSON.stringify({id}));
      const previous={studio,updates,notifications,downloads,login};
      useProfile(replacement);
      activated=true;
      await drainProfile(previous);
      updates.startTimer();
      return {ok:true,interface:restored.interface,summary:restored.summary};
    } finally {
      migrations.release(body.id,activated);
      if (!activated) {
        if (replacement) await drainProfile(replacement);
        if (created) fs.rmSync(target,{recursive:true,force:true,maxRetries:3});
      }
    }
  }
  try {
    useProfile(await openProfile(new Store(directory),new Vault(directory,{portable:portableVault})));
    updates.startTimer();
    if (listen || dependencyOptions) void dependencies.check();
    if (listen) atomicWrite(sessionFile, `${base}/?launch=${token}`);
  } catch (error) {
    dependencies.close();
    login?.close();
    // Initialization can fail after services have created timers and resources.
    // Drain every initialized service, preserving the original startup failure.
    const cleanup=await Promise.allSettled([updates,notifications,downloads,studio].filter(Boolean).map(service=>Promise.resolve().then(()=>service.shutdown())));
    if(server.listening)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
    const failures=cleanup.filter(result=>result.status==='rejected').map(result=>result.reason);
    if(failures.length)throw new AggregateError([error,...failures],error instanceof Error?error.message:'Application startup failed.',{cause:error});
    throw error;
  }
  const timer = clock ? setInterval(() => {if(!restoring)studio.tick().catch(() => {});}, 1000) : null;
  let closeTask;
  function close() {
    if(closeTask)return closeTask;
    dependencies.close();
    login.close();
    shuttingDown=true;if(timer)clearInterval(timer);
    closeTask=Promise.resolve().then(async()=>{
      await dependencies.installing?.catch(()=>{});
      await migrationTask?.catch(()=>{});
      const migrationDrain=migrations.close();
      // Each service must get its shutdown request, including after a synchronous failure.
      const results=await Promise.allSettled([updates,notifications,downloads,studio].map(service=>Promise.resolve().then(()=>service.shutdown())));
      if(listen){try{if(fs.readFileSync(sessionFile,'utf8')===`${base}/?launch=${token}`)fs.unlinkSync(sessionFile);}catch{}}
      if(server.listening)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
      const failures=results.filter(r=>r.status==='rejected').map(r=>r.reason);
      failures.push(...await migrationDrain);
      if(failures.length)throw new AggregateError(failures,'O encerramento terminou com falhas. Verifique os processos desta sessão.');
    });
    return closeTask;
  }
  return {server,handler,get studio(){return studio;},get store(){return store;},get downloads(){return downloads;},get notifications(){return notifications;},get updates(){return updates;},get recordings(){return recordings;},get feeds(){return feeds;},base,token,url:`${base}/?launch=${token}`,close};
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const directory=process.env.GO_STREAMS_DATA||defaultDataDirectory(root);
  const child=process.platform==='darwin'&&await handoff(directory,'Node.js',process.argv.slice(1));
  if(child){
    child.ref();
    for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>child.kill(signal));
    child.once('exit',code=>{process.exitCode=code??1;});
  }else createApplication({ port: Number(process.env.GO_STREAMS_PORT || 4317) }).then(app => {
    ready(directory);
    console.log(`Streamland: ${app.url}`);
    if (process.argv.includes('--open')) openBrowser(app.url,{directory:process.env.GO_STREAMS_DATA||defaultDataDirectory(root)});
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.close().then(() => process.exit(0)).catch(()=>{console.error('O encerramento terminou com falhas.');process.exitCode=1;}));
  }).catch(async error => {
    if(error.code==='EADDRINUSE'&&process.argv.includes('--open')){
      try{
        const directory=process.env.GO_STREAMS_DATA||defaultDataDirectory(root),url=fs.readFileSync(path.join(directory,'session.url'),'utf8').trim();
        const parsed=new URL(url),expected=Number(process.env.GO_STREAMS_PORT||4317);
        if(!parsed.username&&!parsed.password&&!parsed.hash&&parsed.searchParams.size===1&&parsed.origin===`http://127.0.0.1:${expected}`&&parsed.pathname==='/'&&/^[a-f0-9]{64}$/.test(parsed.searchParams.get('launch'))){openBrowser(url,{directory});return;}
      }catch{}
    }
    const message=error.code === 'EADDRINUSE' ? 'O Streamland já está aberto ou a porta 4317 está ocupada.' : error.message;
    console.error(message);if(!process.env.STREAMLAND_ENGINE_TRIAL&&process.argv.includes('--open'))await showStartupError(message).catch(()=>{});process.exitCode = 1; });
}
