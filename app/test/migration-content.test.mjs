import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {Store,Vault,Studio,probe,runProcess,toolsFor} from '../src/core.mjs';
import {Downloads} from '../src/downloads.mjs';
import {collectMigration,migrationMedia,restoreMigrationContent} from '../src/migration-content.mjs';

const prefs = {language:'pt-PT',layout:'grid',compact:false,studioStorage:{
  'go-streams-scenes-bumpers':{intro:'keep',outro:'skip',live:true}
}};
const root = path.resolve('.tmp');
fs.mkdirSync(root,{recursive:true});
const sampleMeta = {size:16,duration:2,fps:25,width:24,height:24};
function studio(parent,name) {
  const store = new Store(path.join(parent,name));
  return new Studio(store,new Vault(store.directory,{portable:true}));
}

test('migration relinks selected files without copying video, retains HTTPS media, skips references and keeps channel keys',async t=>{
  const folder = fs.mkdtempSync(path.join(root,'migration-content-'));
  const source = studio(folder,'source'), dest = studio(folder,'dest');
  t.after(async()=>{
    await Promise.all([source.shutdown(),dest.shutdown()]);
    if (!folder.startsWith(root+path.sep) || !path.basename(folder).startsWith('migration-content-')) throw Error('Unsafe cleanup');
    fs.rmSync(folder,{recursive:true,force:true});
  });
  // The source files don't have to be accessible to build or inspect the archive.
  const original = path.join(folder,'offline','old film.mp4'), missing = path.join(folder,'other','intro.mp4');
  const chosen = path.join(folder,'moved clip.mp4');
  const tools = toolsFor({});
  await runProcess(tools.ffmpeg,['-v','error','-f','lavfi','-i','color=size=24x24:rate=25','-t','0.4','-c:v','libx264','-y',chosen]);
  const rebound = await probe(chosen,tools.ffprobe);
  const image = path.join(folder,'art.png');
  fs.writeFileSync(image,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=','base64'));
  const channel = source.saveChannel({name:'Music',platform:'YouTube',url:'rtmp://localhost/live',key:'source-key'});
  source.store.update(s=>{
    s.media=[
      {...sampleMeta,id:'keep',title:'Clip',path:original},
      {...sampleMeta,id:'skip',title:'Outro',path:missing},
      {...sampleMeta,id:'remote',source:'https',title:'Online',path:'https://example.test/movie.mp4'}
    ];
    s.channels[0].broadcastDetails={platform:'YouTube',revision:1,fields:{thumbnail:image}};
    s.channelGroups=[{id:'music',name:'Música'}];s.channels[0].groupId='music';
    s.downloads=[{id:'downloaded',title:'Same library clip',path:original,status:'completed',mediaId:'keep'},
      {id:'skipped-download',title:'Skipped',path:missing,status:'completed',mediaId:'skip'}];
    s.playlists=[{id:'both',name:'Both',mediaIds:['skip','keep','skip','keep','remote'],loop:true,quality:'720p'},
      {id:'only',name:'Only',mediaIds:['skip'],loop:false,quality:'720p'}];
    const schedule={channelIds:[channel],at:'2099-06-26T12:00:00Z',status:'pending',armed:true};
    s.schedules=[{...schedule,id:'survives',playlistId:'both'},{...schedule,id:'removed',playlistId:'only'},
      {...schedule,id:'history',mediaId:'skip',status:'triggered',armed:false}];
    s.channelPlans={[channel]:{mediaId:'skip',countdown:4}};
  });
  const {manifest,files}=await collectMigration(source.store,source.vault,prefs);
  assert.deepEqual(files.map(f=>path.extname(f.path)),['.png']);
  assert.equal(JSON.stringify(manifest).includes(original.replaceAll('\\','\\\\')),false);
  assert.deepEqual(migrationMedia(manifest).map(choice=>[choice.id,choice.filename]),[['keep','old film.mp4'],['skip','intro.mp4']]);
  const staged = new Map(files.map(file=>[file.name,file.path]));
  const restore=choices=>restoreMigrationContent(manifest,staged,dest.store,dest.vault,dest.store.directory,dest.store.directory,choices);
  await assert.rejects(restore({keep:chosen}),/migração/i);
  await assert.rejects(restore({keep:chosen,skip:'../wrong.mp4'}),/migração/i);
  const result=await restore({keep:chosen,skip:null});
  const s=result.data;
  assert.deepEqual(s.channels.map(c=>[c.groupId,dest.vault.decrypt(c.secret)]),[['music','source-key']]);
  assert.deepEqual(s.media.map(m=>m.path),[fs.realpathSync(chosen),'https://example.test/movie.mp4']);
  assert.equal(s.media[0].duration,rebound.duration);
  assert.deepEqual(s.playlists.map(p=>p.mediaIds),[['keep','keep','remote'],[]]);
  assert.deepEqual(s.schedules.map(item=>[item.id,item.armed]),[['survives',false],['history',false]]);
  assert.deepEqual(s.channelPlans,{});
  assert.equal(result.interface.studioStorage['go-streams-scenes-bumpers'].outro,'');
  assert.equal(result.interface.studioStorage['go-streams-scenes-bumpers'].intro,'keep');
  assert.equal(s.downloads[1].status,'interrupted');
  assert.ok(fs.existsSync(s.channels[0].broadcastDetails.fields.thumbnail));
  dest.store.update(state=>Object.assign(state,s));
  const downloads=new Downloads(dest);
  assert.equal(downloads.file('downloaded'),fs.realpathSync(chosen));
  downloads.remove('downloaded');assert.ok(fs.existsSync(chosen));
  assert.ok(!fs.readdirSync(dest.store.directory,{recursive:true}).some(file=>file.endsWith('.mp4')));
  await downloads.shutdown();
});
