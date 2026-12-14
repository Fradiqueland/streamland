// Shared by the bundled launcher and the server. Never modify a running executable.
// Hash Electron archives as files, even when running inside Electron.
const fs=process.versions.electron ? require('original-fs') : require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const versionPattern=/^\d{1,6}(?:\.\d{1,6}){1,3}$/;
const groups=['Electron','Node.js','FFmpeg / FFprobe','yt-dlp'];
function later(a,b) {
  if(!versionPattern.test(a)||!versionPattern.test(b)) throw Error('Invalid version');
  const x=a.split('.').map(Number),y=b.split('.').map(Number);
  for(let i=0;i<4;i++) if((x[i]||0)!==(y[i]||0)) return (x[i]||0)>(y[i]||0);
  return false;
}
function treeHash(root) {
  const hash=crypto.createHash('sha256'),buf=Buffer.allocUnsafe(1024*1024);
  function visit(dir) {
    for(const name of fs.readdirSync(dir).sort()){
      const file=path.join(dir,name),stat=fs.lstatSync(file);
      if(stat.isDirectory()){visit(file);continue;}
      if(!stat.isFile())throw Error('Invalid component file');
      hash.update(JSON.stringify([path.relative(root,file),stat.size]));
      const fd=fs.openSync(file,'r');
      try{let size;while((size=fs.readSync(fd,buf,0,buf.length,null))>0)hash.update(buf.subarray(0,size));}
      finally{fs.closeSync(fd);}
    }
  }
  if(!fs.lstatSync(root).isDirectory())throw Error('Invalid component directory');
  visit(root);
  return hash.digest('hex');
}
class ComponentStore {
  constructor(directory,platform=process.platform,arch=process.arch) {
    this.root=directory && path.resolve(directory,'updates','components',platform+'-'+arch);
    this.receipt=this.root && path.join(this.root,'active.json');
    this.ext=platform==='win32'?'.exe':'';
    this.current={};this.previous={};
    if(!this.receipt||!fs.existsSync(this.receipt))return;
    try {
      const record=JSON.parse(fs.readFileSync(this.receipt,'utf8'));
      this.previous=record.previous || {};
      this.verify(record.current);
      this.current=record.current;
    } catch {this.recover();}
  }
  verify(entries) {
    for(const [name,e] of Object.entries(entries)){
      if(!groups.includes(name)||!versionPattern.test(e.version)||!/^[a-f0-9-]{36}$/.test(e.id)||
        treeHash(path.join(this.root,e.id))!==e.hash)throw Error('Component integrity check failed');
    }
  }
  file(name,executable) {
    const entry=this.current[name];
    return entry && path.join(this.root,entry.id,executable+this.ext);
  }
  save(current,previous) {
    const temp=this.receipt+'.'+crypto.randomUUID();
    try{
      fs.writeFileSync(temp,JSON.stringify({current,previous}),{flag:'wx',mode:0o600,flush:true});
      fs.renameSync(temp,this.receipt);
    }finally{try{fs.unlinkSync(temp);}catch{}}
    this.previous=previous;this.current=current;
  }
  recover() {
    try{this.verify(this.previous);}catch{this.previous={};}
    this.recovered=true;
    this.current=this.previous;this.previous={};
    try{this.save(this.current,{});}catch{} // Always leave the original installation usable.
  }
}

// The original executable remains the supervisor. Wait for the new engine to
// finish initialization before handing it the session. A failed trial falls
// back to the last verified set and ultimately to the bundled engine.
function handoff(directory,engine,args,{launch=spawn,version=engine==='Electron'?process.versions.electron:process.versions.node,timeout=60000}={}) {
  if(process.env.STREAMLAND_ENGINE_TRIAL)return null;
  const store=new ComponentStore(directory);
  function attempt() {
    const entry=store.current[engine];
    if(!entry||!later(entry.version,version))return null;
    const exe=store.file(engine,engine==='Electron'?'electron':'node');
    const nonce=crypto.randomUUID(),marker=path.join(store.root,nonce+'.ready');
    return new Promise(resolve=>{
      let child,watch,timer,settled=false;
      const finish=ok=>{
        if(settled)return;
        settled=true;clearInterval(watch);clearTimeout(timer);
        try{fs.unlinkSync(marker);}catch{}
        if(ok){child.unref();resolve(child);return;}
        store.recover();
        resolve(attempt());
      };
      try {
        child=launch(exe,args,{stdio:'ignore',windowsHide:true,env:{...process.env,STREAMLAND_ENGINE_TRIAL:nonce}});
        child.once('error',()=>finish(false));
        child.once('exit',()=>finish(fs.existsSync(marker)));
        watch=setInterval(()=>{if(fs.existsSync(marker))finish(true);},150);
        timer=setTimeout(()=>{
          if(fs.existsSync(marker))return finish(true);
          try{if(!child.kill('SIGKILL'))finish(false);}catch{finish(false);}
        },timeout);
      } catch {finish(false);}
    });
  }
  return attempt();
}
function ready(directory) {
  const nonce=process.env.STREAMLAND_ENGINE_TRIAL;
  if(!/^[a-f0-9-]{36}$/.test(nonce||''))return;
  const marker=path.resolve(directory,'updates','components',process.platform+'-'+process.arch,nonce+'.ready');
  fs.writeFileSync(marker,'ok',{flag:'wx',mode:0o600});
  delete process.env.STREAMLAND_ENGINE_TRIAL;
}
module.exports={ComponentStore,later,treeHash,handoff,ready};
