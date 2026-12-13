import {thumbnailReference,readThumbnail} from './broadcast-images.mjs';
import {AppError} from './errors.mjs';
import {broadcastFields, broadcastProfile, fieldLimit} from '../public/broadcast-fields.js';

const invalid = key => { throw new AppError('Valor inválido. ' + broadcastFields[key].label); };
const object = value => value && typeof value === 'object' && !Array.isArray(value);

function targetId(value){
 if (/^[\w-]{11}$/.test(value)) return value;
 let url;
 try { url = new URL(value); } catch { invalid('eventId'); }
 if (url.protocol !== 'https:' || url.username || url.password || url.port) invalid('eventId');
 const id = url.hostname === 'youtu.be' ? url.pathname.slice(1) :
  ['www.youtube.com','youtube.com','m.youtube.com','studio.youtube.com'].includes(url.hostname) ?
   (url.pathname === '/watch' ? url.searchParams.get('v') : /^\/(?:live|video)\/([\w-]{11})(?:\/edit|\/livestreaming)?\/?$/.exec(url.pathname)?.[1]) : '';
 if (!id || !/^[\w-]{11}$/.test(id)) invalid('eventId');
 return id;
}

function normalizeField(key, value, platform){
 const def = broadcastFields[key];
 if (key === 'thumbnail') return thumbnailReference(value);
 if (def.type === 'tags' || def.type === 'playlists') {
  if (!Array.isArray(value) || value.some(tag => typeof tag !== 'string' || /[\x00-\x1f]/.test(tag))) invalid(key);
  const list = [...new Set(value.map(tag=>tag.trim()).filter(Boolean))];
  if (key === 'playlists') {
   if (list.some(id=>!/^[-\w]{2,100}$/.test(id))) invalid(key);
  } else if (platform === 'Twitch') {
   if (list.length>10 || list.some(tag=>!/^([\p{L}\p{N}]){1,25}$/u.test(tag))) invalid(key);
  } else if (list.map(tag=>tag.includes(' ') ? '"'+tag+'"' : tag).join(',').length > 500 || list.some(tag=>/[<>]/.test(tag))) invalid(key);
  return list;
 }
 if (def.choices) {
  if (!def.choices.some(([v])=>v===value)) invalid(key);
  return value;
 }
 if (def.type === 'number') {
  if (!Number.isInteger(value) || value < (platform === 'Twitch' ? 3 : def.min) || value > (platform === 'Twitch' ? 120 : def.max)) invalid(key);
  return value;
 }
 if (typeof value !== 'string' || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value) || (def.type!=='textarea' && /[\r\n\t]/.test(value))) invalid(key);
 value = value.trim();
 if (value.length > (fieldLimit(key,platform) || 200)) invalid(key);
 if (key==='eventId') return targetId(value);
 if (key==='broadcaster') {
  value=value.replace(/^https:\/\/(?:www\.)?twitch\.tv\//i,'').replace(/\/$/,'').toLowerCase();
  if (!/^[a-z0-9_]{1,25}$/.test(value)) invalid(key);
 }
 if ((key==='category'||key==='gameId') && !/^\d{1,12}$/.test(value)) invalid(key);
 if (def.type==='language' && !/^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(value) && !(key==='twitchLanguage' && value==='other')) invalid(key);
 if (key==='twitchLanguage' && !/^(?:[a-z]{2}|other)$/.test(value)) invalid(key);
 if (def.type==='date' && (!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value)) invalid(key);
 if (platform==='YouTube' && ['title','description'].includes(key) && (/[<>]/.test(value)||Buffer.byteLength(value)> (key==='description'?5000:400))) invalid(key);
 return value;
}
export function validateDetails(input, platform){
 if (!object(input)) throw new AppError('Definições de transmissão inválidas.');
 const profile=broadcastProfile(platform), allowed=new Set([profile.target,...profile.direct,...profile.manual].filter(Boolean));
 const fields={};
 for (const [key,value] of Object.entries(input)) {
  if (!allowed.has(key)) throw new AppError('Campo indisponível nesta plataforma.');
  if (value === '' || value == null) continue;
  const clean=normalizeField(key,value,platform);
  if (clean !== '') fields[key]=clean;
 }
 return fields;
}

