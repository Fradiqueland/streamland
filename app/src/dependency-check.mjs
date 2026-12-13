import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const appRoot = fileURLToPath(new URL('../',import.meta.url));
const projects = {
  Electron:'electron/electron',
  'FFmpeg / FFprobe':'GyanD/codexffmpeg',
  'yt-dlp':'yt-dlp/yt-dlp'
};

function versionParts(value) {
  if (typeof value !== 'string' || !/^v?\d{1,6}(?:\.\d{1,6}){1,3}$/.test(value)) return null;
  return value.replace(/^v/,'').split('.').map(Number);
}

function later(candidate, current) {
  const x = versionParts(candidate), y = versionParts(current);
  if (!x || !y) throw Error('Invalid component version');
  for (let i=0; i<Math.max(x.length,y.length); i++) {
    const diff = (x[i] || 0) - (y[i] || 0);
    if (diff) return diff > 0;
  }
  return false;
}

export function bundledVersions({root=appRoot,platform=process.platform,arch=process.arch,versions=process.versions}={}) {
  const runtime = path.join(root,'runtime',platform+'-'+arch,'manifest.json');
  if (!['darwin','win32','linux'].includes(platform) || !fs.existsSync(runtime)) return {};
  const read = file => {
    try { return JSON.parse(fs.readFileSync(file,'utf8')); } catch { return {}; }
  };
  return {
    ...(versions.electron ? {Electron:versions.electron} : {'Node.js':versions.node}),
    'FFmpeg / FFprobe':read(runtime).ffmpeg,
    'yt-dlp':read(path.join(root,'vendor','yt-dlp','manifest.json')).version
  };
}

async function latest(name,current,fetcher,signal) {
  const node = name === 'Node.js';
  const url = node ? 'https://nodejs.org/dist/index.json' :
    'https://api.github.com/repos/'+projects[name]+'/releases/latest';
  const response = await fetcher(url,{signal,redirect:'error',headers:{
    'User-Agent':'Streamland-dependency-check',accept:'application/json'
  }});
  if (!response.ok) {
    await response.body?.cancel();
    throw Error('Version service unavailable');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 4*1024*1024) throw Error('Unexpected release metadata size');
    chunks.push(Buffer.from(chunk));
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!node && (data.prerelease || data.draft)) throw Error('Unstable release');
  const candidate = node
    ? data.find(entry => entry.lts && entry.version.startsWith('v'+current.split('.')[0]+'.'))?.version
    : data.tag_name;
  const outdated = later(candidate,current);
  return {name,current,latest:candidate.replace(/^v/,''),outdated};
}

// Only version metadata is fetched. Installation stays with the platform package.
export class DependencyChecks {
  constructor({versions=bundledVersions(),fetcher=fetch}={}) {
    this.versions = versions;
    this.fetcher = fetcher;
    this.state = {status:'idle',components:[]};
    this.controller = new AbortController();
  }
  check(retry=true) {
    if (this.pending) return this.pending;
    if (this.controller.signal.aborted || !Object.keys(this.versions).length) return Promise.resolve(this.state);
    clearTimeout(this.timer);
    this.state = {...this.state,status:'checking'};
    const signal = AbortSignal.any([this.controller.signal,AbortSignal.timeout(12000)]);
    this.pending = Promise.all(Object.entries(this.versions).map(async ([name,current])=>{
      try {
        return await latest(name,current,this.fetcher,signal);
      } catch {
        return {name,current,unavailable:true};
      }
    })).then(components=>{
      if (this.controller.signal.aborted) return this.state;
      const partial = components.some(item=>item.unavailable);
      this.state = {status:partial?'partial':'checked',components};
      if (partial && retry) {
        this.timer = setTimeout(()=>this.check(false),60000);
        this.timer.unref?.();
      }
      return this.state;
    }).finally(()=>{this.pending=null;});
    return this.pending;
  }
  close() {
    this.controller.abort();
    clearTimeout(this.timer);
  }
}
