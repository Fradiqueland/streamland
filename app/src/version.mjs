import fs from 'node:fs';
const metadata = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
export const APP_VERSION = metadata.version;
export const APP_EDITION = process.platform === 'win32' && metadata.streamlandPortable === true
  ? 'win32-portable' : process.platform;