export function validateStoredDetails(value, platform){
 if (!object(value) || value.platform!==platform || !Number.isSafeInteger(value.revision) || value.revision<0) throw new AppError('Perfil de transmissão inválido.');
 return {platform,revision:value.revision,fields:validateDetails(value.fields,platform)};
}
const apiBase = {YouTube:'https://www.googleapis.com/youtube/v3/',Twitch:'https://api.twitch.tv/helix/',Facebook:'https://graph.facebook.com/v27.0/'};
const query = values => new URLSearchParams(values).toString();
const own = (obj,key) => Object.hasOwn(obj,key);
const writable = (obj,keys) => Object.fromEntries(keys.filter(k=>own(obj||{},k)).map(k=>[k,obj[k]]));
const parseBoolean = value => value==='true';
function errorFor(response){
 const reason = response.value?.error?.errors?.[0]?.reason;
 if (response.status===401) return new AppError('Volte a autorizar a conta da plataforma.',401);
 if (response.status===403) return new AppError('A plataforma recusou a alteração. Verifique a conta, as permissões e a quota.',403);
 if (response.status===429) return new AppError('Limite temporário da plataforma. Tente novamente mais tarde.',429);
 if (response.status===412) return new AppError('Os detalhes mudaram na plataforma. Volte a carregar e tente novamente.',409);
 return new AppError('A plataforma recusou o pedido.'+(typeof reason==='string'&&/^[A-Za-z0-9_]{1,60}$/.test(reason)?' ('+reason+')':' ('+response.status+')'),502);
}

