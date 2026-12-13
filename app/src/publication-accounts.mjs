import crypto from 'node:crypto';
import {AppError} from './errors.mjs';

import {googleErrors, googleFailure, verifyYoutubeScope, youtubeScope} from './youtube-oauth.mjs';
const googleToken='https://oauth2.googleapis.com/token';
const graphBase='https://graph.facebook.com/v27.0/';
const reconnect=()=>new AppError('Autorize a conta deste destino.',401);

// Publication accounts are encrypted with the existing vault. Associations are
// local to this installation and never travel inside project exports or backups.
export class PublicationAccounts {
 constructor(auth){
  this.auth=auth;
  this.pending=new Map();
  this.authorizationErrors=new Map();
  this.refreshes=new Map();
  this.facebookPreparations=new Map();
 }
 store(){return this.auth.data.publication || {accounts:{},bindings:{}};}
 account(provider,id){return (this.store().accounts[provider]||[]).find(account=>account.id===id);}
 checkChannel(id,platform){
  const c=this.auth.studio.store.data.channels.find(c=>c.id===id);
  if(!c||c.platform!==platform)throw new AppError('O destino mudou. Atualize a lista.',409);
  return c;
 }
 identity(channel){
  const binding=this.store().bindings[channel.id];
  if(binding?.platform!==channel.platform)return null;
  const account=this.account(binding.platform,binding.accountId);
  return account?{id:account.id,name:account.name,generation:account.generation}:null;
 }
 available(provider){
  const accounts=(this.store().accounts[provider]||[]).map(({id,name})=>({id,name}));
  const active=provider==='YouTube'&&this.auth.data.accounts.YouTube;
  if(active&&!accounts.some(a=>a.id===active.id))accounts.push({id:active.id,name:active.name});
  return accounts;
 }
 change(fn){
  const data=structuredClone(this.store());
  fn(data);
  const next={...this.auth.data,publication:data};
  this.auth.save(next);
  this.auth.data=next;
 }
 put(channel,account){
  this.checkChannel(channel.id,channel.platform);
  this.change(data=>{
   const list=data.accounts[channel.platform]||=[];
   const index=list.findIndex(a=>a.id===account.id);
   if(index===-1)list.push(account);else list[index]=account;
   data.bindings[channel.id]={platform:channel.platform,accountId:account.id};
  });
 }
 bind(channel,accountId){
  if(accountId===''){
   this.change(data=>{delete data.bindings[channel.id];});
  }else{
   const stored=this.account(channel.platform,accountId);
   if(stored)this.put(channel,stored);
   else{
    const active=this.auth.data.accounts.YouTube;
    if(channel.platform!=='YouTube'||!this.auth.data.settings.YouTube?.clientId||!active||active.id!==accountId)throw reconnect();
    this.put(channel,{...active,generation:crypto.randomUUID(),clientId:this.auth.data.settings.YouTube.clientId});
   }
  }
  // Invalidate an older in-flight selection even when the operator unlinks.
  this.cancel(channel.id);
  return this.identity(channel);
 }
 cancel(channelId){
  this.authorizationErrors.delete(channelId);
  for(const [state,p] of this.pending)if(p.channelId===channelId||p.expires<=Date.now())this.pending.delete(state);
 }
 forget(provider,id){
  this.change(data=>{
   data.accounts[provider]=(data.accounts[provider]||[]).filter(a=>a.id!==id);
   for(const [cid,b] of Object.entries(data.bindings))if(b.platform===provider&&b.accountId===id){delete data.bindings[cid];this.cancel(cid);}
  });
 }
 begin(channel){
  this.checkChannel(channel.id,'YouTube');
  const setup=this.auth.data.settings.YouTube;
  if(!setup?.clientId)throw new AppError('Configure a aplicação OAuth do YouTube em Contas.',400);
  this.cancel(channel.id);
  const state=crypto.randomBytes(32).toString('hex'),verifier=crypto.randomBytes(48).toString('base64url');
  const params=new URLSearchParams({client_id:setup.clientId,redirect_uri:this.auth.base+'/oauth/youtube',response_type:'code',scope:youtubeScope,state,
   access_type:'offline',prompt:'select_account consent',code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
  this.pending.set(state,{channelId:channel.id,clientId:setup.clientId,verifier,expires:Date.now()+600000,working:false});
  return {url:'https://accounts.google.com/o/oauth2/v2/auth?'+params};
 }
 isPending(channelId){
  const time=Date.now();
  for(const [state,p] of this.pending){
   if(p.expires<=time){
    if (p.clientId) this.authorizationErrors.set(p.channelId,googleErrors.expired);
    this.pending.delete(state);
   }
   else if(p.channelId===channelId)return true;
  }
  return false;
 }
 async callback(params){
  const state=params.get('state'),p=this.pending.get(state);
  if(!p)return false;
  const check=()=>{
   if(this.auth.controller.signal.aborted||this.pending.get(state)!==p||p.expires<=Date.now()||this.auth.data.settings.YouTube?.clientId!==p.clientId)throw reconnect();
   return this.checkChannel(p.channelId,'YouTube');
  };
  if(p.working)throw reconnect();
  p.working=true;
  try{
   check();
   const code=params.get('code');
   if(params.has('error'))throw googleFailure({error:params.get('error')});
   if(!code||code.length>4000)throw new AppError('Invalid authorization response.');
   const setup=this.auth.data.settings.YouTube;
   const result=await this.auth.form(googleToken,{client_id:p.clientId,...(setup.clientSecret?{client_secret:setup.clientSecret}:{}),
    code,code_verifier:p.verifier,redirect_uri:this.auth.base+'/oauth/youtube',grant_type:'authorization_code'});
   check();if(!result.ok)throw googleFailure(result.value);
   verifyYoutubeScope(result.value);
   const credentials=this.auth.readPublicationTokens(result.value);
   const who=await this.auth.http('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',{headers:{Authorization:'Bearer '+credentials.accessToken}});
   const channel=check(),items=who.value.items;
   if(!who.ok)throw googleFailure(who.value);
   if(!Array.isArray(items)||!items.length)throw new AppError(googleErrors.channel,403);
   if(items.length!==1||!/^[-\w]{1,150}$/.test(items[0]?.id||''))throw new AppError('Escolha um único canal no seletor de contas do YouTube.',403);
   const {id,snippet}=items[0],old=this.account('YouTube',id);
   const refreshToken=credentials.refreshToken||(old?.clientId===p.clientId?old.refreshToken:'');
   if(!refreshToken)throw new AppError(googleErrors.offline,401);
   this.put(channel,{...credentials,id,name:String(snippet?.title||id).slice(0,160),refreshToken,clientId:p.clientId,generation:crypto.randomUUID()});
   return true;
  }catch(error){
   if(this.pending.get(state)===p)this.authorizationErrors.set(p.channelId,error instanceof AppError?error.message:googleErrors.unknown);
   throw error;
  }finally{this.pending.delete(state);}
 }
 async connectPage(channel,token){
  this.checkChannel(channel.id,'Facebook');
  if(typeof token!=='string'||!token.trim()||token.length>10000||/\s/.test(token))throw new AppError('Introduza um token de acesso da Página do Facebook.');
  // category is a Page field. A personal User token cannot establish this identity.
  this.cancel(channel.id);
  const requestId=crypto.randomUUID(),p={channelId:channel.id,expires:Date.now()+60000};
  this.pending.set(requestId,p);
  try{
   const r=await this.auth.http(graphBase+'me?fields=id,name,category',{headers:{Authorization:'Bearer '+token}});
   if(this.pending.get(requestId)!==p||this.auth.controller.signal.aborted)throw reconnect();
   if(!r.ok||!/^\d{1,32}$/.test(r.value.id)||!r.value.category)throw new AppError('Verifique o token e as permissões da Página do Facebook.',403);
   this.put(channel,{id:r.value.id,name:String(r.value.name||r.value.id).slice(0,160),accessToken:token,generation:crypto.randomUUID()});
   return this.identity(channel);
  }finally{this.pending.delete(requestId);}
 }
 async token(channel,expected){
  const linked=this.identity(channel);
  if(!linked||linked.id!==expected?.id||linked.generation!==expected.generation)throw reconnect();
  const account=this.account(channel.platform,linked.id);
  if(channel.platform!=='YouTube'||account.expires>Date.now()+60000)return account;
  const setup=this.auth.data.settings.YouTube;
  if(!account.refreshToken||account.clientId!==setup?.clientId)throw reconnect();
  const key=account.generation;
  if(this.refreshes.has(key))return this.refreshes.get(key);
  const task=(async()=>{
   const result=await this.auth.form(googleToken,{client_id:setup.clientId,...(setup.clientSecret?{client_secret:setup.clientSecret}:{}),refresh_token:account.refreshToken,grant_type:'refresh_token'});
   if(this.account('YouTube',account.id)?.generation!==key||this.auth.data.settings.YouTube?.clientId!==setup.clientId)throw reconnect();
   if(!result.ok)throw googleFailure(result.value,'offline');
   verifyYoutubeScope(result.value);
   const credentials=this.auth.readPublicationTokens(result.value);
   const renewed={...account,...credentials,refreshToken:credentials.refreshToken||account.refreshToken};
   this.change(data=>{const list=data.accounts.YouTube;list[list.findIndex(a=>a.id===account.id)]=renewed;});
   return renewed;
  })();
  this.refreshes.set(key,task);try{return await task;}finally{this.refreshes.delete(key);}
 }
 usesAutomaticFacebook(channel) {
  if (channel.platform !== 'Facebook' || !this.identity(channel)) return false;
  if (channel.facebookAuto !== undefined) return channel.facebookAuto;
  if (!channel.secret) return true;
  // Migrate only legacy credentials marked as API-issued by Facebook.
  try {
    const key=this.auth.studio.vault.decrypt(channel.secret);
    return new URLSearchParams(key.split('?')[1] || '').get('s_vt') === 'api-s';
  } catch { return false; }
 }
 async prepareFacebookStream(channelId, request, signal = this.auth.controller.signal) {
  const channel = this.checkChannel(channelId, 'Facebook');

  const identity = this.identity(channel);
  const token = identity && this.account('Facebook', identity.id)?.accessToken;
  if (!token || !/^\d+$/.test(identity.id)) throw reconnect();
  const current = this.facebookPreparations.get(channelId);
  if (current) throw new AppError('A preparação anterior desta Página ainda está em curso. Tente novamente dentro de instantes.',409);
  const task = this.fetchFacebookDestination(channelId, identity, token, request,
    AbortSignal.any([this.auth.controller.signal, signal, AbortSignal.timeout(12000)]));
  this.facebookPreparations.set(channelId, task);
  try { return await task; } finally { this.facebookPreparations.delete(channelId); }
 }
 async fetchFacebookDestination(channelId, identity, token, request, signal) {
  const headers = {Authorization:'Bearer '+token};
  const unavailable = () => new AppError('O Facebook não forneceu a chave. Verifique o acesso a diretos no Painel do produtor ou introduza a chave em Editar canal.', 502);
  async function graph(path, options) {
   let response, data;
   try {
    response = await request(graphBase+path, {headers, signal, redirect:'error', ...options});
    data = await response.json();
   } catch { throw unavailable(); }
   if (response.ok && !data?.error) return data;
   if ([10,190,200].includes(data?.error?.code) || [401,403].includes(response.status)) {
    throw new AppError('Verifique o token e as permissões da Página do Facebook.', 403);
   }
   throw unavailable();
  }
  const fields = 'secure_stream_url,stream_url';
  let data = await graph(identity.id+'/live_videos', {method:'POST',
   body:new URLSearchParams({status:'LIVE_NOW', fields})});
  const secureURL = value => [value?.secure_stream_url,value?.stream_url].find(url => typeof url === 'string' && url.startsWith('rtmps://'));
  if (!secureURL(data) && /^\d+$/.test(data?.id)) data = await graph(data.id+'?fields='+fields, {method:'GET'});
  let ingest;
  try { ingest = new URL(secureURL(data)); } catch { throw unavailable(); }
  const lastSlash = ingest.pathname.lastIndexOf('/');
  const key = ingest.pathname.slice(lastSlash+1);
  if (!key || key.length+ingest.search.length>1000 || ingest.username || ingest.password || ingest.hash) throw unavailable();
  signal.throwIfAborted();
  const channel = this.checkChannel(channelId,'Facebook');
  const linked = this.identity(channel);
  if (!linked || linked.id!==identity.id || linked.generation!==identity.generation) throw reconnect();
  return {...channel, url:'rtmps://'+ingest.host+ingest.pathname.slice(0,lastSlash), secret:this.auth.studio.vault.encrypt(key+ingest.search)};
 }
 async close(){this.pending.clear();await Promise.allSettled([...this.refreshes.values(),...this.facebookPreparations.values()]);}
}
