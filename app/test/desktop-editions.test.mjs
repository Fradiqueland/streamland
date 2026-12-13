import test from 'node:test';
import assert from 'node:assert/strict';
import {languages} from '../public/i18n.js';
import {uiHarness} from './ui-harness.mjs';

const pages = {
  win32: 'windows',
  'win32-portable': 'windows-portable',
  darwin: 'mac',
  linux: 'linux'
};

for (const [locale] of languages) {
  test(`Other versions lists only the three alternative editions in ${locale}`, async () => {
    for (const edition of Object.keys(pages)) {
      const ui = uiHarness({locale});
      ui.run(`state.edition = '${edition}'`);
      await ui.click('other-versions');
      const html = ui.element('#dialog-content').innerHTML;
      const links = [...html.matchAll(/<a href="([^"]+)" target="_blank" rel="noopener noreferrer">/g)];
      const expected = Object.keys(pages)
        .filter(id => id !== edition)
        .map(id => 'https://antoniofradique.net/streamland-' + pages[id]);
      assert.deepEqual(links.map(match => match[1]), expected);
    }
  });
}
