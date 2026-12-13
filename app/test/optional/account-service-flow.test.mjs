import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHash,randomBytes} from 'node:crypto';
import test from 'node:test';
import {createAccountService} from '../../../account-service/server.mjs';
import {discover} from '../../../account-service/providers.mjs';

test('LinkedIn lists the member and each administered organization once across response formats and pages',async()=>{
 const organization='urn:li:organization:27';
 const lookups=[];
 const accounts=await discover('LinkedIn','test-token','test-client',async input=>{
  const url=new URL(input);
  if(url.pathname==='/v2/userinfo')return {sub:'member',name:'Member'};
  if(url.pathname==='/rest/organizationAcls'){
   if(url.searchParams.get('start')==='0')return {elements:[{organizationTarget:organization}],paging:{links:[{rel:'next'}]}};
   assert.equal(url.searchParams.get('start'),'1');
   return {elements:[{organization},{organization:'urn:li:organization:81'}]};
  }
  lookups.push(url.pathname);
  return {localizedName:'Organization'};
 });
 assert.deepEqual(accounts.map(a=>a.id),['member',organization,'urn:li:organization:81']);
 assert.deepEqual(lookups,['/rest/organizations/27','/rest/organizations/81']);
});

for(const provider of ['Facebook','Instagram'])test(provider+' authorization returns each selected destination once across result pages',async t=>{
 const page={id:'123',name:'Music',tasks:['CREATE_CONTENT'],access_token:'test-page-token',
  instagram_business_account:{id:'456',username:'music'}};
 const server=createAccountService({origin:'https://accounts.example',env:{META_CLIENT_ID:'test',META_CLIENT_SECRET:'test'},request:async input=>{
  const url=new URL(input);
  if(url.pathname.endsWith('/oauth/access_token'))return Response.json({access_token:'test-user-token'});
  assert.ok(url.pathname.endsWith('/me/accounts'));
  return Response.json({data:[page],...(!url.searchParams.has('after')&&{paging:{next:'next',cursors:{after:'second'}}})});
 }});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base='http://127.0.0.1:'+server.address().port;
 const verifier=randomBytes(32).toString('base64url'),state=randomBytes(32).toString('base64url');
 const query=new URLSearchParams({state,port:'12345',provider,challenge:createHash('sha256').update(verifier).digest('base64url')});
 const start=await fetch(base+'/start?'+query,{redirect:'manual'});
 assert.equal(start.status,303);
 const nonce=new URL(start.headers.get('location')).searchParams.get('state');
 const callback=await fetch(base+'/callback/'+provider+'?'+new URLSearchParams({state:nonce,code:'test-code'}),{
  redirect:'manual',headers:{cookie:start.headers.get('set-cookie').split(';')[0]}});
 assert.equal(callback.status,303);
 const local=new URL(callback.headers.get('location'));
 assert.equal(local.origin,'http://127.0.0.1:12345');
 assert.equal(local.searchParams.get('state'),state);
 const redeem=()=>fetch(base+'/redeem',{method:'POST',body:JSON.stringify({ticket:local.searchParams.get('ticket'),verifier})});
 const response=await redeem();assert.equal(response.status,200);
 const result=await response.json();assert.equal(result.provider,provider);
 assert.deepEqual(result.accounts.map(a=>a.id),[provider==='Facebook'?'123':'456']);
 assert.equal((await redeem()).status,403);
});
