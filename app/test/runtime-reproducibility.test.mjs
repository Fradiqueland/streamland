import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {runtimeFixture} from './runtime-fixture.mjs';
import {prepareRuntime} from '../scripts/vendor-runtime.mjs';
import {downloadVendorFile} from '../scripts/vendor-ytdlp.mjs';

function fixture(t){const parent=path.resolve('.tmp');fs.mkdirSync(parent,{recursive:true});const root=fs.mkdtempSync(path.join(parent,'runtime-pins-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;}
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');

test('fresh-build runtime pins match the shipped Windows, Intel and Apple Silicon manifest versions',()=>{
 const config=JSON.parse(fs.readFileSync(new URL('../vendor/runtime/downloads.json',import.meta.url)));
 for(const target of ['win32-x64','darwin-x64','darwin-arm64']){
  const manifest=JSON.parse(fs.readFileSync(new URL('../vendor/runtime/'+target+'/manifest.json',import.meta.url)));
  assert.equal(manifest.node,config.node);assert.equal(manifest.ffmpeg,config.ffmpegRelease);
  for(const entry of config.expected[target])assert.deepEqual(manifest.files.find(f=>f.name===entry.name),entry);
  for(const bundle of config.bundles.filter(b=>b.target===target))assert.match(bundle.sha256,/^[a-f0-9]{64}$/);
 }
});

test('runtime preparation reuses complete matching caches without network access',async t=>{
 const root=fixture(t);runtimeFixture(root);const base=path.join(root,'vendor/runtime'),config={node:'24.22.3',ffmpegRelease:'9.0.2',files:[]};
 fs.writeFileSync(path.join(base,'downloads.json'),JSON.stringify(config));
 for(const target of ['darwin-x64','darwin-arm64']){const p=path.join(base,target,'manifest.json'),m=JSON.parse(fs.readFileSync(p));Object.assign(m,{node:config.node,ffmpeg:config.ffmpegRelease});fs.writeFileSync(p,JSON.stringify(m));}
 t.mock.method(globalThis,'fetch',async()=>{throw Error('Unexpected network request');});await prepareRuntime(root,'darwin');
});

test('runtime preparation rejects a stale cached version rather than silently shipping it',async t=>{
 const root=fixture(t);runtimeFixture(root);const base=path.join(root,'vendor/runtime');fs.writeFileSync(path.join(base,'downloads.json'),JSON.stringify({node:'24.22.3',ffmpegRelease:'9.0.2',files:[]}));
 let requests=0;t.mock.method(globalThis,'fetch',async()=>{requests++;return new Response('',{status:503});});
 await assert.rejects(prepareRuntime(root,'darwin'),/official Node checksums/);assert.equal(requests,1);
});

test('zero-progress dependency writes fail promptly, remove partial output and retain an existing file',async t=>{
 const root=fixture(t),file=path.join(root,'dependency.bin');fs.writeFileSync(file,'previous verified dependency');const bytes=Buffer.from('new controlled dependency');
 let attempts=0;t.mock.method(fs,'writeSync',()=>{if(++attempts>1)throw Error('Zero-byte write was retried');return 0;});
 await assert.rejects(downloadVendorFile({url:'https://github.com/example/project/releases/download/test/file',bytes:bytes.length,sha256:sha(bytes)},file,{fetcher:async()=>new Response(bytes)}),/made no progress/);
 assert.equal(attempts,1);assert.equal(fs.readFileSync(file,'utf8'),'previous verified dependency');assert.deepEqual(fs.readdirSync(root),['dependency.bin']);
});

for(const bad of [false,true])test('runtime ZIP extraction '+(bad?'rejects a checksum mismatch before replacing existing tools':'extracts only the pinned member'),t=>{
 const root=fixture(t),archive=path.join(root,'runtime.zip'),out=path.join(root,'out');fs.mkdirSync(out);fs.writeFileSync(path.join(out,'ffmpeg'),'previous tool');
 const python=process.platform==='win32'?'python':'python3',bytes=Buffer.from('controlled ffmpeg binary');
 const create=spawnSync(python,['-c',"import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],'w'); z.writestr('nested/ffmpeg',b'controlled ffmpeg binary'); z.writestr('../escape',b'ignored'); z.close()",archive]);assert.equal(create.status,0);
 const result=spawnSync(python,['scripts/extract-runtime.py',archive,out,JSON.stringify({'nested/ffmpeg':'ffmpeg'}),JSON.stringify([{name:'ffmpeg',bytes:bytes.length,sha256:bad?'0'.repeat(64):sha(bytes)}])]);
 assert.equal(result.status===0,!bad);assert.equal(fs.readFileSync(path.join(out,'ffmpeg'),'utf8'),bad?'previous tool':bytes.toString());assert.equal(fs.existsSync(path.join(root,'escape')),false);assert.deepEqual(fs.readdirSync(out),['ffmpeg']);
});