export class BroadcastDetails {
 constructor(studio, auth) { this.studio=studio; this.auth=auth; this.applying=new Set(); }
 channel(id) {
  const channel=this.studio.store.data.channels.find(c=>c.id===id);
  if (!channel) throw new AppError('Canal não encontrado.',404);
  return channel;
 }
 get(id){
  const c=this.channel(id);
  return c.broadcastDetails || {platform:c.platform,revision:0,fields:{}};
 }
 verify(id,{platform,revision}){
  const c=this.channel(id);
  if (c.platform!==platform || (c.broadcastDetails?.revision||0)!==revision) throw new AppError('As definições mudaram. Volte a abrir o editor.',409);
  return c;
 }
 save(id,input){
  const channel=this.verify(id,input);
  if (this.applying.has(id)) throw new AppError('Aguarde a aplicação das definições.',409);
  const draft={platform:channel.platform,revision:input.revision+1,fields:validateDetails(input.fields,channel.platform)};
  if(draft.fields.thumbnail?.startsWith('data:')&&channel.broadcastDetails?.fields.thumbnail!==draft.fields.thumbnail)
   throw new AppError('Selecione o ficheiro original da miniatura.');
  this.studio.store.update(s=>{s.channels.find(c=>c.id===id).broadcastDetails=draft;});
  return draft;
 }
 async connection(provider,id,input,accountId,binding,guard){
  const version=this.auth.versions[provider];
  const account=binding?await this.auth.publication.token(this.channel(id),binding):await this.auth.token(provider);
  const check=()=>{
   guard?.();
   this.verify(id,input);
   const identityChanged=binding?this.auth.publication.identity(this.channel(id))?.generation!==binding.generation:
    this.auth.versions[provider]!==version || this.auth.data.accounts[provider]?.id!==account.id;
   if (this.studio.closing || this.auth.controller.signal.aborted || identityChanged || (accountId && accountId!==account.id))
    throw new AppError('A conta mudou. Volte a abrir o editor.',409);
  };
  check();
  const request=async(path,{method='GET',body,bytes,mime,etag,form}={})=>{
   check();
   const url=path.startsWith('/upload/') ? 'https://www.googleapis.com'+path : apiBase[provider]+path;
   const headers={Authorization:'Bearer '+account.accessToken};
   if (provider==='Twitch') headers['Client-Id']=this.auth.data.settings.Twitch.clientId;
   if (etag) headers['If-Match']=etag;
   if (body) headers['Content-Type']='application/json';
   if (bytes) headers['Content-Type']=mime;
   const response=await this.auth.http(url,{method,headers,body:form||bytes||(body?JSON.stringify(body):undefined)});
   if (!response.ok) throw errorFor(response);
   check();
   return response.value;
  };
  return {account,request};
 }
 async choices(id,{type,search='',pageToken='',region='PT'}){
  const c=this.channel(id),profile=this.get(id);
  if (!['YouTube','Twitch'].includes(c.platform)) throw new AppError('Use o painel da plataforma para este destino.');
  if (typeof pageToken!=='string'||pageToken.length>512||typeof search!=='string'||search.length>100||!/^[A-Z]{2}$/.test(region)) throw new AppError('Pesquisa inválida.');
  const bound=this.auth.publication.identity(c);
  const {request}=await this.connection(c.platform,id,profile,bound?.id,bound);
  let response, items;
  if (c.platform==='YouTube' && type==='events') {
   response=await request('liveBroadcasts?'+query({part:'snippet,status',mine:true,broadcastType:'all',maxResults:50,pageToken}));
   items=(response.items||[]).filter(i=>!['complete','revoked'].includes(i.status?.lifeCycleStatus)).map(i=>({id:i.id,name:i.snippet.title}));
  } else if(c.platform==='YouTube' && type==='playlists'){
   response=await request('playlists?'+query({part:'snippet',mine:true,maxResults:50,pageToken}));
   items=(response.items||[]).map(i=>({id:i.id,name:i.snippet.title}));
  } else if(c.platform==='YouTube' && type==='categories'){
   response=await request('videoCategories?'+query({part:'snippet',regionCode:region}));
   items=(response.items||[]).filter(i=>i.snippet.assignable).map(i=>({id:i.id,name:i.snippet.title}));
  } else if(c.platform==='Twitch' && type==='games' && search.trim()){
   response=await request('search/categories?'+query({query:search.trim(),first:50,...(pageToken?{after:pageToken}:{})}));
   items=(response.data||[]).map(i=>({id:i.id,name:i.name}));
  } else throw new AppError('Pesquisa indisponível para esta plataforma.');
  return {items,next:response.nextPageToken||response.pagination?.cursor||''};
 }
 async apply(id,input){
  const channel=this.verify(id,input),provider=channel.platform;
  if(input.confirmed!==true || !input.accountId) throw new AppError('Confirme a conta e o destino da transmissão.');
  if(!['YouTube','Twitch'].includes(provider)) throw new AppError('Use o painel da plataforma para este destino.');
  if(this.applying.has(id)) throw new AppError('Aguarde a aplicação das definições.',409);
  this.applying.add(id);
  try{
   const fields=this.get(id).fields;
   if (!broadcastProfile(provider).direct.some(k=>own(fields,k))) throw new AppError('Preencha pelo menos um campo para aplicar.');
   const bound=this.auth.publication.identity(channel);
   const {request,account}=await this.connection(provider,id,input,input.accountId,bound);
   if(provider==='YouTube') return await applyYouTube(request,account,fields);
   return await applyTwitch(request,account,fields);
  } finally {this.applying.delete(id);}
 }
}

