import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {createApplication} from '../src/server.mjs';

const playwright = createRequire(path.resolve(process.env.GO_STREAMS_PLAYWRIGHT_PACKAGE || 'package.json'))('playwright');
const engine = process.env.GO_STREAMS_UI_ENGINE || 'chromium';
assert.ok(['chromium','webkit','firefox'].includes(engine));
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'streamland-migration-browser-'));
const studios = [];
let browser;
try {
  for (const name of ['source','destination']) {
    studios.push(await createApplication({directory:path.join(directory,name), port:0, clock:false, portableVault:true}));
  }
  browser = await playwright[engine].launch({headless:true, executablePath:process.env.GO_STREAMS_BROWSER || undefined});
  const page = await browser.newPage();
  const form = page.locator('#modal-form');
  const submit = () => form.locator('.dialog-actions .primary').click();
  const password = 'temporary-migration-test';
  async function openStudio(studio, groupName) {
    await page.goto(studio.url, {waitUntil:'domcontentloaded'});
    await page.locator('#nav a[href="#channels"]').click();
    await page.locator('[data-action="channel-group-new"]').click();
    await form.locator('[name=name]').fill(groupName);
    await submit();
    await page.locator('#dialog').waitFor({state:'hidden'});
    assert.ok(studio.store.data.channelGroups.some(group => group.name === groupName));
    await page.locator('#nav a[href="#settings"]').click();
  }
  await openStudio(studios[0], 'Original group');
  await page.locator('[data-action="migration-export"]').click();
  await form.locator('[name=password]').fill(password);
  await form.locator('[name=repeat]').fill(password);
  await submit();
  const link = form.locator('a[download]');
  await link.waitFor();
  const response = await page.request.get(new URL(await link.getAttribute('href'), studios[0].base).href);
  assert.equal(response.status(), 200);
  const archive = await response.body();

  await openStudio(studios[1], 'Replaced group');
  await page.locator('[data-action="migration-restore"]').click();
  await form.locator('[type=file]').setInputFiles({name:'studio.streamland', mimeType:'application/octet-stream', buffer:archive});
  await form.locator('[name=password]').fill(password);
  const inspection = page.waitForResponse(r => new URL(r.url()).pathname === '/api/migration/inspect');
  await submit();
  assert.equal((await inspection).status(), 200);
  await form.locator('[name=confirmed]').check();
  const restored = page.waitForResponse(r => new URL(r.url()).pathname === '/api/migration/restore');
  await submit();
  assert.equal((await restored).status(), 200);
  await page.locator('#dialog').waitFor({state:'hidden'});
  await page.locator('#nav a[href="#channels"]').click();
  const options = await page.locator('#channel-group-filter option').allTextContents();
  assert.ok(options.includes('Original group'));
  assert.ok(!options.includes('Replaced group'));
  assert.deepEqual(studios[1].store.data.channelGroups.map(group => group.name), ['Original group']);
  console.log(JSON.stringify({engine, export:true, inspection:true, restore:true, restoredGroupVisible:true}));
} finally {
  await browser?.close();
  await Promise.all(studios.map(studio => studio.close()));
  await fs.rm(directory,{recursive:true,force:true});
}
