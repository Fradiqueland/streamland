import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Store, Vault, runProcess } from '../src/core.mjs';
import { LocalRecordings } from '../src/local-recordings.mjs';
import { collectMigrationSidecars, restoreMigrationSidecars } from '../src/migration-auxiliary.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'streamland-profile-migration-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = new Store(path.join(root, 'source')), target = new Store(path.join(root, 'target'));
  const first = new Vault(source.directory, { portable: true }), second = new Vault(target.directory, { portable: true });
  return { root, source, target, first, second };
}

test('saved accounts are checked and resealed using the destination vault', async t => {
  const { source, target, first, second } = fixture(t);
  const channels = [{ id: 'music', platform: 'Facebook' }];
  const chat = {
    settings: { YouTube: { clientId: '123-test.apps.googleusercontent.com', clientSecret: 'private-secret' } },
    accounts: { YouTube: { id: 'youtube-test', name: 'Music', accessToken: 'private-access', refreshToken: 'private-refresh' } },
    publication: {
      accounts: { Facebook: [{ id: '101', name: 'Radio', accessToken: 'private-page', generation: randomUUID() }] },
      bindings: { music: { platform: 'Facebook', accountId: '101' } }
    }
  };
  source.update(state => { state.channels = channels; });
  fs.writeFileSync(path.join(source.directory, 'chat-accounts.json'), JSON.stringify({
    version: 1, secret: first.encrypt(JSON.stringify(chat))
  }));
  const snapshot = await collectMigrationSidecars(source, first, assert.fail, assert.fail);
  assert.deepEqual(snapshot.chat, chat);
  const restore = value => restoreMigrationSidecars(value, second, target.directory, target.directory, assert.fail, channels, {});
  const invalid = structuredClone(snapshot);
  invalid.chat.publication.bindings.music.accountId = 'unknown';
  await assert.rejects(restore(invalid), /contas/);
  invalid.chat = { ...chat, pending: { verifier: 'not-stored' } };
  await assert.rejects(restore(invalid), /contas/);
  assert.ok(!fs.existsSync(path.join(target.directory, 'chat-accounts.json')));
  await restore(snapshot);
  const encrypted = fs.readFileSync(path.join(target.directory, 'chat-accounts.json'), 'utf8');
  assert.doesNotMatch(encrypted, /private-|youtube-test|101|pending/);
  const { secret } = JSON.parse(encrypted);
  assert.deepEqual(JSON.parse(second.decrypt(secret)), chat);
  assert.throws(() => first.decrypt(secret));
});

test('a project-only restore can leave dormant bindings without preventing a subsequent move', async t => {
  const { source, first } = fixture(t);
  const chat = {
    settings: {}, accounts: {},
    publication: {
      accounts: { Facebook: [{ id: '101', name: 'Radio', accessToken: 'test-page', generation: randomUUID() }] },
      bindings: { removed: { platform: 'Facebook', accountId: '101' } }
    }
  };
  const file = path.join(source.directory, 'chat-accounts.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, secret: first.encrypt(JSON.stringify(chat)) }));
  const snapshot = await collectMigrationSidecars(source, first, assert.fail, assert.fail);
  assert.deepEqual(snapshot.chat.publication.accounts, chat.publication.accounts);
  assert.deepEqual(snapshot.chat.publication.bindings, {});
  assert.deepEqual(JSON.parse(first.decrypt(JSON.parse(fs.readFileSync(file)).secret)), chat);
});

test('recordings migrate by explicit locate or skip, with no file copied or deleted', async t => {
  const { root, source, target, first, second } = fixture(t);
  const originals = path.join(root, 'offline-old-drive');
  const sourceFolder = path.join(source.directory, 'recordings');
  fs.mkdirSync(sourceFolder);
  fs.writeFileSync(path.join(sourceFolder, 'preferences.json'), JSON.stringify({ directory: originals, askEveryTime: false, revision: 17 }));
  const audio = { id: randomUUID(), created: new Date().toISOString(), status: 'completed', bytes: 2048, kind: 'audio', format: 'm4a', directory: originals };
  const interrupted = { ...audio, id: randomUUID(), status: 'finalizing', kind: 'video', format: 'mp4' };
  fs.writeFileSync(path.join(sourceFolder, 'index.json'), JSON.stringify([audio, interrupted]));
  const choices = [];
  const snapshot = await collectMigrationSidecars(source, first, assert.fail, (id, sourcePath, title, kind) => {
    choices.push({ id, sourcePath, title, kind });
    return id;
  });
  assert.equal(choices.length, 2);
  assert.equal(choices[1].sourcePath, path.join(originals, interrupted.id + '.mp4'));
  assert.equal(snapshot.recordings[1].status, 'interrupted');
  assert.ok(!JSON.stringify(snapshot).includes('offline-old-drive'));
  const audioFile = path.join(root, 'my-recording.m4a');
  await runProcess('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '0.2', '-c:a', 'aac', audioFile]);
  const wanted = { [choices[0].id]: audioFile, [choices[1].id]: null };
  const restore = (value, decisions) => restoreMigrationSidecars(value, second, target.directory, target.directory, assert.fail, [], decisions);
  await assert.rejects(restore(snapshot, {}), /gravações/);
  await assert.rejects(restore(snapshot, { ...wanted, [choices[0].id]: sourceFolder }), /M4A/);
  const injected = structuredClone(snapshot);
  injected.recordings[0].linkedFile = audioFile;
  await assert.rejects(restore(injected, wanted), /gravações/);
  assert.equal(fs.existsSync(path.join(target.directory, 'recordings', 'index.json')), false);
  await restore(snapshot, wanted);
  const recordings = new LocalRecordings({ store: target }, { clock: false });
  t.after(() => recordings.shutdown());
  assert.equal(recordings.preferences.askEveryTime, false);
  assert.equal(recordings.preferences.directory, path.join(target.directory, 'recordings'));
  assert.equal(recordings.items.length, 1);
  assert.equal(recordings.media(audio.id), fs.realpathSync(audioFile));
  assert.equal(recordings.state()[0].bytes, fs.statSync(audioFile).size);
  assert.deepEqual(fs.readdirSync(recordings.root).sort(), ['index.json', 'preferences.json']);
  const secondExport = await collectMigrationSidecars(target, second, assert.fail, (id, file) => {
    assert.equal(file, fs.realpathSync(audioFile)); return id;
  });
  assert.equal(secondExport.recordings.length, 1);
  assert.equal(secondExport.recordings[0].linkedFile, undefined);
  const before = fs.readFileSync(audioFile);
  target.update(state => { state.media = [{ path: audioFile }]; });
  recordings.remove(audio.id, { confirmed: true });
  assert.deepEqual(fs.readFileSync(audioFile), before);
  assert.deepEqual(recordings.items, []);
});
