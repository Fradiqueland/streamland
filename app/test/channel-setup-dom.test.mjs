import test from 'node:test';
import assert from 'node:assert/strict';
import {Window} from 'happy-dom';
import {setupChannelLogin} from '../public/channel-login.js';
import {destinations} from '../public/channel-guide.js';

const settle = () => new Promise(resolve => setImmediate(resolve));
function pending() {
  let resolve,reject;
  const promise = new Promise((yes,no) => { resolve = yes; reject = no; });
  return {promise,resolve,reject};
}
function formFixture(t, api, saved = {}, onConnected) {
  const w = new Window(), doc = w.document;
  const previous = globalThis.document;
  globalThis.document = doc;
  const dlg = doc.createElement('dialog');
  doc.body.append(dlg);
  dlg.innerHTML = '<form><div data-channel-login></div>' +
    Object.keys(destinations).map(p => '<label><input type="radio" name="platform" value="'+p+'" '+(p===(saved.platform||'YouTube')?'checked':'')+'></label>').join('') +
    ['name','url','key','channelUrl','producerUrl','accountId','loginState'].map(k=>'<input name="'+k+'">').join('')+'</form>';
  dlg.showModal();
  const form = dlg.querySelector('form'), field = name => form.elements.namedItem(name);
  for(const key of ['name','url','channelUrl','producerUrl']) field(key).value = saved[key] || '';
  const choose = platform => {
    const radio = [...form.querySelectorAll('[name=platform]')].find(r=>r.value===platform);
    radio.checked = true;
    radio.dispatchEvent(new w.Event('change',{bubbles:true}));
  };
  const auth = form.querySelector('[data-channel-login]');
  setupChannelLogin(form,saved,api,onConnected);
  t.after(async()=>{dlg.close();dlg.dispatchEvent(new w.Event('close'));globalThis.document=previous;await w.happyDOM.close();});
  return {form,field,choose,dlg,w,auth};
}
test('manual drafts stay with their platform, including the stored-key setting and a typed replacement',async t=>{
  const calls=[];
  const {field,choose,auth}=formFixture(t,async url=>{calls.push(url);return {providers:[]};},
    {platform:'Facebook',hasKey:true,name:'Music',url:'rtmps://music.example/app',channelUrl:'https://music.example/'});
  field('key').value='manual-page-key';
  choose('Twitch');
  assert.equal(field('name').value,'Music');
  assert.equal(field('key').value,'');
  assert.equal(field('key').required,true);
  field('url').value='rtmps://game.example/app';
  field('key').value='manual-game-key';
  choose('Facebook');
  assert.equal(field('key').value,'manual-page-key');
  assert.equal(field('url').value,'rtmps://music.example/app');
  assert.equal(field('key').required,false);
  choose('Twitch');
  assert.equal(field('key').value,'manual-game-key');
  assert.equal(field('url').value,'rtmps://game.example/app');
  await settle();
  assert.equal(calls.filter(x=>x.endsWith('/providers')).length,1);
  assert.ok(auth.querySelector('details').open);
});
test('an authorized Meta account can be submitted directly from the picker and cancelling restores manual requirements',async t=>{
  for(const platform of ['Facebook','Instagram']) {
    await t.test(platform,async t=>{
      const api=async(path,data,verb)=>{
        if(verb==='DELETE')return {};
        if(path.endsWith('/providers'))return {providers:[platform]};
        if(data)return {state:'meta',url:'https://example.test/auth'};
        return {status:'ready',accounts:[{name:'Concerts',id:'123'}]};
      };
      const {auth,choose,field,w,form}=formFixture(t,api);
      choose(platform);await settle();auth.querySelector('a.primary').onclick();await settle();
      const select=auth.querySelector('select');select.value='0';select.dispatchEvent(new w.Event('change'));
      const add=auth.querySelector('[data-save-account]');
      assert.equal(add.type,'submit');assert.equal(add.form,form);
      assert.equal(field('url').required,false);assert.equal(field('key').required,false);
      assert.equal(field('accountId').value,'123');
      select.value='';select.dispatchEvent(new w.Event('change'));
      assert.equal(auth.querySelector('[data-save-account]'),null);
      assert.equal(field('url').required,true);assert.equal(field('key').required,true);
    });
  }
});
test('new-channel authorization connects directly from the provider callback without a second save or picker',async t=>{
  let connected, posted;
  const api=async(path,data,verb)=>{
    if(verb==='DELETE')return {};
    if(path.endsWith('/providers'))return {providers:['LinkedIn']};
    if(data){posted=data;return {state:'account',url:'https://example.test/auth'};}
    return {status:'connected',result:{connected:2,ready:0,failed:0}};
  };
  const {auth,choose}=formFixture(t,api,{},(message,counts)=>{connected=counts;});
  choose('LinkedIn');await settle();auth.querySelector('a.primary').onclick();await settle();
  assert.deepEqual(posted,{provider:'LinkedIn',connect:true,locale:'en'});
  assert.deepEqual(connected,{connected:2,ready:0,failed:0});
  assert.equal(auth.querySelector('select'),null);
});
test('cancel ignores a late account result even when a fresh authorization is already open',async t=>{
  const result=pending(), discarded=[];let counter=0;
  const api=async(path,data,verb)=>{
    if(verb==='DELETE') { discarded.push(path); return {}; }
    if(path.endsWith('/providers'))return {providers:['Facebook']};
    if(data)return {url:'https://example.test/auth',state:'state'+(++counter)};
    return result.promise;
  };
  const {auth,choose,field}=formFixture(t,api);
  choose('Facebook');await settle();
  const authorize=auth.querySelector('a.primary');assert.equal(authorize.href,'https://example.test/auth');
  authorize.onclick();
  auth.querySelector('button:not([data-account-authorize])').click();await settle();
  auth.querySelector('[data-account-authorize]').click();await settle();
  result.resolve({status:'ready',accounts:[{id:'outdated',name:'Wrong page'}]});await settle();
  assert.equal(auth.querySelector('select'),null);assert.equal(field('accountId').value,'');
  assert.ok(auth.querySelector('a.primary'));
  assert.deepEqual(discarded,['/api/channel-login/state1']);
});
test('an authorized server is read-only and expiry restores the manual draft without reusing credentials',async t=>{
  const request=pending();
  const api=async(path,data,verb)=>{
    if(verb==='DELETE')return {};
    if(path.endsWith('/providers'))return {providers:['Twitch']};
    if(data)return {state:'s',url:'https://example.test/auth'};
    return request.promise;
  };
  const {auth,choose,field,w}=formFixture(t,api);
  choose('Twitch');field('url').value='rtmps://manual.example/app';field('key').value='manual-draft';
  await settle();auth.querySelector('a.primary').onclick();
  request.resolve({status:'ready',expires:Date.now()+100,accounts:[{name:'Game',id:'42',url:'rtmps://account.example/app',hasKey:true}]});
  await settle();
  const select=auth.querySelector('select');
  select.value='0';select.dispatchEvent(new w.Event('change'));
  assert.equal(field('accountId').value,'42');
  assert.equal(field('url').readOnly,true);assert.equal(field('key').disabled,true);
  assert.equal(field('key').value,'');
  await new Promise(resolve=>setTimeout(resolve,140));
  assert.equal(field('accountId').value,'');assert.equal(field('loginState').value,'');
  assert.equal(field('url').value,'rtmps://manual.example/app');
  assert.equal(field('key').value,'manual-draft');
  assert.equal(field('url').readOnly,false);assert.equal(field('key').disabled,false);
  assert.ok(auth.querySelector('details').open);assert.ok(auth.querySelector('button'));
});
test('switching out of a pending login deletes its late session and leaves the new guide intact',async t=>{
  const request=pending(), deleted=[];
  const api=async(path,data,verb)=>{
    if(verb==='DELETE'){deleted.push(path);return {};}
    if(path.endsWith('/providers'))return {providers:['Facebook']};
    return request.promise;
  };
  const {auth,choose}=formFixture(t,api);
  choose('Facebook');await settle();
  choose('YouTube');request.resolve({state:'late',url:'https://example.test/auth'});await settle();
  assert.deepEqual(deleted,['/api/channel-login/late']);assert.equal(auth.querySelector('a.primary'),null);
  assert.match(auth.querySelector('summary').textContent,/YouTube/);
});
test('Facebook and Instagram keep a visible authorization action while checking, offline, unconfigured and ready',async t=>{
  const checking=pending(), start=pending();
  let discovery=()=>checking.promise,starts=0;
  const api=async(path,data,verb)=>{
    if(verb==='DELETE')return {};
    if(path.endsWith('/providers'))return discovery();
    starts++;
    return start.promise;
  };
  const {auth,choose}=formFixture(t,api);
  const action=()=>auth.querySelector('[data-account-authorize]');
  choose('Facebook');
  assert.match(action().textContent,/Facebook/);
  assert.equal(action().disabled,false);
  assert.ok(auth.querySelector('details').open);
  choose('Instagram');
  assert.match(action().textContent,/Instagram/);
  checking.reject(Error('timeout'));await settle();
  assert.match(auth.querySelector('[role=status]').textContent,/unreachable/);
  discovery=async()=>({providers:[]});
  action().click();await settle();
  assert.match(action().textContent,/Instagram/);assert.equal(starts,0);
  assert.match(auth.querySelector('[role=status]').textContent,/not enabled/);
  choose('Facebook');await settle();
  assert.match(action().textContent,/Facebook/);
  discovery=async()=>({providers:['Facebook','Instagram']});
  action().click();await settle();
  assert.equal(starts,1);
  assert.ok(action().disabled);assert.ok(auth.querySelector('details').open);
  start.resolve({state:'current',url:'https://example.test/start'});await settle();
  assert.equal(action().tagName,'A');assert.equal(action().href,'https://example.test/start');
});
test('broker discovery outage allows an explicit Meta authorization attempt and leaves other platforms manual',async t=>{
  let starts=0;
  const api=async(path,data,verb)=>{
    if(verb==='DELETE')return {};
    if(path.endsWith('/providers'))return {providers:[],available:false};
    starts++;return {state:'s',url:'https://example.test/start'};
  };
  const {auth,choose}=formFixture(t,api);
  choose('Twitch');await settle();assert.equal(auth.querySelector('[data-account-authorize]'),null);
  choose('Instagram');await settle();assert.equal(starts,0);
  auth.querySelector('[data-account-authorize]').click();await settle();
  assert.equal(starts,1);assert.match(auth.querySelector('[role=status]').textContent,/unreachable/);
  assert.equal(auth.querySelector('a[data-account-authorize]').href,'https://example.test/start');
});
