import test from 'node:test';
import assert from 'node:assert/strict';
import {Window} from 'happy-dom';
import {openMigration,inspectMigration,migrationSettings,migrationRestoreNotice,restoreDecisions} from '../public/migration-ui.js';
import {applyMigrationInterface,collectMigrationInterface,validateMigrationInterface} from '../public/migration-preferences.js';
import {setLanguage} from '../public/i18n.js';

const base={language:'pt-PT',layout:'grid',compact:true};
const sceneKey='go-streams-scenes',bumperKey='go-streams-recorder-scenes-bumpers';
const makeStorage=start=>{
  const values=new Map(Object.entries(start));
  return {getItem:k=>values.has(k)?values.get(k):null,removeItem:k=>values.delete(k),setItem:(k,v)=>values.set(k,v)};
};

test('migration transfers the saved scene and bumper whitelists, replacing only Streamland preferences',()=>{
  const origin=makeStorage({[sceneKey]:JSON.stringify({intro:{title:'Concerto',notes:'🎵',layout:'split'}}),
    [bumperKey]:JSON.stringify({intro:'clip-a',outro:'',live:false,recording:true}),unrelated:'private'});
  const prefs=collectMigrationInterface(base,origin);
  assert.equal(prefs.studioStorage[sceneKey].intro.title,'Concerto');
  assert.equal(prefs.studioStorage[sceneKey].intro.notes,'🎵');
  assert.equal(prefs.studioStorage[bumperKey].live,false);
  assert.equal(Object.hasOwn(prefs.studioStorage,'unrelated'),false);
  const target=makeStorage({unrelated:'keep','go-streams-recorder-scenes':'old'});
  applyMigrationInterface(prefs,target);
  assert.equal(target.getItem('unrelated'),'keep');assert.equal(target.getItem('go-streams-recorder-scenes'),null);
  assert.equal(target.getItem('media-layout'),'grid');assert.equal(target.getItem('go-streams-language'),'pt-PT');
  assert.deepEqual(collectMigrationInterface(base,target),prefs);
  for(const source of [{other:{}},{[sceneKey]:{intro:{notes:'x'.repeat(30001)}}},{[sceneKey]:{main:{logo:'https://untrusted.example/logo'}}},
    {[bumperKey]:{recording:'yes'}},{[bumperKey]:{intro:'../file.mp4'}},{[sceneKey]:{main:{microphone:'other'}}}]){
    assert.throws(()=>validateMigrationInterface({...base,studioStorage:source}),/interface/);
  }
});

test('failed browser preference write retains its previous values and leaves unrelated data alone',()=>{
  const target=makeStorage({[sceneKey]:'previous',other:'safe','media-layout':'grid'}),set=target.setItem;
  target.setItem=(key,value)=>{if(value==='list')throw Error('quota');set(key,value);};
  assert.throws(()=>applyMigrationInterface({...base,layout:'list'},target),/quota/);
  assert.equal(target.getItem(sceneKey),'previous');assert.equal(target.getItem('media-layout'),'grid');
  assert.equal(target.getItem('other'),'safe');assert.equal(target.getItem('nav-compact'),null);
});

test('studio inspection submits the original binary file with a Unicode password separate from its URL',async()=>{
  const file=new Blob(['test-archive']),pass='segredo-🔒-2026',result={id:'staged-1',media:[]};
  assert.equal(await inspectMigration(file,pass,async (url,options)=>{
    assert.equal(url,'/api/migration/inspect');assert.equal(options.body,file);
    assert.equal(Buffer.from(options.headers['X-Streamland-Password'],'base64').toString('utf8'),pass);
    assert.equal(options.headers['X-Go-Streams'],'1');assert.equal(options.redirect,'error');
    assert.equal(options.mode,'same-origin');assert.equal(options.referrerPolicy,'same-origin');
    return {ok:true,json:async()=>result};
  }),result);
  await assert.rejects(inspectMigration(new Blob([]),pass,()=>assert.fail('no upload')),/streamland/);
});

