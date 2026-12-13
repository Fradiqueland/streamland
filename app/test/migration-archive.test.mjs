import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { readMigrationArchive, writeMigrationArchive } from '../src/migration-archive.mjs';
import { MigrationSessions } from '../src/migration-session.mjs';

test('fragmented headers, metadata and assets round-trip; incomplete or damaged archives fail', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'streamland-archive-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const archive = path.join(root, 'packed.streamland'), files = [];
  for (const [i, value] of ['', 'image-data', 'end'].entries()) {
    const file = path.join(root, String(i));
    fs.writeFileSync(file, value);
    files.push({ name: 'blob-' + (i + 1), path: file });
  }
  const manifest = { title: 'Teste de migração', private: 'only in encrypted metadata' };
  const password = 'my test password';
  await writeMigrationArchive(archive, { manifest, files }, password);
  const bytes = fs.readFileSync(archive);
  assert.equal(bytes.includes(manifest.private), false);
  assert.equal(bytes.includes('image-data'), false);
  async function* fragmented(bytes) {
    for (let i = 0; i < bytes.length; i++) yield bytes.subarray(i, i + 1);
  }
  function read(bytes, pass = password) {
    const stage = fs.mkdtempSync(path.join(root, 'stage-'));
    return readMigrationArchive(fragmented(bytes), stage, pass);
  }
  const result = await read(bytes);
  assert.deepEqual(result.manifest, manifest);
  for (const { name, path: source } of files) assert.deepEqual(fs.readFileSync(result.staged.get(name)), fs.readFileSync(source));
  await assert.rejects(read(bytes, 'incorrect test password'));
  await assert.rejects(read(bytes.subarray(0, 6)));
  await assert.rejects(read(bytes.subarray(0, -1)));
  const damaged = Buffer.from(bytes);
  damaged[damaged.length - 1] ^= 1;
  await assert.rejects(read(damaged));
  assert.deepEqual(fs.readFileSync(archive), bytes);
});

test('expiry waits for ongoing downloads and restore operations and frees their staging', async t => {
  const sessions = new MigrationSessions();
  t.after(() => sessions.close());
  const { id } = await sessions.prepare('export', entry => {
    entry.file = path.join(entry.stage, 'export');
    fs.writeFileSync(entry.file, 'data');
  });
  const entry = sessions.entries.get(id);
  const first = sessions.download(id), second = sessions.download(id);
  entry.expires = Date.now() - 1;
  assert.throws(() => sessions.get(id, 'export'), { status: 410 });
  assert.equal(fs.readFileSync(second.file, 'utf8'), 'data');
  first.release(); first.release();
  assert.ok(fs.existsSync(entry.stage));
  second.release();
  await entry.done;
  assert.equal(fs.existsSync(entry.stage), false);
  const imported = await sessions.prepare('import', () => ({}));
  const item = sessions.get(imported.id, 'import');
  item.busy = true;
  sessions.discard(imported.id);
  assert.ok(fs.existsSync(item.stage));
  sessions.release(imported.id);
  await item.done;
  assert.equal(fs.existsSync(item.stage), false);
});

test('shutdown cancels a partial upload and cleans its private staging directory', async () => {
  const sessions = new MigrationSessions(), upload = new PassThrough();
  upload.write('STREAM');
  const inspection = assert.rejects(sessions.inspect(upload, 'local test password'));
  const [entry] = sessions.entries.values();
  assert.ok(entry && fs.existsSync(entry.stage));
  const results = await sessions.close();
  await inspection;
  assert.deepEqual(results, []);
  assert.equal(upload.destroyed, true);
  assert.equal(fs.existsSync(entry.stage), false);
  await assert.rejects(sessions.prepare('export', assert.fail), { status: 503 });
});
