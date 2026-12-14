import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {createInflateRaw,crc32} from 'node:zlib';
import {runProcess} from './core.mjs';
import {later} from './component-store.cjs';

const media='FFmpeg / FFprobe';
const builds='https://ffmpeg.martin-riedl.de';
const repos={Electron:'electron/electron',[media]:'GyanD/codexffmpeg','yt-dlp':'yt-dlp/yt-dlp'};
const ytAssets={'win32-x64':'yt-dlp.exe','darwin-x64':'yt-dlp_macos','darwin-arm64':'yt-dlp_macos','linux-x64':'yt-dlp_linux'};
const MiB=1024*1024;
async function metadata(url,{fetcher,signal}) {
  const r=await fetcher(url,{signal,redirect:'error',headers:{'User-Agent':'Streamland-dependency-check'}});
  if(!r.ok){await r.body?.cancel();throw Error('Release unavailable');}
  const chunks=[];
  let size=0;
  for await(const chunk of r.body){
    if((size+=chunk.length)>4*MiB)throw Error('Oversized metadata');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}
export async function release(name,current,options) {
  const {platform,arch}=options;
  if(name===media&&platform!=='win32'){
    const html=await metadata(builds+'/',options);
    const prefix='/download/'+(platform==='darwin'?'macos':'linux')+'/'+(arch==='x64'?'amd64':arch)+'/';
    let selected;
    for(const [,dir,version] of html.matchAll(/href="(\/download\/\w+\/\w+\/\d+_(\d+(?:\.\d+){1,3})\/)ffmpeg\.zip"/g)){
      if(dir.startsWith(prefix)&&html.includes('"'+dir+'ffprobe.zip"')&&(!selected||later(version,selected.version)))selected={version,base:builds+dir};
    }
    if(!selected)throw Error('No stable media build');
    return selected;
  }
  if(name==='Node.js'){
    const entries=JSON.parse(await metadata('https://nodejs.org/dist/index.json',options));
    const version=entries.find(x=>x.lts&&x.version.startsWith('v'+current.split('.')[0]+'.'))?.version.slice(1);
    return {version,base:'https://nodejs.org/dist/v'+version+'/'};
  }
  const repo=repos[name];
  const info=JSON.parse(await metadata('https://api.github.com/repos/'+repo+'/releases/latest',options));
  if(info.draft||info.prerelease)throw Error('Unstable release');
  const version=info.tag_name.replace(/^v/,'');
  if(name==='yt-dlp'&&!/^\d{4}\.\d{2}\.\d{2}(?:\.\d+)?$/.test(version))throw Error('Invalid release');
  return {version,assets:info.assets,base:'https://github.com/'+repo+'/releases/download/'+info.tag_name+'/'};
}
async function download(file,url,sha,size,{fetcher,signal}) {
  const limit=400*MiB;
  if(!/^[a-f0-9]{64}$/.test(sha)||size!==undefined&&(!Number.isSafeInteger(size)||size<1||size>limit))throw Error('Invalid checksum or size');
  let response=await fetcher(url,{signal,redirect:'manual'});
  if(url.startsWith('https://github.com/')&&[301,302,303,307,308].includes(response.status)){
    await response.body?.cancel();
    const target=new URL(response.headers.get('location'));
    if(target.origin!=='https://release-assets.githubusercontent.com'||target.username||target.password)throw Error('Unexpected release host');
    response=await fetcher(target,{signal,redirect:'error'});
  }
  if(response.status!==200){await response.body?.cancel();throw Error('Download failed');}
  const hash=crypto.createHash('sha256');
  let bytes=0;
  const output=await fs.open(file,'wx',0o600);
  try{
    for await(const chunk of response.body){
      signal.throwIfAborted();
      if((bytes+=chunk.length)>(size??limit))throw Error('Oversized file');
      hash.update(chunk);
      await output.writeFile(chunk);
    }
    await output.sync();
  }finally{await output.close();}
  if(!bytes||size!==undefined&&size!==bytes||hash.digest('hex')!==sha)throw Error('Download integrity failure');
}

// Read the checksum-verified ZIP as ordinary files only. No shell, symlinks, ZIP64
// or external unzip dependency. Limit both the index and expanded payload.
export async function unpack(file,dir,selection,signal) {
  const handle=await fs.open(file,'r');
  async function read(offset,length){
    const buf=Buffer.alloc(length);
    if(offset<0||(await handle.read(buf,0,length,offset)).bytesRead!==length)throw Error('Incomplete ZIP');
    return buf;
  }
  try{
    const end=await read((await handle.stat()).size-22,22);
    if(end.readUInt32LE()!==0x06054b50||end.readUInt32LE(12)>4*MiB)throw Error('Invalid ZIP index');
    const index=await read(end.readUInt32LE(16),end.readUInt32LE(12));
    let total=0,pos=0;
    const files=new Set();
    for(let i=0;i<end.readUInt16LE(10);i++){
      signal.throwIfAborted();
      const entry=index.subarray(pos);
      if(entry.readUInt32LE()!==0x02014b50)throw Error('Invalid ZIP member');
      const length=entry.readUInt16LE(28),name=entry.toString('utf8',46,46+length);
      pos+=46+length+entry.readUInt16LE(30)+entry.readUInt16LE(32);
      if(name.endsWith('/')||selection&&!selection.has(name))continue;
      if(name.split('/').some(s=>!s||s==='.'||s==='..'||/[:\\\x00-\x1f]|[. ]$/.test(s)))throw Error('Invalid ZIP path');
      const method=entry.readUInt16LE(10),size=entry.readUInt32LE(24),packed=entry.readUInt32LE(20);
      if(![0,8].includes(method)||(total+=size)>1024*MiB||files.size>=512)throw Error('Unsupported archive');
      const offset=entry.readUInt32LE(42),header=await read(offset,30);
      if(header.readUInt32LE()!==0x04034b50)throw Error('Invalid ZIP header');
      const start=offset+30+header.readUInt16LE(26)+header.readUInt16LE(28);
      const target=path.join(dir,selection?path.basename(name):name);
      await fs.mkdir(path.dirname(target),{recursive:true,mode:0o700});
      let bytes=0,crc=0;
      const source=packed?createReadStream(file,{start,end:start+packed-1}):[];
      await pipeline(source,...(method===8?[createInflateRaw()]:[]),async function*(input){
        for await(const chunk of input){
          if((bytes+=chunk.length)>size)throw Error('Oversized member');
          crc=crc32(chunk,crc);
          yield chunk;
        }
      },createWriteStream(target,{flags:'wx',mode:0o700}),{signal});
      if(bytes!==size||crc!==entry.readUInt32LE(16))throw Error('ZIP integrity failure');
      files.add(name);
    }
    if(!files.size||selection&&files.size!==selection.size)throw Error('Missing component');
  }finally{await handle.close();}
}

export async function stage(name,info,dir,options){
  const {platform,arch,signal,execute=runProcess}=options;
  const {version,base,assets}=info;
  const ext=platform==='win32'?'.exe':'';
  const archive=path.join(dir,'.download');
  const target=platform+'-'+arch;
  if(!ytAssets[target])throw Error('Unsupported platform');
  async function github(filename,dest=archive){
    const asset=assets.find(a=>a.name===filename);
    if(asset?.browser_download_url!==base+filename||!Number.isSafeInteger(asset.size)||!/^sha256:[a-f0-9]{64}$/.test(asset.digest))throw Error('Invalid release asset');
    await download(dest,base+filename,asset.digest.slice(7),asset.size,options);
  }
  async function check(tool,args,env){
    signal.throwIfAborted();
    const file=path.join(dir,tool+ext);
    await fs.chmod(file,0o700);
    const {stdout}=await execute(file,args,{timeout:30000,signal,env});
    const actual=tool.startsWith('ff')?stdout.match(/^ff(?:mpeg|probe) version n?(\d+(?:\.\d+)+)(?:[-\s]|$)/)?.[1]:stdout.trim().replace(/^v/,'');
    if(actual!==version)throw Error('Unexpected executable version');
  }
  if(name==='yt-dlp'){
    await github(ytAssets[target],path.join(dir,'yt-dlp'+ext));
    await check('yt-dlp',['--ignore-config','--no-plugin-dirs','--version']);
    return;
  }
  if(name==='Electron'){
    await github('electron-v'+version+'-'+target+'.zip');
    await unpack(archive,dir,null,signal);
    await check('electron',['-p','process.versions.electron'],{...process.env,ELECTRON_RUN_AS_NODE:'1'});
  }else if(name==='Node.js'&&platform==='darwin'){
    const pkg='node-v'+version+'-darwin-'+arch,filename=pkg+'.tar.gz';
    const sums=await metadata(base+'SHASUMS256.txt',options);
    const sha=sums.split(/\r?\n/).find(line=>line.slice(64).trim()===filename)?.slice(0,64);
    await download(archive,base+filename,sha,undefined,options);
    await execute('/usr/bin/tar',['-xzf',archive,'-C',dir,'--strip-components','2',pkg+'/bin/node'],{timeout:90000,signal});
    await check('node',['--version']);
  }else if(name===media){
    const tools=['ffmpeg','ffprobe'];
    if(ext){
      const pkg='ffmpeg-'+version+'-full_build';
      await github(pkg+'.zip');
      await unpack(archive,dir,new Set(tools.map(t=>pkg+'/bin/'+t+ext)),signal);
    }else{
      for(const tool of tools){
        const url=base+tool+'.zip';
        const [sha,filename]= (await metadata(url+'.sha256',options)).trim().split(/\s+/);
        if(filename!==tool+'.zip')throw Error('Checksum filename mismatch');
        await download(archive,url,sha,undefined,options);
        await unpack(archive,dir,new Set([tool]),signal);
        await fs.unlink(archive);
      }
    }
    for(const tool of tools)await check(tool,['-version']);
    if(!ext)return;
  }else throw Error('Unsupported component');
  await fs.unlink(archive);
}