function setup(t,{request}={}){
  setLanguage('pt-PT',{persist:false});
  const window=new Window(),doc=window.document,globals=new Map(),requests=[];
  const install=(key,value)=>{globals.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{value,writable:true,configurable:true});};
  install('document',doc);install('localStorage',makeStorage({}));install('sessionStorage',makeStorage({}));
  const result={reloads:0,restored:0,modal:doc.createElement('dialog')};result.modal.id='dialog';doc.body.append(result.modal);
  install('location',{reload:()=>result.reloads++});
  const staged={id:'staged-42',media:[{id:'a',title:'Song <cover>',filename:'song.mp4'},{id:'b',title:'Music',filename:'music.mov'}]};
  install('fetch',async (url,init)=>{requests.push({url,init});return {ok:true,json:async()=>staged};});
  function dialog(title,content,submit,options){
    result.modal.innerHTML='<h2></h2><form id="modal-form">'+content+'</form>';
    result.modal.querySelector('h2').textContent=title;
    if(!result.modal.open)result.modal.showModal();
    result.submit=submit;result.options=options;
  }
  const api=async(url,body,method)=>{
    requests.push({url,body,method});
    const override=request?.(url,body,method);
    if(override!==undefined)return override;
    if(url.endsWith('/pick'))return {path:'/media/song.mp4'};
    if(url.endsWith('/export'))return {id:'archive-'+requests.filter(call=>call.url.endsWith('/export')).length,expires:Date.now()+3600000};
    return {ok:true,interface:base};
  };
  t.after(async()=>{for(const [key,descriptor] of globals)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];await window.happyDOM.close();});
  Object.assign(result,{window,doc,requests,stage:staged,open:action=>openMigration(action,{dialog,api,interfacePreferences:()=>base,onRestored:()=>result.restored++})});
  return result;
}
const values=object=>new Map(Object.entries(object));

test('an older export finishing late preserves the newest download',async t=>{
  const pending=[];
  const ui=setup(t,{request:url=>url.endsWith('/export')?new Promise(resolve=>pending.push(resolve)):undefined});
  const passwords=values({password:'long-password',repeat:'long-password'});
  ui.open('migration-export');const older=ui.submit(passwords);
  ui.modal.close();ui.open('migration-export');const newer=ui.submit(passwords);
  const expires=Date.now()+3600000;
  pending[1]({id:'newest',expires});await newer;
  pending[0]({id:'outdated',expires});await older;
  assert.equal(ui.modal.querySelector('a[download]').getAttribute('href'),'/api/migration/files/newest');
  assert.match(migrationSettings(),/files\/newest/);
  assert.ok(ui.requests.some(call=>call.method==='DELETE'&&call.url.endsWith('/outdated')));
  assert.ok(!ui.requests.some(call=>call.method==='DELETE'&&call.url.endsWith('/newest')));
});

test('a late file picker cannot replace a new decision or report a stale error',async t=>{
  let pick;
  const ui=setup(t,{request:url=>url.endsWith('/pick')?new Promise((resolve,reject)=>{pick={resolve,reject};}):undefined});
  ui.open('migration-restore');
  await ui.submit(values({archive:new Blob(['archive']),password:'long-password'}));
  const row=ui.modal.querySelector('[data-migration-row]'),select=row.querySelector('select'),input=row.querySelector('input');
  const locate=()=>{select.value='locate';select.onchange();};
  const button=row.querySelector('[data-migration-pick]'),alert=row.querySelector('[role=alert]');
  locate();const old=button.onclick();
  ui.modal.querySelector('[data-migration-skip]').click();locate();
  pick.resolve({path:'/obsolete.mp4'});await old;
  assert.equal(input.value,'');
  const failed=button.onclick();input.value='/current.mp4';input.oninput();
  pick.reject(Error('Old failure'));await failed;
  assert.equal(alert.hidden,true);assert.equal(input.value,'/current.mp4');
  const active=button.onclick();pick.reject(Error('Current failure'));await active;
  assert.equal(alert.hidden,false);input.oninput();assert.equal(alert.hidden,true);
});

