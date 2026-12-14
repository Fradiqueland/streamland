import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {AppError} from './errors.mjs';
import {YtdlpUpdate} from './ytdlp-update.mjs';

const appRoot = fileURLToPath(new URL('../',import.meta.url));
import crypto from 'node:crypto';
import {release,stage} from './component-download.mjs';
import {ComponentStore,treeHash,later} from './component-store.cjs';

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

export class DependencyChecks {
  constructor({versions=bundledVersions(),fetcher=fetch,directory,platform=process.platform,arch=process.arch,execute}={}) {
    this.versions={...versions};
    this.store=new ComponentStore(directory,platform,arch);
    this.options={platform,arch,execute};
    this.fetcher=fetcher;
    this.controller=new AbortController();
    this.state={status:'idle',components:[],restartRequired:false};
    const legacy=new YtdlpUpdate(directory,this.options).installed();
    if(legacy&&versions['yt-dlp']&&later(legacy.version,versions['yt-dlp'])){
      this.versions['yt-dlp']=legacy.version;
      this.legacy=legacy.file;
    }
    this.managed=new Set();
    this.activate();
  }
  activate(){
    for(const [name,entry] of Object.entries(this.store.current)){
      if(!this.versions[name]||!later(entry.version,this.versions[name]))continue;
      this.versions[name]=entry.version;
      this.managed.add(name);
      if(name==='Electron'||name==='Node.js')this.state.restartRequired=true;
    }
  }
  tools(settings){
    const result={...settings};
    const media='FFmpeg / FFprobe';
    if(this.managed.has(media)){
      for(const tool of ['ffmpeg','ffprobe'])result[tool]||=this.store.file(media,tool);
    }
    if(this.managed.has('yt-dlp'))result.ytdlp||=this.store.file('yt-dlp','yt-dlp');
    else if(this.legacy)result.ytdlp||=this.legacy;
    return result;
  }
  async installAll(){
    if(this.installing||this.pending||this.controller.signal.aborted)throw new AppError('Aguarde a operação de atualização terminar.',409);
    const items=this.state.components.filter(item=>item.outdated);
    if(!items.length||this.state.status!=='checked'||!this.store.root)throw new AppError('Verifique os componentes antes de atualizar.',409);
    clearTimeout(this.timer);
    this.state.status='updating';
    const signal=AbortSignal.any([this.controller.signal,AbortSignal.timeout(900000)]);
    this.installing=this.transaction(items,{...this.options,fetcher:this.fetcher,signal});
    try{return await this.installing;}
    catch{throw new AppError('A atualização falhou. A versão anterior foi mantida.');}
    finally{this.state.status='checked';this.installing=null;}
  }
  async transaction(items,options){
    const {store}=this,created=[],next={...store.current};
    await fs.promises.mkdir(store.root,{recursive:true,mode:0o700});
    try{
      for(const {name,current,latest} of items){
        const info=await release(name,current,options);
        if(info.version!==latest||!later(latest,this.versions[name]))throw Error('Release changed');
        const id=crypto.randomUUID(),dir=path.join(store.root,id);
        await fs.promises.mkdir(dir,{mode:0o700});
        created.push(dir);
        await stage(name,info,dir,options);
        next[name]={id,version:latest,hash:treeHash(dir)};
      }
      store.verify(next);
      options.signal.throwIfAborted();
      store.save(next,store.current);
    }catch(error){
      await Promise.all(created.map(dir=>fs.promises.rm(dir,{recursive:true,force:true}).catch(()=>{})));
      throw error;
    }
    this.activate();
    for(const item of items)Object.assign(item,{current:item.latest,outdated:false});
    return {updated:items.map(item=>item.name),restartRequired:this.state.restartRequired};
  }
  check(retry=true) {
    if (this.installing) return Promise.resolve(this.state);
    if (this.pending) return this.pending;
    if (this.controller.signal.aborted || !Object.keys(this.versions).length) return Promise.resolve(this.state);
    clearTimeout(this.timer);
    this.state = {...this.state,status:'checking'};
    const signal = AbortSignal.any([this.controller.signal,AbortSignal.timeout(12000)]);
    this.pending = Promise.all(Object.entries(this.versions).map(async ([name,current])=>{
      try {
        const {version}=await release(name,current,{...this.options,fetcher:this.fetcher,signal});
        return {name,current,latest:version,outdated:later(version,current)};
      } catch {
        return {name,current,unavailable:true};
      }
    })).then(components=>{
      if (this.controller.signal.aborted) return this.state;
      const partial = components.some(item=>item.unavailable);
      this.state = {...this.state,status:partial?'partial':'checked',components};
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
