import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveCapturePanel} from '../public/live-capture.js';

function media(label){
 const track=new EventTarget();Object.assign(track,{readyState:'live',label,stops:0,stop(){this.readyState='ended';this.stops++;}});
 const stream={getVideoTracks:()=>[track],getAudioTracks:()=>[],getTracks:()=>[track]};return {stream,track};
}
function replace(t,name,value){const old=Object.getOwnPropertyDescriptor(globalThis,name);Object.defineProperty(globalThis,name,{value,configurable:true,writable:true});t.after(()=>{if(old)Object.defineProperty(globalThis,name,old);else delete globalThis[name];});}
function fixture(t,picker,{play=async()=>{}}={}){
 const messages=[],videos=[],layout={value:'camera'},panel=new LiveCapturePanel({api:async()=>{},toast:message=>messages.push(message),getState:()=>({})});
 panel.output={id:'unchanged-composed-feed'};panel.session={id:'active-live-session'};panel.camera={};panel.screen=null;panel.audioInputs=[];panel.controls=()=>{};panel.drawFrame=()=>{};
 panel.element={querySelector:()=>({checked:true})};panel.production={values:{layout:'camera'},element:{querySelector:()=>layout}};
 panel.connectAudioInput=()=>{};
 replace(t,'navigator',{mediaDevices:{getDisplayMedia:picker}});replace(t,'document',{createElement:()=>{const video={play,pause(){this.paused=true;},srcObject:null};videos.push(video);return video;}});
 const old=media('Old screen');panel.screen=old.stream;panel.streams=[old.stream];panel.screenVideo={pause(){},srcObject:old.stream};panel.watchDisplay(old.stream,panel.captureEpoch);
 return {panel,old,messages,videos,layout};
}
const nextTurn=()=>new Promise(r=>setImmediate(r));

test('switching a screen during a broadcast keeps the composed feed and live session',async t=>{
 const next=media('New screen'),f=fixture(t,async options=>{assert.equal(options.audio,true);assert.equal(options.video.frameRate,30);return next.stream;}),output=f.panel.output,session=f.panel.session;
 await f.panel.chooseSharedScreen();assert.equal(f.panel.screen,next.stream);assert.equal(f.old.track.stops,1);assert.equal(next.track.stops,0);assert.equal(f.panel.output,output);assert.equal(f.panel.session,session);assert.equal(f.layout.value,'pip');
});

test('cancelling the picker preserves the screen currently on air',async t=>{
 const f=fixture(t,async()=>{throw Object.assign(Error('Cancelled'),{name:'NotAllowedError'});});await f.panel.chooseSharedScreen();
 assert.equal(f.panel.screen,f.old.stream);assert.equal(f.old.track.stops,0);assert.equal(f.panel.session.id,'active-live-session');assert.equal(f.messages.length,1);
});

test('the previous screen remains active until its replacement video is ready',async t=>{
 let ready;const next=media('New screen'),f=fixture(t,async()=>next.stream,{play:()=>new Promise(r=>{ready=r;})});
 const selecting=f.panel.chooseSharedScreen();await nextTurn();assert.equal(f.panel.screen,f.old.stream);assert.equal(f.old.track.stops,0);ready();await selecting;assert.equal(f.panel.screen,next.stream);
});

test('an ended replacement screen is discarded without interrupting the current one',async t=>{
 const next=media('Ended screen');next.track.stop();const f=fixture(t,async()=>next.stream);await f.panel.chooseSharedScreen();
 assert.equal(f.panel.screen,f.old.stream);assert.equal(f.old.track.stops,0);assert.equal(f.panel.session.id,'active-live-session');assert.equal(f.videos[0].srcObject,null);
});

test('stopping screen sharing keeps the broadcast and camera feed active',t=>{
 const f=fixture(t,async()=>{}),output=f.panel.output;f.panel.stopSharing();assert.equal(f.panel.screen,null);assert.equal(f.old.track.stops,1);assert.equal(f.panel.session.id,'active-live-session');assert.equal(f.panel.output,output);
});

test('late picker results are released after preview shutdown',async t=>{
 let choose;const next=media('Late screen'),f=fixture(t,()=>new Promise(r=>{choose=r;}));const selecting=f.panel.chooseSharedScreen();
 f.panel.captureEpoch++;f.panel.output=null;choose(next.stream);await selecting;assert.equal(next.track.stops,1);assert.equal(f.panel.screen,f.old.stream);
});

test('a previous screen ending late does not detach the new shared screen',async t=>{
 const next=media('Replacement'),f=fixture(t,async()=>next.stream);await f.panel.chooseSharedScreen();f.old.track.dispatchEvent(new Event('ended'));
 assert.equal(f.panel.screen,next.stream);next.track.readyState='ended';next.track.dispatchEvent(new Event('ended'));assert.equal(f.panel.screen,null);assert.equal(f.panel.session.id,'active-live-session');
});

test('only one screen picker can be open at a time',async t=>{
 let choose,calls=0;const next=media('Replacement'),f=fixture(t,()=>{calls++;return new Promise(r=>{choose=r;});});const first=f.panel.chooseSharedScreen();await f.panel.chooseSharedScreen();assert.equal(calls,1);choose(next.stream);await first;
});
