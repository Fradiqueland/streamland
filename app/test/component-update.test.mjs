import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {EventEmitter} from 'node:events';
import {crc32} from 'node:zlib';
import {ComponentStore,treeHash,handoff} from '../src/component-store.cjs';
import {DependencyChecks} from '../src/dependency-check.mjs';
import {unpack} from '../src/component-download.mjs';

const media='FFmpeg / FFprobe';
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function temp(t){
  fs.mkdirSync('.tmp',{recursive:true});
  const dir=fs.mkdtempSync(path.resolve('.tmp/components-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function zip(names) {
  const local=[],central=[];
  let offset=0;
  for(const name of names){
    const data=Buffer.from('test '+name);
    const head=Buffer.alloc(30),index=Buffer.alloc(46),file=Buffer.from(name);
    head.writeUInt32LE(0x04034b50);
    head.writeUInt32LE(crc32(data),14);
    head.writeUInt32LE(data.length,18);
    head.writeUInt32LE(data.length,22);
    head.writeUInt16LE(file.length,26);
    index.writeUInt32LE(0x02014b50);
    head.copy(index,6,4,30);
    index.writeUInt32LE(offset,42);
    local.push(head,file,data);central.push(index,file);
    offset+=head.length+file.length+data.length;
  }
  const end=Buffer.alloc(22),entries=Buffer.concat(central);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(names.length,10);
  end.writeUInt32LE(entries.length,12);
  end.writeUInt32LE(offset,16);
  return Buffer.concat([...local,entries,end]);
}
function fixture(t,platform,arch){
  const directory=temp(t),mac=platform==='darwin',win=platform==='win32';
  const engine=mac?'Node.js':'Electron';
  const target=platform+'-'+arch;
  const responses=new Map();
  function github(repo,tag,filename,bytes){
    const url='https://github.com/'+repo+'/releases/download/'+tag+'/'+filename;
    responses.set('https://api.github.com/repos/'+repo+'/releases/latest',JSON.stringify({tag_name:tag,assets:[{name:filename,size:bytes.length,digest:'sha256:'+sha(bytes),browser_download_url:url}]}));
    responses.set(url,bytes);
  }
  if(mac){
    const base='https://nodejs.org/dist/',file='node-v24.5.0-darwin-'+arch+'.tar.gz';
    responses.set(base+'index.json',JSON.stringify([{version:'v26.1.0',lts:true},{version:'v24.5.0',lts:true}]));
    responses.set(base+'v24.5.0/SHASUMS256.txt',sha('test')+'  '+file);
    responses.set(base+'v24.5.0/'+file,'test');
  }else github('electron/electron','v45.7.0','electron-v45.7.0-'+target+'.zip',zip([win?'electron.exe':'electron','resources/default_app.asar']));
  if(win)github('GyanD/codexffmpeg','9.1','ffmpeg-9.1-full_build.zip',zip(['ffmpeg','ffprobe'].map(x=>'ffmpeg-9.1-full_build/bin/'+x+'.exe')));
  else{
    const domain='https://ffmpeg.martin-riedl.de',base='/download/'+(mac?'macos':'linux')+'/'+(arch==='x64'?'amd64':arch)+'/123_9.1/';
    responses.set(domain+'/',['ffmpeg','ffprobe'].map(x=>'href="'+base+x+'.zip"').join(' '));
    for(const x of ['ffmpeg','ffprobe']){
      const bytes=zip([x]);
      responses.set(domain+base+x+'.zip',bytes);
      responses.set(domain+base+x+'.zip.sha256',sha(bytes)+'  '+x+'.zip');
    }
  }
  github('yt-dlp/yt-dlp','2026.12.12',win?'yt-dlp.exe':mac?'yt-dlp_macos':'yt-dlp_linux','test');
  const executed=[];
  const opts={directory,platform,arch,versions:{[engine]:mac?'24.4.0':'45.6.0',[media]:'9.0','yt-dlp':'2026.12.06'},
    fetcher:async url=>{assert.ok(responses.has(url),url);return new Response(responses.get(url));},
    execute:async(file,args)=>{
      if(file==='/usr/bin/tar'){
        assert.equal(args.at(-1),'node-v24.5.0-darwin-'+arch+'/bin/node');
        fs.writeFileSync(path.join(args[3],'node'),'test');
        return;
      }
      const tool=path.basename(file,'.exe');
      executed.push(tool);
      return {stdout:tool.startsWith('ff')?tool+' version 9.1 build':tool==='node'?'v24.5.0':tool==='electron'?'45.7.0':'2026.12.12'};
    }};
  return {opts,engine,executed,responses};
}
for(const [platform,arch] of [['win32','x64'],['linux','x64'],['darwin','x64'],['darwin','arm64']]){
  test('atomic component set on '+platform+' '+arch,async t=>{
    const {opts,engine,executed}=fixture(t,platform,arch);
    const checks=new DependencyChecks(opts);
    await checks.check(false);
    assert.deepEqual(await checks.installAll(),{updated:[engine,media,'yt-dlp'],restartRequired:true});
    assert.deepEqual(executed,[platform==='darwin'?'node':'electron','ffmpeg','ffprobe','yt-dlp']);
    const tools=checks.tools({});
    assert.equal(checks.tools({ffmpeg:'own'}).ffmpeg,'own');
    assert.equal(new DependencyChecks(opts).tools({}).ffprobe,tools.ffprobe);
    fs.appendFileSync(tools.ffmpeg,'broken');
    const recovered=new DependencyChecks(opts);
    assert.deepEqual(recovered.store.current,{});
    assert.deepEqual(recovered.tools({}),{});
    checks.close();
  });
}

test('bad checksum on final download discards the whole uncommitted set',async t=>{
  const {opts,executed,responses}=fixture(t,'linux','x64');
  const checks=new DependencyChecks(opts);
  await checks.check(false);
  responses.set('https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp_linux','oops');
  await assert.rejects(checks.installAll(),/anterior/);
  assert.deepEqual(executed,['electron','ffmpeg','ffprobe']);
  assert.deepEqual(fs.readdirSync(checks.store.root),[]);
  assert.deepEqual(checks.tools({}),{});
  assert.ok(checks.state.components.every(item=>item.outdated));
});

test('failed engine startup restores the last verified transaction',async t=>{
  const dir=temp(t),store=new ComponentStore(dir);
  function entry(version){
    const id=crypto.randomUUID(),folder=path.join(store.root,id);
    fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'file'),version);
    return {id,version,hash:treeHash(folder)};
  }
  const previous={'yt-dlp':entry('2026.12.06')};
  store.save({Electron:entry('45.7.0'),'yt-dlp':entry('2026.12.12')},previous);
  const child=await handoff(dir,'Electron',[],{version:'45.6.0',launch(){
    const child=new EventEmitter();
    process.nextTick(()=>child.emit('exit',1));
    return child;
  }});
  assert.equal(child,null);
  assert.deepEqual(new ComponentStore(dir).current,previous);
});

test('ZIP extraction rejects unsafe paths before writing',async t=>{
  const dir=temp(t),archive=path.join(dir,'archive');
  fs.writeFileSync(archive,zip(['../unexpected']));
  await assert.rejects(unpack(archive,path.join(dir,'stage'),null,new AbortController().signal),/path/);
  assert.ok(!fs.existsSync(path.join(dir,'unexpected')));
});