export async function applyYouTube(request,account,f,{streamId,loadThumbnail=readThumbnail}={}){
 if (!f.eventId) throw new AppError('Escolha a emissão do YouTube.');
 const mappings = {
  snippet:{title:'title',description:'description',tags:'tags',category:'categoryId',language:'defaultLanguage'},
  status:{visibility:'privacyStatus',license:'license',embed:'embeddable',audience:'selfDeclaredMadeForKids',synthetic:'containsSyntheticMedia'},
  recordingDetails:{recordingDate:'recordingDate'}
 };
 const parts=Object.keys(mappings).filter(part=>Object.keys(mappings[part]).some(k=>own(f,k)));
 const readParts=[...new Set(['snippet',...parts])];
 const current=(await request('videos?'+query({part:readParts.join(','),id:f.eventId}))).items?.[0];
 if (!current || current.snippet?.channelId!==account.id) throw new AppError('Esta emissão não pertence à conta autorizada.',403);
 const live=(await request('liveBroadcasts?'+query({part:streamId?'status,contentDetails':'status',id:f.eventId}))).items?.[0];
 if (!live || ['complete','revoked'].includes(live.status?.lifeCycleStatus)) throw new AppError('Escolha uma emissão ativa ou agendada no YouTube.');
 if(streamId&&live.contentDetails?.boundStreamId!==streamId)throw new AppError('A emissão mudou de chave. Volte a rever.',409);
 const payload={id:f.eventId}, result={applied:[],pending:[],error:''};
 const syncKeys=Object.keys(f).filter(k=>broadcastProfile('YouTube').direct.includes(k));
 try {
  if(parts.length){
   for(const part of parts){
    const map=mappings[part];
    const preserve=part==='snippet'?['title','description','tags','categoryId','defaultLanguage','defaultAudioLanguage']:part==='status'?['privacyStatus','license','embeddable','publicStatsViewable','publishAt','selfDeclaredMadeForKids','containsSyntheticMedia']:['recordingDate'];
    const value=payload[part]=writable(current[part],preserve);
    for(const [key,property] of Object.entries(map)){
     if(!own(f,key)) continue;
     value[property]=['audience','synthetic','embed'].includes(key)?parseBoolean(f[key]):key==='recordingDate'?f[key]+'T00:00:00Z':f[key];
    }
    if(part==='status' && value.privacyStatus!=='private') delete value.publishAt;
   }
   await request('videos?'+query({part:parts.join(',')}),{method:'PUT',body:payload,etag:current.etag});
   result.applied.push(...syncKeys.filter(k=>k!=='thumbnail'&&k!=='playlists'));
  }
  if(f.thumbnail){
   const {bytes,mime}=await loadThumbnail(f.thumbnail);
   await request('/upload/youtube/v3/thumbnails/set?'+query({videoId:f.eventId,uploadType:'media'}),{method:'POST',bytes,mime});
   result.applied.push('thumbnail');
  }
  if(f.playlists){
   for (const playlistId of f.playlists){
    const check=await request('playlistItems?'+query({part:'id',playlistId,videoId:f.eventId,maxResults:1}));
    if (!check.items?.length) await request('playlistItems?part=snippet',{method:'POST',body:{snippet:{playlistId,resourceId:{kind:'youtube#video',videoId:f.eventId}}}});
   }
   result.applied.push('playlists');
  }
 } catch(error){result.error=error.message; result.pending=syncKeys.filter(k=>!result.applied.includes(k));}
 return result;
}

export async function applyTwitch(request,account,f){
 if (!f.broadcaster || f.broadcaster.toLowerCase()!==account.name.toLowerCase()) throw new AppError('O canal Twitch deve corresponder à conta autorizada.',403);
 const result={applied:[],pending:[],error:''};
 const broadcastMap={title:'title',gameId:'game_id',tags:'tags',twitchLanguage:'broadcaster_language'};
 const chatMap={slow:'slow_mode',followers:'follower_mode',subscribers:'subscriber_mode',emotes:'emote_mode'};
 const broadcastKeys=Object.keys(broadcastMap).filter(k=>own(f,k));
 const chatKeys=Object.keys(chatMap).filter(k=>own(f,k));
 if (own(f,'slowSeconds') && f.slow!=='true') throw new AppError('Ative o modo lento para definir o intervalo.');
 if (own(f,'slowSeconds')) chatKeys.push('slowSeconds');
 if(broadcastKeys.length&&!account.scopes?.includes('channel:manage:broadcast') || chatKeys.length&&!account.scopes?.includes('moderator:manage:chat_settings')) throw new AppError('Autorize a gestão do canal Twitch para aplicar estas definições.',403);
 try{
  if (broadcastKeys.length){
   const body=Object.fromEntries(broadcastKeys.map(k=>[broadcastMap[k],f[k]]));
   await request('channels?'+query({broadcaster_id:account.id}),{method:'PATCH',body});
   result.applied.push(...broadcastKeys);
  }
  if (chatKeys.length){
   const body=Object.fromEntries(chatKeys.filter(k=>k!=='slowSeconds').map(k=>[chatMap[k],parseBoolean(f[k])]));
   if(own(f,'slowSeconds')) body.slow_mode_wait_time=f.slowSeconds;
   await request('chat/settings?'+query({broadcaster_id:account.id,moderator_id:account.id}),{method:'PATCH',body});
   result.applied.push(...chatKeys);
  }
 } catch(error){result.error=error.message;result.pending=[...broadcastKeys,...chatKeys].filter(k=>!result.applied.includes(k));}
 return result;
}
