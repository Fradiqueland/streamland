import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite, runProcess, toolsFor } from './core.mjs';
import { AppError } from './errors.mjs';

const accountError = 'Os dados das contas guardadas são inválidos.';
const recordingError = 'Os dados das gravações são inválidos.';
const invalidFile = 'Escolha um ficheiro MP4, WebM ou M4A válido para esta gravação.';
const chatProviders = ['YouTube', 'Twitch'];
const publicationProviders = [...chatProviders, 'Facebook', 'Instagram', 'TikTok', 'LinkedIn', 'Restream', 'Amazon Live'];
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value, max, allowEmpty = false) => typeof value === 'string' && value.length <= max && (allowEmpty || value.length > 0) && !/[\x00-\x1f\x7f]/.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value));

function fields(value, allowed, message) {
  if (!record(value) || Object.keys(value).some(key => !allowed.includes(key))) throw new AppError(message);
}

function readMetadata(file, defaultValue, message) {
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return defaultValue;
    if (!stat.isFile()) throw Error();
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new AppError(message);
  }
}

function validateAccount(account, { publication = false } = {}) {
  const keys = ['id', 'name', 'accessToken', 'refreshToken', 'expires', 'validated', 'scopes'];
  if (publication) keys.push('generation', 'clientId');
  fields(account, keys, accountError);
  if (!string(account.id, 1000) || !string(account.name, 1000, true) ||
      (!publication && !string(account.accessToken, 10000)) ||
      (publication && !string(account.generation, 100)) ||
      (account.accessToken !== undefined && !string(account.accessToken, 10000)) ||
      (account.refreshToken !== undefined && !string(account.refreshToken, 10000, true)) ||
      (account.expires !== undefined && !natural(account.expires)) ||
      (account.validated !== undefined && !natural(account.validated)) ||
      (account.clientId !== undefined && !string(account.clientId, 1000)) ||
      (account.scopes !== undefined && (!Array.isArray(account.scopes) || !account.scopes.every(scope => string(scope, 512))))) {
    throw new AppError(accountError);
  }
}

function validateChat(chat, channels, { pruneStaleBindings = false } = {}) {
  if (chat === null) return;
  fields(chat, ['settings', 'accounts', 'publication'], accountError);
  fields(chat.settings, chatProviders, accountError);
  fields(chat.accounts, chatProviders, accountError);
  for (const settings of Object.values(chat.settings)) {
    fields(settings, ['clientId', 'clientSecret'], accountError);
    if (!string(settings.clientId, 1000) || (settings.clientSecret !== undefined && !string(settings.clientSecret, 500, true))) {
      throw new AppError(accountError);
    }
  }
  for (const [provider, account] of Object.entries(chat.accounts)) {
    validateAccount(account);
    if (!Object.hasOwn(chat.settings, provider)) throw new AppError(accountError);
  }
  if (chat.publication === undefined) return;
  fields(chat.publication, ['accounts', 'bindings'], accountError);
  const { accounts, bindings } = chat.publication;
  fields(accounts, publicationProviders, accountError);
  const identities = new Map();
  for (const [provider, items] of Object.entries(accounts)) {
    if (!Array.isArray(items)) throw new AppError(accountError);
    const ids = new Set();
    for (const item of items) {
      validateAccount(item, { publication: true });
      if (ids.has(item.id)) throw new AppError(accountError);
      ids.add(item.id);
    }
    identities.set(provider, ids);
  }
  if (!record(bindings)) throw new AppError(accountError);
  const platforms = new Map(channels.map(channel => [channel.id, channel.platform]));
  for (const [channelId, binding] of Object.entries(bindings)) {
    fields(binding, ['platform', 'accountId'], accountError);
    if (!identities.get(binding.platform)?.has(binding.accountId)) throw new AppError(accountError);
    if (platforms.get(channelId) !== binding.platform) {
      // Project-only restores can remove a channel while its separately stored
      // publication account survives. Carry the account without reviving a stale link.
      if (pruneStaleBindings) {
        delete bindings[channelId];
        continue;
      }
      throw new AppError(accountError);
    }
  }
}

function recordingData(item) {
  if (!record(item) || typeof item.id !== 'string' || !uuid.test(item.id) || !date(item.created) ||
      !['completed', 'interrupted', 'recording', 'finalizing'].includes(item.status) ||
      !['webm', 'mp4', 'm4a', undefined].includes(item.format) ||
      !['audio', 'video', undefined].includes(item.kind) || !natural(item.bytes) ||
      (item.ended !== undefined && !date(item.ended)) || (item.error !== undefined && typeof item.error !== 'string')) {
    throw new AppError(recordingError);
  }
  // The running app blocks export while recording. An old on-disk active entry
  // left by an interrupted session is recoverable on the new machine.
  const status = item.status === 'completed' ? 'completed' : 'interrupted';
  const data = { id: item.id, created: item.created, status, format: item.format || 'webm', bytes: item.bytes, error: item.error || '' };
  if (item.kind !== undefined) data.kind = item.kind;
  if (item.ended !== undefined) data.ended = item.ended;
  return data;
}

