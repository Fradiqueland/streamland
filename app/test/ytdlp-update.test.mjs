import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {DependencyChecks} from '../src/dependency-check.mjs';
import {createApplication} from '../src/server.mjs';
import {dispatch} from './transport.mjs';
import {uiHarness} from './ui-harness.mjs';

function fixture(t) {
  const parent=path.resolve('.tmp');
  fs.mkdirSync(parent,{recursive:true});
  const directory=fs.mkdtempSync(path.join(parent,'component-update-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const bytes=Buffer.from('fixture only');
  const meta={
    tag_name:'2026.12.12',assets:[{
      name:'yt-dlp.exe',size:bytes.length,
      digest:'sha256:'+crypto.createHash('sha256').update(bytes).digest('hex'),
      browser_download_url:'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp.exe'
    }]
  };
  const checked=[];
  const options={directory,platform:'win32',arch:'x64',versions:{'yt-dlp':'2026.12.06'},
    fetcher:async(url,request)=>{
      if(url==='https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest')return Response.json(meta);
      assert.equal(request.redirect,'manual');
      assert.equal(url,meta.assets[0].browser_download_url);
      return new Response(bytes);
    },
    execute:async(file,args)=>{
      assert.deepEqual(fs.readFileSync(file),bytes);
      assert.ok(args.includes('--version'));
      checked.push(file);
      return {stdout:meta.tag_name};
    }
  };
  return {options,meta,checked};
}

test('updater verifies before activating, keeps custom tools and restores a verified component after restart',async t=>{
  const {options,checked}=fixture(t);
  const service=new DependencyChecks(options);
  await service.check(false);
  const install=service.installYtdlp();
  await assert.rejects(service.installYtdlp(),/Aguarde/);
  assert.equal((await install).version,'2026.12.12');
  assert.equal(service.state.components[0].outdated,false);
  assert.equal(service.tools({}).ytdlp,checked[0]);
  assert.equal(service.tools({ytdlp:'custom'}).ytdlp,'custom');
  assert.equal(new DependencyChecks(options).tools({}).ytdlp,checked[0]);
  fs.writeFileSync(checked[0],'changed');
  assert.equal(new DependencyChecks(options).tools({}).ytdlp,undefined);
  service.close();
});

for(const failure of ['hash','source','version','size','redirect'])test('yt-dlp keeps original on invalid '+failure,async t=>{
  const {options,meta,checked}=fixture(t);
  const service=new DependencyChecks(options);
  await service.check(false);
  const asset=meta.assets[0];
  if(failure==='hash')asset.digest='sha256:'+'0'.repeat(64);
  if(failure==='source')asset.browser_download_url='https://invalid.example/other.exe';
  if(failure==='version')service.updater.execute=async()=>({stdout:'2026.01.01'});
  if(failure==='size')asset.size++;
  if(failure==='redirect')service.fetcher=async url=>url.startsWith('https://api.github.com/')?Response.json(meta):Response.redirect('https://invalid.example/file');
  await assert.rejects(service.installYtdlp(),/anterior/);
  assert.equal(checked.length,0);
  assert.equal(service.tools({}).ytdlp,undefined);
  assert.equal(service.state.components[0].outdated,true);
  assert.equal(service.updater.installed(),null);
  assert.equal(service.state.status,'checked');
  service.close();
});

test('the component banner uses the authenticated update action and disappears after activation',async t=>{
  const {options,checked}=fixture(t);
  const app=await createApplication({directory:options.directory,listen:false,clock:false,portableVault:true,dependencyOptions:options});
  try {
    const h=uiHarness({fetch:(url,init={})=>dispatch(app,url,{...init,headers:{Cookie:'go_streams='+app.token,...init.headers}})});
    await h.click('check-components');
    const banner=h.element('#component-notice');
    assert.match(banner.innerHTML,/data-action="update-ytdlp"/);
    assert.doesNotMatch(banner.innerHTML,/https?:/);
    const url='/api/dependencies/yt-dlp/update';
    const denied=await dispatch(app,url,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    assert.equal(denied.status,401);
    assert.equal(checked.length,0);
    // The test asset is inert. Avoid running real diagnostic processes on it.
    h.run("health={tools:{}}");
    const original=h.context.fetch;
    h.context.fetch=(route,init)=>route==='/api/health'?Response.json({tools:{}}):original(route,init);
    await h.click('update-ytdlp');
    assert.equal(checked.length,1);
    assert.equal(app.downloads.settings().ytdlp,checked[0]);
    assert.equal(banner.hidden,true);
  } finally { await app.close(); }
});
