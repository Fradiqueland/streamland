import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {ChannelLogin} from '../src/channel-login.mjs';
import {createApplication} from '../src/server.mjs';
import {destinations,guideText,platformInstructions} from '../public/channel-guide.js';
import {languages} from '../public/i18n.js';

test('each destination has a dashboard or a custom-server guide in each application language',()=>{
  assert.equal(Object.keys(destinations).length,9);
  for(const [name,[address,route]] of Object.entries(destinations)){
    if(name!=='Personalizado') assert.equal(new URL(address).protocol,'https:');
    assert.ok(route);
  }
  for(const [locale] of languages) {
    const copy=guideText(locale);
    assert.equal(copy.length,12);
    assert.ok(copy.every(t=>t.trim().length>0));
    if(locale!=='en')assert.notEqual(copy,guideText('en'));
    for(const name of Object.keys(destinations).filter(name=>name!=='Personalizado')) {
      const specific=platformInstructions(name,locale);
      assert.ok(specific.length>20);
      if(locale!=='en')assert.notEqual(specific,platformInstructions(name,'en'));
    }
  }
});

test('unavailable service preserves manual setup and a cancelled or expired session cannot redeem',async t=>{
  const login=new ChannelLogin(async()=>{throw Error('offline');});
  t.after(()=>login.close());
  assert.deepEqual(await login.providers(),{providers:[],available:false});
  assert.throws(()=>login.start('YouTube',4317));
  const first=login.start('Instagram',4317);
  await login.callback(new URLSearchParams({state:first.state,cancelled:'1'}));
  assert.equal(login.status(first.state).status,'cancelled');
  await assert.rejects(login.callback(new URLSearchParams({state:first.state,ticket:randomBytes(32).toString('base64url')})));
  const next=login.start('Twitch',4317);
  login.sessions.get(next.state).expires=0;
  assert.throws(()=>login.status(next.state));
});

test('overlapping provider lookups share one request and a later lookup can recover',async t=>{
  let finish,calls=0;
  const login=new ChannelLogin(()=>{calls++;return new Promise(resolve=>{finish=resolve;});});
  t.after(()=>login.close());
  const first=login.providers(),second=login.providers();
  assert.equal(calls,1);
  finish(Response.json({}, {status:503}));
  assert.deepEqual(await Promise.all([first,second]),Array(2).fill({providers:[],available:false}));
  const next=login.providers();
  finish(Response.json({providers:['Instagram']}));
  assert.deepEqual(await next,{providers:['Instagram']});
  assert.equal(calls,2);
});

test('discovery distinguishes a service outage, an empty configuration and recently verified providers',async t=>{
  let response;
  const login=new ChannelLogin(async()=>Response.json(response));
  t.after(()=>login.close());
  const unavailable={available:false,providers:[]};
  response={providers:'Facebook'};
  assert.deepEqual(await login.providers(),unavailable);
  response={providers:['Instagram','Facebook','Instagram']};
  assert.deepEqual(await login.providers(),{providers:['Instagram','Facebook']});
  response={};
  assert.deepEqual(await login.providers(),{providers:['Instagram','Facebook'],available:false,stale:true});
  login.lastDiscovery.expires=Date.now()-1;
  assert.deepEqual(await login.providers(),unavailable);
  response={providers:[]};
  assert.deepEqual(await login.providers(),{providers:[]});
  response=null;
  assert.deepEqual(await login.providers(),unavailable);
});

test('discard and shutdown abort account redemption immediately',async t=>{
  let signal;
  const login=new ChannelLogin((url,init)=>new Promise((_,reject)=>{
    signal=init.signal;
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  }));
  t.after(()=>login.close());
  for(const close of [false,true]){
    const {state}=login.start('Instagram',4317);
    assert.ok(login.status(state).expires>Date.now());
    const pending=login.callback(new URLSearchParams({state,ticket:randomBytes(32).toString('base64url')}));
    const rejected=assert.rejects(pending);
    if(close)login.close();else login.discard(state);
    assert.ok(signal.aborted);
    await rejected;
    assert.throws(()=>login.status(state));
  }
});

