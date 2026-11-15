import test from 'node:test';
import assert from 'node:assert/strict';
import {Window} from 'happy-dom';
import {RecorderPanel} from '../public/recorder.js';
import {aspectCrop,movedCrop,resizedCrop,editedCrop} from '../public/recorder-geometry.js';
import {languages,setLanguage,tr} from '../public/i18n.js';

const aspects=['16:9','9:16','1:1','4:3','3:4'],handles=['nw','n','ne','e','se','s','sw','w'];
function inside(r){assert.ok(r.width>0&&r.height>0);assert.ok(r.x>=-1e-10&&r.y>=-1e-10&&r.x+r.width<=1+1e-10&&r.y+r.height<=1+1e-10);}
function ratio(r,w,h,aspect){inside(r);const [x,y]=aspect.split(':').map(Number);assert.ok(Math.abs(r.width*w/(r.height*h)-x/y)<1e-9);}
for(const [w,h] of [[1920,1080],[1080,1920],[3440,1440],[1280,1024],[24000,800]])for(const aspect of aspects)test('automatic '+aspect+' framing on '+w+'x'+h,()=>{
 const r=aspectCrop(w,h,aspect);ratio(r,w,h,aspect);assert.ok(r.width===1||r.height===1);assert.ok(Math.abs(r.x-(1-r.width)/2)<1e-9);
 for(const [dx,dy] of [[-100,-100],[100,100],[.2,-.2]]){const n=movedCrop(r,dx,dy);ratio(n,w,h,aspect);assert.equal(n.width,r.width);assert.equal(n.height,r.height);}
});
for(const aspect of aspects)test('all eight '+aspect+' handles keep the crop inside the source',()=>{
 const w=1920,h=1080,full=aspectCrop(w,h,aspect),r={x:.5-full.width*.2,y:.5-full.height*.2,width:full.width*.4,height:full.height*.4};
 for(const handle of handles)for(const [dx,dy] of [[.1,0],[-.1,0],[0,.1],[0,-.1],[10,-10],[-10,10],[0,0]]){
  const n=resizedCrop(r,handle,dx,dy,w,h,aspect);ratio(n,w,h,aspect);if(handle==='se'){assert.ok(Math.abs(n.x-r.x)<1e-9);assert.ok(Math.abs(n.y-r.y)<1e-9);}
 }
 for(const field of ['width','height'])for(const v of [0,.01,.3,1,100,NaN])ratio(editedCrop(r,field,v,w,h,aspect),w,h,aspect);
});
test('original keeps free crop resizing',()=>{
 assert.deepEqual(aspectCrop(1920,1080,'original'),{x:0,y:0,width:1,height:1});const r={x:.2,y:.3,width:.4,height:.4},n=resizedCrop(r,'se',.1,.2,1920,1080,'original');
 for(const [key,v] of Object.entries({x:.2,y:.3,width:.5,height:.6}))assert.ok(Math.abs(n[key]-v)<1e-9);
 for(const edge of handles)for(const d of [-10,10])inside(resizedCrop(r,edge,d,d,1920,1080,'original'));
});
for(const aspect of aspects)test('automatic '+aspect+' crop fills the recorded canvas with the selected pixels',()=>{
 const [a,b]=aspect.split(':').map(Number),calls=[],p=new RecorderPanel({api(){},toast(){}});p.config={mode:'screen',aspect};p.screenVideo={videoWidth:1920,videoHeight:1080};p.crop=aspectCrop(1920,1080,aspect);p.canvas={width:a*100,height:b*100,getContext:()=>({fillRect(){},drawImage(...args){calls.push(args);}})};
 p.draw();assert.equal(calls.length,1);const v=calls[0];for(const [actual,expected] of [[v[1],p.crop.x*1920],[v[2],p.crop.y*1080],[v[3],p.crop.width*1920],[v[4],p.crop.height*1080],[v[5],0],[v[6],0],[v[7],p.canvas.width],[v[8],p.canvas.height]])assert.ok(Math.abs(actual-expected)<1e-8);
});
async function fixture(t,locale='en'){
 const win=new Window({url:'http://127.0.0.1:4317/'}),previous={};for(const [name,value] of Object.entries({window:win,document:win.document,navigator:win.navigator})){previous[name]=Object.getOwnPropertyDescriptor(globalThis,name);Object.defineProperty(globalThis,name,{configurable:true,writable:true,value});}
 setLanguage(locale,{persist:false});const container=win.document.createElement('main');win.document.body.append(container);const panel=new RecorderPanel({api:async()=>({}),toast:m=>assert.fail(m)});panel.mount(container,{});
 const source=panel.$('.recorder-source-stage'),capture=new Set();source.getBoundingClientRect=()=>({left:0,top:0,width:800,height:450});source.setPointerCapture=id=>capture.add(id);source.hasPointerCapture=id=>capture.has(id);source.releasePointerCapture=id=>capture.delete(id);
 panel.$('[name="mode"]').value='screen';panel.$('[name="sound"]').value='none';panel.config={mode:'screen',sound:'none',quality:1080,aspect:'original'};panel.screenVideo={videoWidth:1920,videoHeight:1080};panel.output={getTracks:()=>[]};panel.canvas={};panel.draw=()=>{};
 const aspect=value=>{const el=panel.$('[name="aspect"]');el.value=value;el.dispatchEvent(new win.Event('change',{bubbles:true}));};
 const pointer=(target,type,x,y,id=1)=>target.dispatchEvent(new win.PointerEvent(type,{bubbles:true,button:0,isPrimary:true,pointerId:id,clientX:x,clientY:y}));
 const drag=(target,x,y,dx,dy)=>{pointer(target,'pointerdown',x,y);pointer(source,'pointermove',x+dx,y+dy);pointer(source,'pointerup',x+dx,y+dy);};
 t.after(async()=>{panel.releaseDevices();await win.happyDOM.close();for(const [name,d] of Object.entries(previous))if(d)Object.defineProperty(globalThis,name,d);else delete globalThis[name];setLanguage('en',{persist:false});});return {panel,win,source,aspect,pointer,drag,capture};
}
test('framing is inside the preview panel and switches to portrait result without recapturing',async t=>{
 const {panel:p,aspect}=await fixture(t);aspect('9:16');assert.equal(p.$('.recorder-region').closest('.recorder-preview-panel'),p.$('.recorder-preview-panel'));assert.equal(p.$('.recorder-region').hidden,false);assert.equal(p.$('.recorder-stage').hidden,true);assert.equal(p.element.querySelectorAll('[data-crop-handle]').length,8);ratio(p.crop,1920,1080,'9:16');assert.deepEqual([p.canvas.width,p.canvas.height],[1080,1920]);
 const stream=p.output;p.$('[data-recorder="edit-area"]').click();assert.equal(p.$('.recorder-stage').hidden,false);assert.equal(p.$('.recorder-region').hidden,true);assert.equal(p.$('.recorder-stage').style.aspectRatio,'1080 / 1920');assert.equal(p.output,stream);p.$('[data-recorder="edit-area"]').click();assert.equal(p.$('.recorder-region').hidden,false);
});
test('crop can be dragged again after releasing and resized with horizontal or vertical movement',async t=>{
 const {panel:p,aspect,drag,capture}=await fixture(t);aspect('9:16');const old={...p.crop};drag(p.$('.recorder-crop-box'),400,225,80,0);assert.ok(Math.abs(p.crop.x-old.x-.1)<1e-9);assert.equal(p.crop.width,old.width);assert.equal(capture.size,0);
 drag(p.$('.recorder-crop-box'),480,225,-160,0);assert.ok(Math.abs(p.crop.x-old.x+.1)<1e-9);const handle=p.$('[data-crop-handle="se"]');drag(handle,480,430,-40,0);assert.ok(p.crop.width<old.width);const small=p.crop.width;drag(handle,440,350,0,20);assert.ok(p.crop.width>small);ratio(p.crop,1920,1080,'9:16');assert.equal(capture.size,0);
});
test('numeric edits preserve ratio and full-source and automatic reset remain available',async t=>{
 const {panel:p,win,aspect}=await fixture(t);aspect('9:16');const el=p.$('[name="crop-width"]');el.value='20';el.dispatchEvent(new win.Event('input',{bubbles:true}));ratio(p.crop,1920,1080,'9:16');assert.ok(Math.abs(p.crop.width-.2)<1e-9);p.$('[data-recorder="full-area"]').click();assert.deepEqual(p.crop,{x:0,y:0,width:1,height:1});p.$('[data-recorder="reset-area"]').click();ratio(p.crop,1920,1080,'9:16');assert.equal(p.crop.height,1);
});
test('keyboard edits work and recording lifecycle locks all crop controls',async t=>{
 const {panel:p,win,aspect,drag}=await fixture(t);aspect('9:16');const box=p.$('.recorder-crop-box'),x=p.crop.x,handle=p.$('[data-crop-handle="se"]');box.dispatchEvent(new win.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));assert.ok(Math.abs(p.crop.x-x-.01)<1e-9);handle.dispatchEvent(new win.KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}));ratio(p.crop,1920,1080,'9:16');
 for(const state of [{starting:true},{id:'recording'},{finishing:true},{preparing:true}]){Object.assign(p,{starting:false,id:null,finishing:false,preparing:false},state);p.controls();const old={...p.crop};drag(box,400,200,100,0);box.dispatchEvent(new win.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));assert.deepEqual(p.crop,old);assert.equal(p.$('[data-recorder="edit-area"]').disabled,true);assert.equal(handle.disabled,true);}Object.assign(p,{starting:false,id:null,finishing:false,preparing:false});
});
test('lost pointer capture and closing preview end crop gestures',async t=>{
 const {panel:p,source,aspect,pointer}=await fixture(t);aspect('9:16');pointer(p.$('.recorder-crop-box'),'pointerdown',400,200);pointer(source,'pointermove',440,200);pointer(source,'lostpointercapture',440,200);const old={...p.crop};pointer(source,'pointermove',600,200);assert.deepEqual(p.crop,old);pointer(p.$('.recorder-crop-box'),'pointerdown',400,200);p.releaseDevices();assert.equal(p.pointerCleanup,null);pointer(source,'pointermove',600,200);assert.deepEqual(p.crop,old);
});
test('changing ratio during a gesture prevents restoring the old crop',async t=>{
 const {panel:p,source,aspect,pointer,capture}=await fixture(t);aspect('9:16');pointer(p.$('.recorder-crop-box'),'pointerdown',400,200);pointer(source,'pointermove',440,200);aspect('1:1');const old={...p.crop};assert.equal(capture.size,0);pointer(source,'pointermove',600,200);assert.deepEqual(p.crop,old);ratio(p.crop,1920,1080,'1:1');
});
for(const [locale] of languages)test('framing labels translated in '+locale,async t=>{const {panel:p,aspect}=await fixture(t,locale);aspect('9:16');assert.equal(p.$('[data-recorder="edit-area"]').textContent,tr('Ver resultado da gravação'));assert.equal(p.$('[data-recorder="reset-area"]').textContent,tr('Repor área de gravação'));});

