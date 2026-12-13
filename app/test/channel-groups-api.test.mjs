import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Store } from '../src/core.mjs';
import { createApplication } from '../src/server.mjs';

test('legacy channels, active streams and stored keys survive changes to group membership', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'streamland-group-'));
  const legacy = { id: 'legacy', name: 'Old TV', platform: 'YouTube', url: 'rtmp://example.test/live', secret: '' };
  fs.writeFileSync(path.join(directory, 'project.json'), JSON.stringify({
    version: 1, media: [], channels: [legacy], playlists: [], schedules: [], history: [], settings: {}
  }));
  const app = await createApplication({ directory, port: 0, portableVault: true, clock: false });
  t.after(async () => {
    app.studio.jobs.clear();
    await app.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const headers = { cookie: 'go_streams=' + app.token, 'x-go-streams': '1', 'content-type': 'application/json' };
  async function call(method, route, body, expected = 200) {
    const response = await fetch(app.base + '/api/' + route, { method, headers, body: JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  assert.deepEqual((await call('GET', 'state')).channelGroups, []);
  const music = await call('POST', 'channel-groups', { name: '  Música  ' }, 201);
  assert.equal(music.name, 'Música');
  await call('POST', 'channel-groups', { name: 'MU\u0301SICA' }, 409);
  for (const name of ['', 1, ' ', 'A'.repeat(101), 'two\nlines']) {
    await call('POST', 'channel-groups', { name }, 400);
  }
  const news = await call('POST', 'channel-groups', { name: 'News' }, 201);
  await call('PATCH', 'channel-groups/' + news.id, { name: 'música' }, 409);
  assert.deepEqual(await call('PATCH', 'channel-groups/' + news.id, { name: 'Notícias' }), { id: news.id, name: 'Notícias' });
  const oldGroup = 'channels/legacy/group';
  await call('PUT', oldGroup, {}, 400);
  await call('PUT', oldGroup, { groupId: 'nonexistent' }, 404);
  await call('PUT', 'channels/missing/group', { groupId: news.id }, 404);
  await call('PUT', oldGroup, { groupId: news.id });
  const channel = { name: 'Jazz FM', url: 'rtmps://example.test/music', platform: 'Facebook', key: 'test-key' };
  await call('POST', 'channels', { ...channel, groupId: 'nonexistent' }, 404);
  const { id } = await call('POST', 'channels', { ...channel, groupId: music.id }, 201);
  const channelRoute = 'channels/' + id;
  await call('PUT', channelRoute, { ...channel, key: '', name: 'Jazz' });
  const stored = app.store.data.channels.find(item => item.id === id);
  assert.equal(stored.groupId, music.id);
  assert.equal(stored.name, 'Jazz');
  assert.ok(stored.secret);
  app.studio.jobs.set('live', { id: 'live', channelId: id, status: 'running' });
  await call('PUT', channelRoute, channel, 409);
  await call('PUT', channelRoute + '/group', { groupId: '' });
  await call('PUT', channelRoute + '/group', { groupId: news.id });
  assert.equal(new Store(directory).data.channels.find(item => item.id === id).groupId, news.id);
  await call('DELETE', 'channel-groups/' + news.id, {});
  await call('DELETE', 'channel-groups/' + news.id, {}, 404);
  const state = await call('GET', 'state');
  assert.deepEqual(state.channelGroups, [music]);
  assert.deepEqual(state.channels.map(item => [item.id, item.groupId]), [['legacy', ''], [id, '']]);
  assert.equal(state.jobs[0].status, 'running');
  const restarted = new Store(directory);
  assert.deepEqual(restarted.data.channels, [{ ...legacy, groupId: '' }, { ...stored, groupId: '' }]);
  assert.deepEqual(restarted.data.channelGroups, [music]);
});
