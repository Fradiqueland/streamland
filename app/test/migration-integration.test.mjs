import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createApplication} from '../src/server.mjs';
import {runProcess,toolsFor} from '../src/core.mjs';
import {dispatch} from './transport.mjs';

const pass='Transferência de teste 123';
const preferences={language:'pt-PT',layout:'list',compact:true};
const auth=app=>({'Cookie':'go_streams='+app.token,'X-Go-Streams':'1'});
const post=(app,url,data)=>dispatch(app,url,{method:'POST',headers:{...auth(app),'Content-Type':'application/json'},body:JSON.stringify(data)});
const inspect=(app,archive,password=pass)=>dispatch(app,'/api/migration/inspect',{method:'POST',headers:{...auth(app),'Content-Type':'application/octet-stream','X-Streamland-Password':Buffer.from(password).toString('base64')},body:archive});
async function value(response) {
  const body=await response.json();
  assert.equal(response.ok,true,JSON.stringify(body));
  return body;
}
test('two installations migrate grouped channels and settings, relink or skip individual videos, then reopen the same profile',async t=>{
  const parent=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'streamland-transfer-test-'));
  let source,target,restarted;
  const start=name=>createApplication({directory:path.join(parent,name),listen:false,clock:false,portableVault:true});
  t.after(async()=>{
    await Promise.all([source,target,restarted].filter(Boolean).map(app=>app.close()));
    fs.rmSync(parent,{recursive:true,force:true,maxRetries:3});
  });
  source=await start('source');
  target=await start('target');
  const group=source.studio.saveChannelGroup('Música');
  const channel=source.studio.saveChannel({name:'Concerto',platform:'Facebook',url:'rtmps://example.test/live',key:'secret-stage-key',groupId:group.id});
  const original=path.join(parent,'original.mp4'), relinked=path.join(parent,'video-na-vps.mp4');
  await runProcess(toolsFor({}).ffmpeg,['-v','error','-f','lavfi','-i','color=size=64x48:rate=5','-t','0.6','-c:v','libx264','-y',original]);
  await source.studio.importMedia([original]);
  const first=source.store.data.media[0];
  const second={...first,id:'skipped-media',title:'Opcional',thumbnail:false,path:path.join(parent,'missing.mp4')};
  source.store.update(data=>{data.media.push(second);});
  const playlist=source.studio.savePlaylist({name:'Programa',mediaIds:[first.id,second.id,first.id],quality:'720p',loop:false});
  source.studio.schedule({playlistId:playlist,channelIds:[channel],at:new Date(Date.now()+8e7).toISOString(),armed:true,confirmed:true});
  fs.renameSync(original,relinked);
  target.studio.saveChannel({name:'Existing destination channel',url:'rtmp://localhost/live',key:'old-key'});
  const originalState=structuredClone(target.store.data);
  const exported=await value(await post(source,'/api/migration/export',{password:pass,interface:preferences}));
  const archive=await dispatch(source,'/api/migration/files/'+exported.id,{headers:auth(source)});
  assert.equal(archive.status,200);
  assert.equal(archive.body.includes(Buffer.from('secret-stage-key')),false);
  assert.equal(archive.body.includes(fs.readFileSync(relinked)),false);
  assert.equal((await inspect(target,archive.body,'incorrect password')).ok,false);
  const preview=await value(await inspect(target,archive.body));
  assert.deepEqual(new Set(preview.media.map(m=>m.id)),new Set([first.id,second.id]));
  assert.ok(preview.media.every(item=>!JSON.stringify(item).includes(parent)));
  const decisions={[first.id]:relinked,[second.id]:null};
  const restore=body=>post(target,'/api/migration/restore',{id:preview.id,confirmed:true,...body});
  for (const invalid of [{decisions,confirmed:false},{decisions:{}},{decisions:{...decisions,[first.id]:original}}]) {
    assert.equal((await restore(invalid)).ok,false);
    assert.deepEqual(target.store.data,originalState);
    assert.equal(fs.existsSync(path.join(parent,'target','active-profile.json')),false);
  }
  const result=await value(await restore({decisions}));
  assert.equal(result.interface.language,'pt-PT');
  const data=target.store.data;
  assert.deepEqual(data.channelGroups,source.store.data.channelGroups);
  assert.equal(data.channels[0].groupId,group.id);
  assert.equal(data.channels[0].id,channel);
  assert.equal(target.studio.vault.decrypt(data.channels[0].secret),'secret-stage-key');
  assert.notEqual(data.channels[0].secret,source.store.data.channels[0].secret);
  assert.deepEqual(data.media.map(m=>m.path),[relinked]);
  assert.deepEqual(data.playlists[0].mediaIds,[first.id,first.id]);
  assert.equal(data.schedules[0].armed,false);
  assert.equal((await dispatch(target,'/api/media/'+first.id,{headers:auth(target)})).status,200);
  assert.equal((await restore({decisions})).status,410);
  await target.close();
  restarted=await start('target');
  assert.deepEqual(restarted.store.data.media.map(m=>m.path),[relinked]);
  assert.equal(restarted.studio.vault.decrypt(restarted.store.data.channels[0].secret),'secret-stage-key');
  assert.equal(restarted.store.directory,target.store.directory);
  assert.ok(fs.existsSync(relinked));
});