const recordingFields = ['id', 'created', 'status', 'format', 'kind', 'bytes', 'error', 'ended'];
const validDirectory = value => string(value, 4096) && path.isAbsolute(value);

function preferences(value) {
  if (!record(value) || typeof value.askEveryTime !== 'boolean' || !natural(value.revision ?? 0)) throw new AppError(recordingError);
  return { askEveryTime: value.askEveryTime, revision: value.revision ?? 0 };
}

export async function collectMigrationSidecars(store, vault, _addFile, registerVideo) {
  const chatFile = path.join(store.directory, 'chat-accounts.json');
  const envelope = readMetadata(chatFile, undefined, accountError);
  let chat = null;
  if (envelope !== undefined) {
    try {
      if (envelope.version !== 1 || typeof envelope.secret !== 'string') throw Error();
      chat = JSON.parse(vault.decrypt(envelope.secret));
      if (!chat) throw Error();
    } catch { throw new AppError(accountError); }
    validateChat(chat, store.data.channels, { pruneStaleBindings: true });
  }
  const root = path.join(store.directory, 'recordings');
  const defaults = { directory: root, askEveryTime: true, revision: 0 };
  const saved = readMetadata(path.join(root, 'preferences.json'), defaults, recordingError);
  fields(saved, ['directory', 'askEveryTime', 'revision'], recordingError);
  if (!validDirectory(saved.directory)) throw new AppError(recordingError);
  const recordingPreferences = preferences(saved);
  const index = readMetadata(path.join(root, 'index.json'), [], recordingError);
  if (!Array.isArray(index)) throw new AppError(recordingError);
  const entries = [], ids = new Set();
  for (const item of index) {
    fields(item, [...recordingFields, 'directory', 'linkedFile'], recordingError);
    const data = recordingData(item);
    if (ids.has(data.id.toLowerCase())) throw new AppError(recordingError);
    ids.add(data.id.toLowerCase());
    const directory = item.directory ?? root;
    if (!validDirectory(directory)) throw new AppError(recordingError);
    const original = item.linkedFile ?? path.join(directory, data.id + '.' + data.format);
    if (!validDirectory(original)) throw new AppError(recordingError);
    data.choiceId = registerVideo('recording:' + data.id, original, path.basename(original), 'recording');
    entries.push(data);
  }
  return { chat, recordings: entries, recordingPreferences };
}

async function linkRecording(item, selected) {
  try {
    if (!validDirectory(selected)) throw Error();
    const file = fs.realpathSync(selected), stat = fs.statSync(file);
    if (!stat.isFile() || !stat.size) throw Error();
    const format = path.extname(file).slice(1).toLowerCase();
    const audio = item.kind === 'audio' || item.format === 'm4a';
    if (!(audio ? ['m4a', 'webm'] : ['mp4', 'webm']).includes(format)) throw Error();
    const { stdout } = await runProcess(toolsFor({}).ffprobe, [
      '-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries', 'format=format_name,duration:stream=codec_type', '-of', 'json', file
    ]);
    const metadata = JSON.parse(stdout);
    const container = (metadata.format?.format_name || '').split(',');
    if (!container.includes(format === 'webm' ? 'webm' : 'mp4') ||
        !(Number(metadata.format.duration) > 0) || !metadata.streams?.some(stream => stream.codec_type === (audio ? 'audio' : 'video'))) throw Error();
    return { ...item, status: 'completed', kind: audio ? 'audio' : 'video', error: '', format, bytes: stat.size, linkedFile: file };
  } catch { throw new AppError(invalidFile); }
}

export async function restoreMigrationSidecars(sidecars, vault, targetDir, finalDir, _installFile, channels = [], decisions = {}) {
  fields(sidecars, ['chat', 'recordings', 'recordingPreferences'], recordingError);
  const { chat, recordings, recordingPreferences } = sidecars;
  validateChat(chat, channels);
  fields(recordingPreferences, ['askEveryTime', 'revision'], recordingError);
  const restoredPreferences = preferences(recordingPreferences);
  if (!Array.isArray(recordings)) throw new AppError(recordingError);
  const ids = new Set(), index = [];
  for (const item of recordings) {
    fields(item, [...recordingFields, 'choiceId'], recordingError);
    const data = recordingData(item);
    if (ids.has(data.id.toLowerCase()) || !string(item.choiceId, 200) || !Object.hasOwn(decisions, item.choiceId)) throw new AppError(recordingError);
    ids.add(data.id.toLowerCase());
    const selection = decisions[item.choiceId];
    if (selection !== null) index.push(await linkRecording(data, selection));
  }
  const directory = path.join(targetDir, 'recordings');
  fs.mkdirSync(directory, { recursive: true });
  atomicWrite(path.join(directory, 'index.json'), JSON.stringify(index));
  atomicWrite(path.join(directory, 'preferences.json'), JSON.stringify({
    ...restoredPreferences, directory: path.join(finalDir, 'recordings')
  }));
  if (chat) {
    atomicWrite(path.join(targetDir, 'chat-accounts.json'), JSON.stringify({
      version: 1, secret: vault.encrypt(JSON.stringify(chat))
    }));
  }
}
