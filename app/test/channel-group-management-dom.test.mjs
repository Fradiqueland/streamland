import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {Window} from 'happy-dom';
import {createApplication} from '../src/server.mjs';
import {dispatch} from './transport.mjs';

test('channel groups work through the rendered controls, preserving channels and concurrent moves', async t => {
  const root = path.resolve('.tmp');
  fs.mkdirSync(root, {recursive:true});
  const directory = fs.mkdtempSync(path.join(root, 'channel-group-dom-'));
  const app = await createApplication({directory, listen:false, clock:false, portableVault:true,
    channelRequest:async () => Response.json({providers:[]})});
  const win = new Window({url:'http://localhost/#channels', settings:{disableCSSFileLoading:true, disableJavaScriptFileLoading:true}});
  const doc = win.document;
  const markup = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  doc.body.innerHTML = markup.match(/<body>([\s\S]*)<\/body>/i)[1];
  win.localStorage.setItem('go-streams-language','pt-PT');
  const requests = [];
  const globalBindings = {window:win, document:doc, location:win.location, localStorage:win.localStorage,
    sessionStorage:win.sessionStorage, CustomEvent:win.CustomEvent, FormData:win.FormData};
  const original = new Map(Object.keys(globalBindings).map(key => [key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  for (const [key,value] of Object.entries(globalBindings)) Object.defineProperty(globalThis,key,{configurable:true,value});
  t.mock.method(globalThis,'fetch',async (url, init={}) => {
    if (url === '/api/health') return Response.json({tools:{}});
    if (init.method) requests.push({url, method:init.method, body:JSON.parse(init.body)});
    return dispatch(app,url,{...init,headers:{...init.headers,Cookie:'go_streams='+app.token}});
  });
  t.mock.method(globalThis,'setInterval',() => 0);
  t.after(async () => {
    await win.happyDOM.close();
    for (const [key,descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis,key,descriptor);
      else delete globalThis[key];
    }
    await app.close();
    if (path.dirname(directory) === root && path.basename(directory).startsWith('channel-group-dom-')) fs.rmSync(directory,{recursive:true,force:true});
  });

  const channel = app.studio.saveChannel({name:'Radio <A>', platform:'Twitch', url:'rtmp://127.0.0.1:9/live', key:'local-fixture'});
  const draft = app.studio.saveChannel({name:'Draft', platform:'Twitch', url:'rtmp://127.0.0.1:9/live', key:'draft-fixture'});
  app.store.update(data => {data.channels.find(item => item.id === draft).secret = '';});
  await import('../public/app.js');
  const find = selector => doc.querySelector(selector);
  const field = name => find('#modal-form').elements.namedItem(name);
  const click = (action,id) => find('[data-action="'+action+'"]'+(id ? '[data-id="'+id+'"]' : '')).click();
  async function save() {
    const form = find('#modal-form'), submit = form.onsubmit;
    let pending;
    form.onsubmit = event => { pending = submit.call(form,event); };
    form.requestSubmit();
    assert.ok(pending,'the form passed validation and submitted');
    await pending;
  }
  const filter = value => {
    const select = find('#channel-group-filter');
    select.value = value;
    select.dispatchEvent(new win.Event('change',{bubbles:true}));
  };
  const cardCount = () => doc.querySelectorAll('.channel-card').length;

  assert.equal(cardCount(),2);
  click('channel-group-new');
  field('name').value = 'TV <news>';
  await save();
  const group = app.store.data.channelGroups[0];
  assert.equal(group.name,'TV <news>');
  assert.equal(find('#channel-group-filter').value,'*');
  assert.deepEqual([...find('#channel-group-filter').options].map(option => option.textContent),['Todos os grupos','Sem grupo','TV <news>']);
  click('channel-group-new');
  field('name').value = 'tv <news>';
  await save();
  assert.equal(find('#dialog').open,true);
  assert.equal(find('#modal-form .form-error').hidden,false);
  assert.equal(doc.activeElement,find('#modal-form .form-error'));
  find('#modal-form .cancel').click();
  for (const id of [channel,draft]) {
    click('channel-group-move',id);
    field('groupId').value = group.id;
    await save();
    assert.equal(app.store.data.channels.find(c => c.id === id).groupId,group.id);
  }
  assert.equal(find('.channel-group-heading button span:nth-child(2)').textContent,group.name);
  assert.equal(find('.channel-group-heading news'),null);
  filter('');
  assert.equal(cardCount(),0);
  filter(group.id);
  assert.equal(cardCount(),2);
  click('channel-new');
  assert.equal(field('groupId').value,group.id);
  field('name').value = 'New channel';
  field('url').value = 'rtmp://127.0.0.1:9/live';
  field('key').value = 'new-fixture';
  await save();
  assert.equal(app.store.data.channels.find(c => c.name === 'New channel').groupId,group.id);
  assert.equal(cardCount(),3);

  click('channel-edit',channel);
  app.studio.moveChannelToGroup(channel,'');
  field('name').value = 'Radio edit';
  await save();
  assert.equal(Object.hasOwn(requests.findLast(r => r.url === '/api/channels/'+channel).body,'groupId'),false);
  assert.equal(app.store.data.channels.find(c => c.id === channel).groupId || '', '');
  assert.equal(cardCount(),2);
  click('channel-group-rename',group.id);
  field('name').value = 'News';
  await save();
  assert.equal(find('#channel-group-filter').selectedOptions[0].textContent,'News');
  click('channel-group-delete',group.id);
  assert.match(find('#modal-form').textContent,/Sem grupo/);
  find('#modal-form .cancel').click();
  assert.equal(app.store.data.channelGroups.length,1);
  click('channel-group-delete',group.id);
  await save();
  assert.equal(find('#channel-group-filter').value,'*');
  assert.equal(cardCount(),3);
  filter('');
  assert.equal(cardCount(),3);
  assert.deepEqual(app.store.data.channelGroups,[]);
});