test('export prepares an explicitly downloadable file after matching passwords',async t=>{
  const ui=setup(t);ui.open('migration-export');
  await assert.rejects(ui.submit(values({password:'long-password',repeat:'other'})));
  assert.equal(ui.requests.length,0);
  await ui.submit(values({password:'long-password',repeat:'long-password'}));
  assert.equal(ui.requests[0].url,'/api/migration/export');assert.deepEqual(ui.requests[0].body.interface,{...base,studioStorage:{}});
  assert.equal(ui.modal.querySelector('a[download]').getAttribute('href'),'/api/migration/files/archive-1');
  assert.match(migrationSettings(),/data-action="migration-restore"/);
  ui.open('migration-export');await ui.submit(values({password:'long-password',repeat:'long-password'}));
  assert.equal(ui.modal.querySelector('a[download]').getAttribute('href'),'/api/migration/files/archive-2');
  assert.ok(ui.requests.some(call=>call.url.endsWith('/archive-1')&&call.method==='DELETE'));
});

test('restore previews choices, requires a decision for each video and final confirmation, and never uploads the selected local media',async t=>{
  const ui=setup(t);ui.open('migration-restore');
  await ui.submit(values({archive:new Blob(['archive']),password:'long-password'}));
  const form=ui.doc.querySelector('form'),rows=form.querySelectorAll('[data-migration-row]');
  assert.equal(form.querySelector('[data-migration-row] .form-error'),null,'picker errors must not intercept errors from the whole restore form');
  assert.equal(rows.length,2);assert.equal(rows[0].querySelector('legend').textContent,'Song <cover>');
  assert.equal(rows[0].querySelector('select').value,'');assert.equal(rows[0].querySelector('input').disabled,true);
  await assert.rejects(ui.submit(values({'confirmed':'on'})));
  assert.equal(ui.requests.some(call=>call.url.endsWith('/restore')),false);
  form.querySelector('[data-migration-skip]').click();assert.equal(rows[1].querySelector('select').value,'skip');
  const choice=rows[0].querySelector('select');choice.value='locate';choice.dispatchEvent(new ui.window.Event('change'));
  assert.equal(rows[0].querySelector('input').required,true);await rows[0].querySelector('[data-migration-pick]').onclick();
  assert.equal(rows[0].querySelector('input').value,'/media/song.mp4');
  assert.match(form.querySelector('[data-migration-counts]').textContent,/associados: 1 · Ficheiros ignorados: 1 · Por decidir: 0/);
  await assert.rejects(ui.submit(new ui.window.FormData(form)));
  form.querySelector('[name=confirmed]').checked=true;
  await ui.submit(new ui.window.FormData(form));
  const restored=ui.requests.find(call=>call.url==='/api/migration/restore');
  assert.deepEqual({...restored.body.decisions},{a:'/media/song.mp4',b:null});
  assert.equal(Object.hasOwn(restored.body,'password'),false);assert.equal(restored.body.confirmed,true);
  assert.equal(ui.reloads,1);assert.equal(ui.restored,1);
  assert.match(migrationRestoreNotice(),/pausados/);assert.equal(migrationRestoreNotice(),'');
});

test('closing the file review discards its staged data without applying any changes',async t=>{
  const ui=setup(t);ui.open('migration-restore');
  await ui.submit(values({archive:new Blob(['archive']),password:'long-password'}));
  ui.modal.close();ui.modal.dispatchEvent(new ui.window.Event('close'));
  assert.equal(ui.requests.some(call=>call.url==='/api/migration/files/staged-42'&&call.method==='DELETE'),true);
  assert.equal(ui.restored,0);assert.equal(ui.reloads,0);
  assert.deepEqual({...restoreDecisions([],values({confirmed:'on'}))},{});
});
