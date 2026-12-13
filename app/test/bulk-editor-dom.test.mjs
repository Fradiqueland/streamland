import test from 'node:test';
import assert from 'node:assert/strict';
import {Window} from 'happy-dom';
import {openBulkEditor} from '../public/bulk-editor.js';
import {setLanguage,languages,tr} from '../public/i18n.js';

const base='/api/broadcast-batches';
const channels=[{id:'yt-one',name:'First channel',platform:'YouTube'}, {id:'yt-two',name:'Second channel',platform:'YouTube'}, {id:'fb-one',name:'Facebook Page',platform:'Facebook'}];
async function fixture(t,{locale='en',selectedIds}={}){
 const window=new Window({url:'http://127.0.0.1:4317/'}), previous={window:globalThis.window,document:globalThis.document};
 globalThis.window=window;globalThis.document=window.document;window.confirm=()=>true;setLanguage(locale,{persist:false});
 t.after(async()=>{await window.happyDOM.close();for(const [name,value] of Object.entries(previous))if(value===undefined)delete globalThis[name];else globalThis[name]=value;setLanguage('en',{persist:false});});
 const calls=[];
 const api=async(url,body)=>{
  calls.push({url,body});
  if(url===base&&!body)return {channels};
  if(url===base&&body)return {id:'batch',phase:'review',mode:body.mode,rows:body.channelIds.map(id=>({...channels.find(c=>c.id===id),status:'ready',selected:true,eventId:'',events:[],manual:[],skipped:[],invalid:[],applied:[],pending:[],keys:Object.keys(body.fields)}))};
  throw Error('Unexpected test API request: '+url);
 };
 await openBulkEditor({api,selectedIds});
 const form=window.document.querySelector('form');
 const input=(name,value)=>{const el=form.elements.namedItem('detail-'+name);el.value=value;el.dispatchEvent(new window.Event('change',{bubbles:true}));return el;};
 const include=(name,checked)=>{const el=form.querySelector('[data-include="'+name+'"]');el.checked=checked;el.dispatchEvent(new window.Event('change',{bubbles:true}));return el;};
 const click=action=>window.document.querySelector('[data-bulk="'+action+'"]').click();
 return {window,form,input,include,click,calls,requests:()=>calls.filter(c=>c.url===base&&c.body)};
}
async function until(predicate){const end=Date.now()+2000;while(!predicate()){if(Date.now()>end)throw Error('Timed out waiting for the editor');await new Promise(r=>setTimeout(r,5));}}

test('unchecked bulk fields do not block confirmation with an irrelevant invalid value',async t=>{
 const f=await fixture(t);f.input('title','One title for both channels');f.input('slow','true');f.input('slowSeconds','500');f.include('slowSeconds',false);
 f.click('review-save');await until(()=>f.requests().length);
 assert.equal(f.requests().length,1);assert.equal(f.requests()[0].body.fields.title,'One title for both channels');
 assert.equal(Object.hasOwn(f.requests()[0].body.fields,'slowSeconds'),false);
});

test('included invalid bulk fields still prevent saving and applying',async t=>{
 const f=await fixture(t);f.input('title','Valid title');f.input('slow','true');f.input('slowSeconds','500');
 assert.equal(f.form.reportValidity(),false);f.click('review-save');await new Promise(r=>setImmediate(r));assert.equal(f.requests().length,0);
});

test('bulk visible selection preserves hidden destinations and applies only the final selection',async t=>{
 const f=await fixture(t);f.input('title','Shared details');
 const filter=f.form.elements.namedItem('filter');filter.value='Facebook';filter.dispatchEvent(new f.window.Event('change',{bubbles:true}));f.click('all');
 filter.value='YouTube';filter.dispatchEvent(new f.window.Event('change',{bubbles:true}));f.click('none');
 f.click('review-save');await until(()=>f.requests().length);assert.deepEqual(f.requests()[0].body.channelIds,['fb-one']);
});

test('camera studio bulk editing respects the explicitly selected destinations',async t=>{
 const f=await fixture(t,{selectedIds:['yt-two']});f.input('title','Selected only');f.click('review-save');await until(()=>f.requests().length);
 assert.deepEqual(f.requests()[0].body.channelIds,['yt-two']);
});

for(const [locale] of languages)test('bulk editor labels and navigation are available in '+locale,async t=>{
 const f=await fixture(t,{locale});const modal=f.window.document.querySelector('dialog');assert.equal(modal.open,true);
 assert.equal(modal.getAttribute('aria-label'),tr('Aplicar a vários canais'));
 for(const field of f.form.querySelectorAll('[id^="detail-"]'))assert.ok(f.form.querySelector('label[for="'+field.id+'"]'),'Label for '+field.id);
 assert.ok(f.window.document.querySelector('[data-bulk="review-save"]').textContent.trim());
 f.input('title','All languages can save');f.click('review-save');await until(()=>f.requests().length);assert.equal(f.requests()[0].body.fields.title,'All languages can save');
});