test('the first ordinary drag in Original draws a region and the next drag moves that region',async t=>{
 const {panel:p,aspect,drag}=await fixture(t);aspect('original');
 drag(p.$('.recorder-crop-box'),80,90,320,180);
 for(const [key,v] of Object.entries({x:.1,y:.2,width:.4,height:.4}))assert.ok(Math.abs(p.crop[key]-v)<1e-9,key);
 const before={...p.crop};drag(p.$('.recorder-crop-box'),200,180,80,0);assert.ok(Math.abs(p.crop.x-before.x-.1)<1e-9);assert.equal(p.crop.width,before.width);assert.equal(p.crop.height,before.height);
});

test('resizing a captured window preserves a portrait crop and its relative zoom',async t=>{
 const {panel:p,aspect}=await fixture(t);aspect('9:16');p.crop=editedCrop(p.crop,'height',.5,1920,1080,'9:16');const old={...p.crop},output=p.output;
 p.screenVideo.videoWidth=1280;p.sourceResized(p.screenVideo,p.generation);
 ratio(p.crop,1280,1080,'9:16');assert.equal(p.crop.height,old.height);assert.ok(Math.abs(p.crop.x+p.crop.width/2-old.x-old.width/2)<1e-9);assert.equal(p.output,output);assert.deepEqual([p.canvas.width,p.canvas.height],[1080,1920]);
});

test('a source resize during recording never changes the encoded canvas dimensions',async t=>{
 const {panel:p,aspect}=await fixture(t);aspect('9:16');p.id='recording';p.screenVideo.videoWidth=1000;
 const size=[p.canvas.width,p.canvas.height];p.sourceResized(p.screenVideo,p.generation);ratio(p.crop,1000,1080,'9:16');assert.deepEqual([p.canvas.width,p.canvas.height],size);p.id=null;
});

test('explicit full-source capture remains full when the shared window resizes',async t=>{
 const {panel:p,aspect}=await fixture(t);aspect('9:16');p.$('[data-recorder="full-area"]').click();p.screenVideo.videoWidth=1000;p.sourceResized(p.screenVideo,p.generation);assert.deepEqual(p.crop,{x:0,y:0,width:1,height:1});
});

test('stale source resize events cannot alter the current capture',async t=>{
 const {panel:p,aspect}=await fixture(t);aspect('9:16');const before={...p.crop};p.sourceResized({videoWidth:1000,videoHeight:1000},p.generation);p.sourceResized(p.screenVideo,p.generation-1);assert.deepEqual(p.crop,before);
});
