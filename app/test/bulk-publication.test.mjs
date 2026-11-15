import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createApplication} from '../src/server.mjs';
import {dispatch} from './transport.mjs';

const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
const response=(value,status=200)=>new Response(JSON.stringify(value),{status});
async function fixture(t,{youtube=2,facebook=1,linked=true,events=1,pagination=false,loop=false}={}){
 const parent=path.resolve('.tmp');fs.mkdirSync(parent,{recursive:true});const root=fs.mkdtempSync(path.join(parent,'bulk-publication-'));
 const calls=[],destinations=[],fail=new Set();
 const provider=async(url,options={})=>{
  const u=new URL(url),token=options.headers?.Authorization?.replace(/^Bearer /,''),target=destinations.find(c=>c.accessToken===token);
  calls.push({url,method:options.method||'GET',body:options.body,target:target?.id});
  if(!target)throw Error('Unexpected account token');
  if(u.pathname.endsWith('/liveStreams'))return response({items:pagination&&!u.searchParams.has('pageToken')?[]:[{id:target.streamId,cdn:{ingestionInfo:{streamName:target.key}}}],...(pagination&&!u.searchParams.has('pageToken')||loop?{nextPageToken:'next'}:{})});
  if(u.pathname.endsWith('/liveBroadcasts'))return response({items:Array.from({length:events},(_,i)=>({id:target.eventId.slice(0,-1)+i,snippet:{title:'Event '+i,channelId:target.accountId},status:{lifeCycleStatus:'ready'},contentDetails:{boundStreamId:target.streamId}}))});
  if(u.pathname.endsWith('/videos')&&(!options.method||options.method==='GET'))return response({items:[{id:target.eventId,etag:'revision-1',snippet:{title:'Original title',description:'Original description',categoryId:'22',channelId:target.accountId},status:{privacyStatus:'private'}}]});
  if(u.pathname.endsWith('/live_videos'))return response({data:[{id:target.eventId,title:'Facebook event',status:'UNPUBLISHED',secure_stream_url:'rtmps://example.test/live/'+target.key,video:{id:target.videoId}}]});
  if(['PUT','POST','PATCH'].includes(options.method))return fail.has(target.id)?response({error:{errors:[{reason:'quotaExceeded'}]}},403):response({id:target.eventId,success:true});
  throw Error('Unexpected provider request: '+url);
 };
 const app=await createApplication({directory:path.join(root,'data'),listen:false,clock:false,portableVault:true,chatOptions:{request:provider}});
 t.after(async()=>{await app.close();assert.ok(root.startsWith(parent+path.sep));fs.rmSync(root,{recursive:true,force:true});});
 const auth=app.studio.chat.auth;auth.configure('YouTube',{clientId:'123-test.apps.googleusercontent.com'});
 for(const [platform,count] of [['YouTube',youtube],['Facebook',facebook]])for(let i=0;i<count;i++){
  const key='PRIVATE-STREAM-KEY-'+platform+'-'+i,id=app.studio.saveChannel({name:platform+' '+i,platform,url:'rtmps://example.test/live',key});
  const c=app.store.data.channels.find(c=>c.id===id),accountId=platform==='YouTube'?'owner-'+i:String(1000+i),accessToken='PRIVATE-ACCESS-'+platform+'-'+i;
  const item={id,platform,accountId,accessToken,key,streamId:'stream-'+i,eventId:platform==='YouTube'?'abcdefghij0':String(2000+i),videoId:String(3000+i)};
  destinations.push(item);
  if(linked)auth.publication.put(c,{id:accountId,name:platform+' account '+i,accessToken,refreshToken:'PRIVATE-REFRESH-'+i,clientId:'123-test.apps.googleusercontent.com',expires:Date.now()+3600000,generation:'generation-'+id});
 }
 const thumbnail=path.join(root,'original-thumbnail.png');fs.writeFileSync(thumbnail,image);
 const request=async(url,body,method=body?'POST':'GET')=>{
  const r=await dispatch(app,url,{method,headers:{Cookie:'go_streams='+app.token,'X-Go-Streams':'1','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  return {status:r.status,value:await r.json()};
 };
 const idle=async()=>{while(app.studio.pendingPreparations.size)await Promise.all([...app.studio.pendingPreparations]);};
 const view=async id=>(await request('/api/broadcast-batches/'+id)).value;
 const prepare=async(fields={title:'Shared title'},options={})=>{
  const r=await request('/api/broadcast-batches',{platform:'YouTube',mode:'apply',channelIds:destinations.map(c=>c.id),fields,...options});assert.equal(r.status,202,JSON.stringify(r.value));await idle();return view(r.value.id);
 };
 const apply=async(plan,targets=plan.rows.map(r=>({id:r.id,eventId:r.eventId})))=>{
  const r=await request('/api/broadcast-batches/'+plan.id+'/apply',{confirmed:true,targets});await idle();return {status:r.status,value:r.status===202?await view(plan.id):r.value};
 };
 const writes=()=>calls.filter(c=>['POST','PUT','PATCH'].includes(c.method));
 return {app,auth,root,thumbnail,calls,destinations,fail,request,idle,view,prepare,apply,writes};
}

test('one confirmed form updates 25 YouTube channels and 20 Facebook Pages with one read of the original thumbnail',async t=>{
 const f=await fixture(t,{youtube:25,facebook:20});const before=f.destinations.map(c=>f.app.store.data.channels.find(x=>x.id===c.id).secret);
 const plan=await f.prepare({title:'Shared programme',description:'Shared description',tags:['Streamland'],thumbnail:f.thumbnail});
 assert.equal(plan.rows.length,45);assert.ok(plan.rows.every(r=>r.status==='ready'));assert.equal(f.writes().length,0);
 let reads=0;const open=fs.promises.open.bind(fs.promises);t.mock.method(fs.promises,'open',async(file,...args)=>{if(file===f.thumbnail)reads++;return open(file,...args);});
 const result=await f.apply(plan);assert.equal(result.status,202);assert.ok(result.value.rows.every(r=>r.status==='applied'));assert.equal(reads,1);
 assert.equal(f.writes().length,90);assert.equal(f.app.studio.jobs.size,0);
 for(const c of f.app.store.data.channels){assert.equal(c.broadcastDetails.fields.thumbnail,f.thumbnail);assert.equal(c.broadcastDetails.fields.title,'Shared programme');}
 assert.deepEqual(f.app.store.data.channels.map(c=>c.secret),before);assert.deepEqual(fs.readFileSync(f.thumbnail),image);
 const publicState=JSON.stringify(result.value);assert.ok(!publicState.includes('PRIVATE-ACCESS'));assert.ok(!publicState.includes('PRIVATE-STREAM-KEY'));
 assert.ok(!fs.readFileSync(f.auth.file,'utf8').includes('PRIVATE-ACCESS'));
 assert.ok(!fs.readdirSync(f.app.store.directory).some(name=>/thumbnail/.test(name)));
});

test('bulk preparation requires explicit confirmation before any provider writes',async t=>{
 const f=await fixture(t),plan=await f.prepare();
 const denied=await f.request('/api/broadcast-batches/'+plan.id+'/apply',{confirmed:false,targets:plan.rows.map(r=>({id:r.id,eventId:r.eventId}))});
 assert.equal(denied.status,400);assert.equal(f.writes().length,0);assert.ok(f.app.store.data.channels.every(c=>!c.broadcastDetails));
});

test('saving drafts works without connected accounts or remote calls',async t=>{
 const f=await fixture(t,{linked:false}),plan=await f.prepare({title:'Draft only'},{mode:'save'}),r=await f.apply(plan);
 assert.ok(r.value.rows.every(row=>row.status==='saved'));assert.equal(f.calls.length,0);assert.ok(f.app.store.data.channels.every(c=>c.broadcastDetails.fields.title==='Draft only'));
});

test('unlinked destinations retain local details without claiming they were published',async t=>{
 const f=await fixture(t,{linked:false}),plan=await f.prepare(),r=await f.apply(plan);
 assert.ok(r.value.rows.every(row=>row.status==='blocked'&&row.saved&&row.applied.length===0));assert.equal(f.writes().length,0);
});

test('retry updates only pending destinations after a provider failure',async t=>{
 const f=await fixture(t),bad=f.destinations[0].id;f.fail.add(bad);
 let plan=await f.prepare(),r=await f.apply(plan);assert.equal(r.value.rows.find(row=>row.id===bad).status,'failed');
 const completed=f.writes().filter(c=>c.target!==bad).length;f.fail.clear();
 const check=await f.request('/api/broadcast-batches/'+plan.id+'/recheck',{});assert.equal(check.status,202);await f.idle();plan=await f.view(plan.id);
 r=await f.apply(plan);assert.ok(r.value.rows.every(row=>row.status==='applied'));assert.equal(f.writes().filter(c=>c.target!==bad).length,completed);
});

test('edited destinations are rejected after review while unchanged destinations can finish',async t=>{
 const f=await fixture(t),plan=await f.prepare(),changed=f.app.store.data.channels[0];
 f.app.store.update(s=>{s.channels.find(c=>c.id===changed.id).url='rtmps://different.example.test/live';});
 const r=await f.apply(plan);assert.equal(r.value.rows.find(row=>row.id===changed.id).status,'failed');assert.equal(f.writes().some(c=>c.target===changed.id),false);
 assert.ok(r.value.rows.filter(row=>row.id!==changed.id).every(row=>row.status==='applied'));
});

test('revoking a reviewed account prevents remote updates under the stale identity',async t=>{
 const f=await fixture(t),plan=await f.prepare(),target=f.destinations[0];f.auth.publication.forget(target.platform,target.accountId);
 const r=await f.apply(plan);assert.equal(r.value.rows.find(row=>row.id===target.id).status,'failed');assert.equal(f.writes().some(c=>c.target===target.id),false);
});

test('ambiguous YouTube events require selection for every destination',async t=>{
 const f=await fixture(t,{youtube:1,facebook:0,events:2}),plan=await f.prepare();assert.equal(plan.rows[0].status,'choose');
 assert.equal((await f.apply(plan)).status,400);assert.equal(f.writes().length,0);
 const r=await f.apply(plan,[{id:plan.rows[0].id,eventId:plan.rows[0].events[1].id}]);assert.equal(r.value.rows[0].status,'applied');
});

test('multiple local channels cannot overwrite the same reviewed remote event in one run',async t=>{
 const f=await fixture(t,{facebook:0});const [a,b]=f.app.store.data.channels;
 f.app.store.update(s=>{s.channels.find(c=>c.id===b.id).secret=a.secret;});f.auth.publication.bind(b,f.destinations[0].accountId);
 const plan=await f.prepare(),r=await f.apply(plan);assert.equal(r.status,400);assert.equal(f.writes().length,0);
});

test('YouTube stream discovery follows pagination without exposing stream keys',async t=>{
 const f=await fixture(t,{youtube:1,facebook:0,pagination:true}),plan=await f.prepare();assert.equal(plan.rows[0].status,'ready');
 assert.equal(f.calls.filter(c=>c.url.includes('/liveStreams')).length,2);assert.ok(f.calls.every(c=>!c.url.includes('PRIVATE-STREAM-KEY')));
});

test('a repeated provider page cursor is blocked rather than entering an endless loop',async t=>{
 const f=await fixture(t,{youtube:1,facebook:0,loop:true}),plan=await f.prepare();assert.equal(plan.rows[0].status,'blocked');assert.equal(f.calls.length,2);assert.equal(f.writes().length,0);
});

test('cross-platform validation skips an incompatible title while applying compatible fields',async t=>{
 const f=await fixture(t),plan=await f.prepare({title:'T'.repeat(150),description:'Compatible description'},{platform:'Facebook'});
 assert.ok(plan.rows.filter(r=>r.platform==='YouTube').every(r=>r.invalid.includes('title')&&!r.keys.includes('title')));
 const r=await f.apply(plan);assert.ok(r.value.rows.every(row=>row.status==='applied'));
 for(const c of f.app.store.data.channels.filter(c=>c.platform==='YouTube'))assert.equal(c.broadcastDetails.fields.title,undefined);
});

test('bulk APIs reject unauthenticated requests without revealing accounts',async t=>{
 const f=await fixture(t);const r=await dispatch(f.app,'/api/broadcast-batches');assert.equal(r.status,401);assert.ok(!r.body.toString().includes('PRIVATE-ACCESS'));
});
