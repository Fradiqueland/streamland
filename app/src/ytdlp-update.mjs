import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';


const assets = {
  'win32-x64':'yt-dlp.exe', 'win32-arm64':'yt-dlp_arm64.exe',
  'darwin-x64':'yt-dlp_macos', 'darwin-arm64':'yt-dlp_macos',
  'linux-x64':'yt-dlp_linux', 'linux-arm64':'yt-dlp_linux_aarch64'
};
const limit = 100 * 1024 * 1024;
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const validVersion = version => /^\d{4}\.\d{2}\.\d{2}(?:\.\d{1,6})?$/.test(version);

// Read the per-user yt-dlp installation left by Streamland 2.3.2.
export class YtdlpUpdate {
  constructor(directory, {platform=process.platform,arch=process.arch}={}) {
    const target = platform + '-' + arch;
    this.asset = assets[target];
    if (!directory || !this.asset) return;
    this.folder = path.join(path.resolve(directory),'updates','yt-dlp',target);
    this.receipt = path.join(this.folder,'active.json');
    this.filename = platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  }
  installed() {
    if (!this.folder) return null;
    try {
      const {id,version,hash} = JSON.parse(fs.readFileSync(this.receipt,'utf8'));
      if (!/^[a-f0-9-]{36}$/.test(id) || !validVersion(version)) return null;
      const file = path.join(this.folder,id,this.filename);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > limit || sha256(fs.readFileSync(file)) !== hash) return null;
      return {version,file};
    } catch { return null; }
  }
}
