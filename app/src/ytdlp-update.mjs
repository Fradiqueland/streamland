import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {runProcess} from './core.mjs';

const assets = {
  'win32-x64':'yt-dlp.exe', 'win32-arm64':'yt-dlp_arm64.exe',
  'darwin-x64':'yt-dlp_macos', 'darwin-arm64':'yt-dlp_macos',
  'linux-x64':'yt-dlp_linux', 'linux-arm64':'yt-dlp_linux_aarch64'
};
const limit = 100 * 1024 * 1024;
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const validVersion = version => /^\d{4}\.\d{2}\.\d{2}(?:\.\d{1,6})?$/.test(version);

// Keep the application bundle intact, including on read-only macOS volumes.
export class YtdlpUpdate {
  constructor(directory, {platform=process.platform,arch=process.arch,execute=runProcess}={}) {
    const target = platform + '-' + arch;
    this.asset = assets[target];
    this.execute = execute;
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
  async install(release, fetcher, signal) {
    const version = release.tag_name;
    if (!this.folder || !validVersion(version) || release.draft || release.prerelease) throw Error('Unsupported release');
    const url = 'https://github.com/yt-dlp/yt-dlp/releases/download/' + version + '/' + this.asset;
    const asset = release.assets.find(item=>item.name === this.asset);
    if (asset?.browser_download_url !== url || !Number.isSafeInteger(asset.size) || asset.size < 1 ||
        asset.size > limit || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) throw Error('Invalid release asset');
    let response = await fetcher(url,{signal,redirect:'manual'});
    if ([301,302,303,307,308].includes(response.status)) {
      await response.body?.cancel();
      const location = new URL(response.headers.get('location'));
      if (location.origin !== 'https://release-assets.githubusercontent.com' || location.username || location.password) throw Error('Unexpected release host');
      response = await fetcher(location,{signal,redirect:'error'});
    }
    if (response.status !== 200) { await response.body?.cancel(); throw Error('Download failed'); }
    const id = crypto.randomUUID(), stage = path.join(this.folder,id);
    const file = path.join(stage,this.filename), partial = stage + '.json';
    await fs.promises.mkdir(this.folder,{recursive:true,mode:0o700});
    await fs.promises.mkdir(stage,{mode:0o700});
    try {
      const output = await fs.promises.open(file,'wx',0o600);
      let size = 0;
      try {
        for await (const chunk of response.body) {
          signal.throwIfAborted();
          size += chunk.length;
          if (size > asset.size) throw Error('Unexpected asset size');
          await output.writeFile(chunk);
        }
        await output.sync();
      } finally { await output.close(); }
      if (size !== asset.size) throw Error('Incomplete file');
      const hash = sha256(await fs.promises.readFile(file));
      if ('sha256:' + hash !== asset.digest) throw Error('Checksum mismatch');
      await fs.promises.chmod(file,0o700);
      signal.throwIfAborted();
      const result = await this.execute(file,['--ignore-config','--no-plugin-dirs','--version'],{timeout:20000,signal});
      if (result.stdout.trim() !== version) throw Error('Unexpected version');
      await fs.promises.writeFile(partial,JSON.stringify({id,version,hash}),{flag:'wx',mode:0o600});
      signal.throwIfAborted();
      await fs.promises.rename(partial,this.receipt);
      return {version,file};
    } catch (error) {
      await fs.promises.unlink(partial).catch(()=>{});
      await fs.promises.unlink(file).catch(()=>{});
      await fs.promises.rmdir(stage).catch(()=>{});
      throw error;
    }
  }
}
