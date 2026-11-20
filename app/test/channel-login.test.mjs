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
  provider='Twitch';account={id:'42',name:'Channel',url:'rtmps://example.test/ingest',key:'TEST-STREAM-KEY'};
  const state=await authorize();
  const created=await call('/api/channels',{name:'Game',platform:provider,accountId:account.id,loginState:state});
  assert.equal(created.status,201);
  assert.doesNotMatch(await (await call('/api/state')).text(),/TEST-PAGE-TOKEN|TEST-STREAM-KEY/);
});