test('channel form protocol redeems once, binds the selected Page and keeps secrets out of responses',async t=>{
  const directory=mkdtempSync(path.join(tmpdir(),'streamland-provider-'));
  const ticket=randomBytes(32).toString('base64url');
  let challenge,provider='Facebook',account={id:'101',name:'Music',pageToken:'TEST-PAGE-TOKEN',channelUrl:'https://www.facebook.com/101'};
  const request=async(url,options)=>{
    if(url.endsWith('/providers'))return Response.json({providers:['Facebook','Twitch','YouTube']});
    assert.ok(url.endsWith('/redeem'));const body=JSON.parse(options.body);
    assert.equal(body.ticket,ticket);
    assert.equal(createHash('sha256').update(body.verifier).digest('base64url'),challenge);
    return Response.json({provider,accounts:[account]});
  };
  const app=await createApplication({directory,port:0,portableVault:true,clock:false,channelRequest:request});
  t.after(async()=>{await app.close();rmSync(directory,{recursive:true,force:true});});
  const call=async(route,data,method='POST')=>fetch(app.base+route,{method:data===undefined?'GET':method,headers:{cookie:'go_streams='+app.token,'x-go-streams':'1','content-type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
  assert.equal((await fetch(app.base+'/api/channel-login/providers')).status,401);
  assert.deepEqual(await (await call('/api/channel-login/providers')).json(),{providers:['Facebook','Twitch']});
  async function authorize() {
    const flow=await (await call('/api/channel-login',{provider})).json(), start=new URL(flow.url);
    challenge=start.searchParams.get('challenge');
    assert.equal(start.searchParams.get('port'),new URL(app.base).port);
    const callback=app.base+'/oauth/channel?'+new URLSearchParams({state:flow.state,ticket});
    assert.equal((await fetch(callback)).status,200);
    assert.equal((await fetch(callback)).status,410);
    const result=await (await call('/api/channel-login/'+flow.state)).json();
    assert.equal(result.accounts[0].id,account.id);
    assert.doesNotMatch(JSON.stringify(result),/TEST-PAGE-TOKEN|TEST-STREAM-KEY/);
    return flow.state;
  }
  const loginState=await authorize();
  const fields={name:'Music',platform:'Facebook',url:'rtmps://example.test/app',key:'manual-test',accountId:'101',loginState};
  assert.equal((await call('/api/channels',{...fields,platform:'Instagram'})).status,409);
  const response=await call('/api/channels',fields);
  assert.equal(response.status,201);
  const {id}=await response.json();
  assert.equal((await (await call('/api/channels/'+id+'/publication-account')).json()).linked.id,account.id);
  assert.equal((await call('/api/channel-login/'+loginState)).status,410);
  const route='/api/channels/'+id;
  const manual={name:'Music',platform:'Twitch',url:'rtmps://new.example.test/live',key:''};
  assert.equal((await call(route,manual,'PUT')).status,400);
  assert.equal((await (await call(route+'/publication-account')).json()).linked.id,account.id);
  assert.equal((await call(route,{...manual,key:'new-twitch-key'},'PUT')).status,200);
  assert.equal((await call(route,{...fields,loginState:'',key:'new-facebook-key'},'PUT')).status,200);
  assert.equal((await (await call(route+'/publication-account')).json()).linked,null);
  assert.equal((await call(route+'/publication-account',{accountId:account.id},'PUT')).status,200);
  assert.equal((await call(route,{},'DELETE')).status,200);
  assert.equal(app.studio.chat.auth.publication.store().bindings[id],undefined);
  const group=await (await call('/api/channel-groups',{name:'Concerts'})).json();
  for (provider of ['Facebook','Instagram']) {
    account=provider==='Facebook' ? {id:'102',name:'Concert Page',pageToken:'TEST-PAGE-TOKEN'} : {id:'103',name:'@concerts'};
    const pending={name:account.name,platform:provider,url:'',key:''};
    assert.equal((await call('/api/channels',pending)).status,400);
    const session=await authorize();
    const response=await call('/api/channels',{...pending,loginState:session,accountId:account.id});
    assert.equal(response.status,201);
    const {id}=await response.json(), path='/api/channels/'+id;
    const channel=async()=> (await (await call('/api/state')).json()).channels.find(c=>c.id===id);
    assert.equal((await channel()).hasKey,false);
    assert.equal((await call(path+'/group',{groupId:group.id},'PUT')).status,200);
    assert.equal((await channel()).groupId,group.id);
    assert.equal((await call(path,pending,'PUT')).status,200);
    const complete={...pending,url:'rtmps://example.test/live'};
    assert.equal((await call(path,complete,'PUT')).status,400);
    assert.equal((await call(path,{...complete,key:'key-'+id},'PUT')).status,200);
    assert.equal((await channel()).hasKey,true);
    assert.equal((await channel()).groupId,group.id);
    assert.equal(app.studio.chat.auth.publication.identity(await channel()).id,account.id);
  }
  provider='Twitch';account={id:'42',name:'Channel',url:'rtmps://example.test/ingest',key:'TEST-STREAM-KEY'};
  const state=await authorize();
  const created=await call('/api/channels',{name:'Game',platform:provider,accountId:account.id,loginState:state});
  assert.equal(created.status,201);
  assert.doesNotMatch(await (await call('/api/state')).text(),/TEST-PAGE-TOKEN|TEST-STREAM-KEY/);
});

const facebookPageResult = {connected:2,ready:2,failed:0,needsAuthorization:0,discovered:2,facebookDiscovery:{version:0}};

test('new-channel OAuth imports every granted identity, keeps groups on reauthorization and fills only real encoder credentials',async t=>{
  const directory=mkdtempSync(path.join(tmpdir(),'streamland-connected-'));
  const ticket=randomBytes(32).toString('base64url');
  let provider, draftCalls=0;
  const accountId=p=>String(['Facebook','Instagram','Twitch','Restream','LinkedIn','TikTok','Amazon Live'].indexOf(p)+10);
  const channelRequest=async()=> {
    const id=accountId(provider);
    const first={id,name:'Shared name',...(provider==='Facebook'?{pageToken:'TEST-PAGE-TOKEN'}:{}),
      ...(['Twitch','Restream'].includes(provider)?{url:'rtmps://example.test/live',key:'secret-'+id}:{})};
    return Response.json({provider,accounts:provider==='Facebook'?[first,{id:'200',name:'Second',pageToken:'TEST-PAGE-TOKEN'}]:[first]});
  };
  const facebookLiveRequest=async(url,opts)=>{
    draftCalls++;
    assert.equal(opts.body.get('status'),'UNPUBLISHED');
    assert.equal(opts.headers.Authorization,'Bearer TEST-PAGE-TOKEN');
    return url.endsWith('/200/live_videos')?new Response(null,{status:403}):Response.json({secure_stream_url:'rtmps://live.example.test:443/rtmp/secret-fb?source=test'});
  };
  const app=await createApplication({directory,port:0,clock:false,portableVault:true,channelRequest,facebookLiveRequest});
  t.after(async()=>{await app.close();rmSync(directory,{recursive:true,force:true});});
  const call=async(route,body,method='POST')=>fetch(app.base+route,{method:body===undefined?'GET':method,headers:{cookie:'go_streams='+app.token,'x-go-streams':'1','content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  async function connect(p) {
    provider=p;
    const {state}=await (await call('/api/channel-login',{provider,connect:true})).json();
    assert.equal((await fetch(app.base+'/oauth/channel?'+new URLSearchParams({state,ticket}))).status,200);
    const status=await (await call('/api/channel-login/'+state)).json();
    assert.equal(status.status,'connected');
    return status.result;
  }
  for(const p of ['Facebook','Instagram','Twitch','Restream','LinkedIn','TikTok','Amazon Live']) {
    assert.deepEqual(await connect(p),p==='Facebook'?facebookPageResult:{connected:1,ready:['Twitch','Restream'].includes(p)?1:0,failed:0});
  }
  const initial=await (await call('/api/state')).json();
  assert.equal(initial.channels.length,8);
  assert.ok(initial.channels.every(c=>c.connectedAccount));
  assert.doesNotMatch(JSON.stringify(initial),/TEST-PAGE-TOKEN|secret-fb|secret-12/);
  const facebook=initial.channels.find(c=>c.platform==='Facebook'&&c.autoDestination);
  const {id:groupId}=await (await call('/api/channel-groups',{name:'concerts'})).json();
  assert.equal((await call('/api/channels/'+facebook.id+'/group',{groupId},'PUT')).status,200);
  await connect('Facebook');
  assert.equal(draftCalls,0);
  const final=await (await call('/api/state')).json();
  assert.equal(final.channels.length,8);
  assert.equal(final.channels.find(c=>c.id===facebook.id).groupId,groupId);
});

test('two Facebook administrators sharing a Page keep one channel and its group, even with overlapping callbacks and namesakes',async t=>{
  const directory=mkdtempSync(path.join(tmpdir(),'streamland-fb-admins-'));
  const tickets=new Map();
  const channelRequest=async(url,options)=>{
    const admin=tickets.get(JSON.parse(options.body).ticket);
    const pageIds=admin==='A'?['101','201']:['101','301'];
    return Response.json({provider:'Facebook',accounts:pageIds.map(id=>({
      id,name:id==='101'?'Shared Page':'Same display name',pageToken:'token-'+admin+'-'+id,
      channelUrl:'https://www.facebook.com/'+id
    }))});
  };
  const drafts=[];
  const facebookLiveRequest=async(url,options)=>{
    const id=new URL(url).pathname.split('/').at(-2);
    drafts.push(id);
    await new Promise(resolve=>setTimeout(resolve,15));
    return Response.json({secure_stream_url:'rtmps://example.test/live/draft-'+id});
  };
  const app=await createApplication({directory,port:0,clock:false,portableVault:true,channelRequest,facebookLiveRequest});
  t.after(async()=>{await app.close();rmSync(directory,{recursive:true,force:true});});
  const headers={cookie:'go_streams='+app.token,'x-go-streams':'1','content-type':'application/json'};
  const api=async(route,method='GET',body)=> {
    const response=await fetch(app.base+'/api/'+route,{method,headers,body:JSON.stringify(body)});
    assert.ok(response.ok);return response.json();
  };
  async function connect(admin) {
    const {state}=await api('channel-login','POST',{provider:'Facebook',connect:true});
    const ticket=randomBytes(32).toString('base64url');tickets.set(ticket,admin);
    const response=await fetch(app.base+'/oauth/channel?'+new URLSearchParams({state,ticket}));
    assert.equal(response.status,200);
    const status=await api('channel-login/'+state);
    assert.deepEqual(status.result,facebookPageResult);
  }
  const manual=await api('channels','POST',{name:'Custom Page name',platform:'Facebook',channelUrl:'https://m.facebook.com/profile.php?id=101&ref=bookmarks',url:'rtmps://existing.example/live',key:'prior-key'});
  const group=await api('channel-groups','POST',{name:'Concertos'});
  await api('channels/'+manual.id+'/group','PUT',{groupId:group.id});
  const other=await api('channels','POST',{name:'Different destination',platform:'Facebook',channelUrl:'https://example.test/101/',url:'rtmps://other.example/live',key:'other-key'});
  await Promise.all([connect('A'),connect('B')]);
  const initial=(await api('state')).channels;
  assert.equal(initial.length,4);
  assert.deepEqual(drafts,[]);
  const shared=initial.find(c=>c.id===manual.id);
  assert.equal(shared.connectedAccount,'Shared Page');
  assert.equal(shared.name,'Custom Page name');
  assert.equal(shared.url,'rtmps://existing.example/live');
  assert.equal(initial.find(c=>c.id===other.id).connectedAccount,undefined);
  await connect('B');await connect('A');
  const final=(await api('state')).channels;
  assert.equal(final.length,4);
  assert.equal(final.filter(c=>c.channelUrl===shared.channelUrl).length,1);
  assert.equal(final.find(c=>c.id===shared.id).groupId,group.id);
  assert.equal(new Set(final.map(c=>c.channelUrl)).size,4);
  assert.equal(drafts.length,0);
});
