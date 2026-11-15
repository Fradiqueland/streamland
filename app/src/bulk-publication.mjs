import crypto from 'node:crypto';
import {AppError} from './errors.mjs';
import {applyYouTube,applyTwitch,validateDetails} from './broadcast-details.mjs';
import {readThumbnail} from './broadcast-images.mjs';
import {sharedProfile} from '../public/broadcast-fields.js';

const own=(o,k)=>Object.hasOwn(o,k);
const q=values=>new URLSearchParams(values).toString();
const fbStatuses=new Set(['LIVE','LIVE_NOW','UNPUBLISHED','SCHEDULED_LIVE','SCHEDULED_UNPUBLISHED','PREVIEW']);
const activeYT=item=>item?.id&&item.status?.lifeCycleStatus&&!['complete','revoked'].includes(item.status.lifeCycleStatus);
const fbId=value=>typeof value==='string'&&/^\d{1,40}$/.test(value);
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const noMatch=()=>new AppError('Não foi encontrada uma emissão ativa ou agendada para esta chave.',404);

async function pages(read,requestPath,parameters,facebook=false,onPage){
 let page='';const seen=new Set(),items=[];
 do{
  const values={...parameters,...(page?{[facebook?'after':'pageToken']:page}:{})};
  const result=await read(requestPath+'?'+q(values));
  const rows=facebook?result.data:result.items;
  if(!Array.isArray(rows))throw new AppError('Resposta inválida da plataforma.',502);
  if(onPage)onPage(rows);else items.push(...rows);
  page=facebook?(result.paging?.next&&result.paging?.cursors?.after):result.nextPageToken;
  if(page&&(typeof page!=='string'||page.length>4000||seen.has(page)))throw new AppError('Resposta inválida da plataforma.',502);
  if(page)seen.add(page);
 }while(page);
 return items;
}
function youtubeURLChannel(url){
 try{const u=new URL(url);if(['youtube.com','www.youtube.com','m.youtube.com'].includes(u.hostname))return /^\/channel\/([\w-]+)\/?$/.exec(u.pathname)?.[1];}catch{}
 return '';
}
async function youtubeTargets(request,account,channel,profile,vault){
 const expected=youtubeURLChannel(channel.channelUrl);
 if(expected&&expected!==account.id)throw new AppError('Esta conta não corresponde ao canal de destino.',403);
 const explicit=profile.fields.eventId;
 // Only compare the stream key locally. It is never included in request URLs or returned to the UI.
 const key=channel.secret?vault.decrypt(channel.secret):'',streams=new Set();
 if(key)await pages(request,'liveStreams',{part:'id,cdn',mine:true,maxResults:50,fields:'nextPageToken,items(id,cdn/ingestionInfo/streamName)'},false,rows=>{
  for(const s of rows)if(s.cdn?.ingestionInfo?.streamName===key)streams.add(s.id);
 });
 if(key&&!streams.size)throw new AppError('A chave configurada não corresponde a esta conta do YouTube.',403);
 if(explicit){
  const lookup=await request('liveBroadcasts?'+q({part:'snippet,status,contentDetails',id:explicit}));
  const item=lookup.items?.[0];
  if(activeYT(item)&&item.snippet?.channelId===account.id&&(!key||streams.has(item.contentDetails?.boundStreamId)))
   return [{id:item.id,title:item.snippet.title,streamId:item.contentDetails?.boundStreamId}];
 }
 if(!streams.size)throw noMatch();
 const items=await pages(request,'liveBroadcasts',{part:'snippet,status,contentDetails',mine:true,broadcastType:'all',maxResults:50,fields:'nextPageToken,items(id,snippet(title,channelId),status/lifeCycleStatus,contentDetails/boundStreamId)'});
 const matches=items.filter(i=>activeYT(i)&&i.snippet?.channelId===account.id&&streams.has(i.contentDetails?.boundStreamId)).map(i=>({id:i.id,title:i.snippet.title,streamId:i.contentDetails?.boundStreamId}));
 if(!matches.length)throw noMatch();
 return matches;
}
function ingestKey(url){
 if(!url)return '';
 try{const u=new URL(url);return u.pathname.split('/').filter(Boolean).at(-1)+(u.search||'');}catch{return '';}
}
async function facebookTargets(request,account,channel,vault){
 if(!fbId(account.id))throw new AppError('Autorize a Página do Facebook.',403);
 const key=channel.secret?vault.decrypt(channel.secret):'';
 if(!key)throw noMatch();
 const matches=[];
 await pages(request,account.id+'/live_videos',{fields:'id,title,status,secure_stream_url,stream_url,video{id}',limit:50},true,rows=>{
  for(const item of rows){
   if(!fbId(item.id)||!fbStatuses.has(item.status))continue;
   if(![item.secure_stream_url,item.stream_url].some(url=>ingestKey(url)===key))continue;
   matches.push({id:item.id,title:item.title||item.id,videoId:fbId(item.video?.id)?item.video.id:'',status:item.status});
  }
 });
 if(!matches.length)throw noMatch();
 return matches;
}
async function applyFacebook(request,account,channel,vault,event,fields,loadThumbnail){
 const result={applied:[],pending:[],error:''},requested=Object.keys(fields);
 try{
  // Check Page ownership again immediately before updating a reviewed event.
  const verified=(await facebookTargets(request,account,channel,vault)).find(e=>e.id===event.id);
  if(!verified)throw new AppError('Esta emissão não pertence à Página autorizada ou já terminou.',409);
  const details=Object.fromEntries(['title','description'].filter(k=>own(fields,k)).map(k=>[k,fields[k]]));
  if(Object.keys(details).length){
   await request(event.id,{method:'POST',body:details});
   result.applied.push(...Object.keys(details));
  }
  if(fields.thumbnail){
   const {bytes,mime}=await loadThumbnail(fields.thumbnail);
   const form=new FormData(),blob=new Blob([bytes],{type:mime});
   const filename=mime==='image/png'?'thumbnail.png':'thumbnail.jpg';
   if(fbId(verified.videoId)){
    form.set('is_preferred','true');form.set('source',blob,filename);
    await request(verified.videoId+'/thumbnails',{method:'POST',form});
   }else if(verified.status.startsWith('SCHEDULED_')){
    form.set('schedule_custom_profile_image',blob,filename);
    await request(event.id,{method:'POST',form});
   }else throw new AppError('A miniatura ainda não está disponível para esta emissão.');
   result.applied.push('thumbnail');
  }
 }catch(error){result.error=error.message;result.pending=requested.filter(k=>!result.applied.includes(k));}
 return result;
}

export class BulkPublication {
 constructor(details){
  this.details=details;
  this.studio=details.studio;
  this.accounts=details.auth.publication;
  this.plans=new Map();
 }
 get store(){return this.studio.store;}
 identity(channel){
  if(channel.platform==='Twitch'){
   const a=this.details.auth.data.accounts.Twitch;
   return a?{id:a.id,name:a.name,generation:String(this.details.auth.versions.Twitch)}:null;
  }
  return this.accounts.identity(channel);
 }
 destinations(){
  return this.store.data.channels.map(c=>({id:c.id,name:c.name,platform:c.platform,producerUrl:c.producerUrl||'',revision:c.broadcastDetails?.revision||0,account:this.identity(c)}));
 }
 changes(channel,fields){
  const p=sharedProfile(channel.platform),accepted=new Set([...p.direct,...p.manual]);
  return validateDetails(Object.fromEntries(Object.entries(fields).filter(([k])=>accepted.has(k))),channel.platform);
 }
 assertCurrent(row){
  const c=this.details.verify(row.id,row);
  const a=this.identity(c);
  if(hash(JSON.stringify([c.url,c.secret,c.channelUrl]))!==row.destinationHash || (a?.generation||'')!==(row.account?.generation||'') || (a?.id||'')!==(row.account?.id||''))
   throw new AppError('O destino ou a conta mudou. Volte a rever.',409);
  return c;
 }
 view(plan){
  const rows=plan.rows.map(({id,name,platform,account,events,selected,eventId,applied,manual,skipped,invalid,keys,pending,status,error,saved})=>({
   id,name,platform,account:account?.name||'',events:events.map(e=>({id:e.id,title:e.title})),selected,eventId,applied,manual,skipped,keys,pending,status,error,saved:Boolean(saved),invalid:invalid||[]
  }));
  return {id:plan.id,phase:plan.phase,mode:plan.mode,rows,expires:plan.expires,thumbnail:Boolean(plan.fields.thumbnail)};
 }
 get(id){
  const p=this.plans.get(id);
  if(!p||p.expires<Date.now()&&!['reviewing','running'].includes(p.phase))throw new AppError('A seleção expirou. Volte a rever.',410);
  return p;
 }
 prepare(input){
  if(!input||!Array.isArray(input.channelIds)||!input.channelIds.length||input.channelIds.length!==new Set(input.channelIds).size||!['apply','save'].includes(input.mode))throw new AppError('Escolha os canais e a operação.');
  if(!this.store.data.channels.some(c=>c.platform===input.platform))throw new AppError('Escolha a plataforma dos campos.');
  const allowed=new Set([...sharedProfile(input.platform).direct,...sharedProfile(input.platform).manual]);
  if(!input.fields||typeof input.fields!=='object'||Array.isArray(input.fields)||Object.keys(input.fields).some(k=>!allowed.has(k)))throw new AppError('Selecione apenas campos partilháveis.');
  if(typeof input.fields.thumbnail==='string'&&input.fields.thumbnail.startsWith('data:'))throw new AppError('Selecione o ficheiro original da miniatura.');
  const fields=validateDetails(input.fields,input.platform);
  if(!Object.keys(fields).length)throw new AppError('Preencha pelo menos um campo para aplicar.');
  for(const [id,p] of this.plans)if(p.expires<Date.now()&&!['running','reviewing'].includes(p.phase))this.plans.delete(id);
  const plan={id:crypto.randomUUID(),phase:'reviewing',rows:[],fields,mode:input.mode,expires:Date.now()+1800000};
  for(const id of input.channelIds){
   const c=this.details.channel(id),p=sharedProfile(c.platform);
   const row={id,name:c.name,platform:c.platform,revision:c.broadcastDetails?.revision||0,account:this.identity(c),
    destinationHash:hash(JSON.stringify([c.url,c.secret,c.channelUrl])),events:[],selected:true,eventId:'',applied:[],pending:[],manual:[],skipped:[],keys:[],status:'checking',error:''};
   const accepted=new Set([...p.direct,...p.manual]);
   row.invalid=[];
   for(const [key,value] of Object.entries(fields)){
    if(!accepted.has(key)){row.skipped.push(key);continue;}
    try{
     const valid=validateDetails({[key]:value},c.platform);
     if(own(valid,key)){row.keys.push(key);(p.manual.includes(key)?row.manual:row.pending).push(key);}
    }catch{row.invalid.push(key);}
   }
   if(!row.keys.length){row.selected=false;row.status=row.invalid.length?'invalid':'unsupported';}
   plan.rows.push(row);
  }
  this.plans.set(plan.id,plan);
  this.track(plan,()=>this.review(plan));
  return this.view(plan);
 }
 track(plan,run){
  const operation=Promise.resolve().then(run).catch(error=>{
   for(const row of plan.rows)if(['checking','ready','running'].includes(row.status)){row.status='failed';row.error=error.message;}
   plan.phase='done';
  }).finally(()=>{this.studio.pendingPreparations.delete(operation);plan.expires=Date.now()+1800000;});
  this.studio.pendingPreparations.add(operation);
 }
 recheck(id){
  const plan=this.get(id);
  if(!['done','review'].includes(plan.phase))throw new AppError('Aguarde a conclusão da operação.',409);
  for(const row of plan.rows){
   if(!['blocked','unlinked','partial','failed','choose'].includes(row.status))continue;
   try{
    const c=this.details.channel(row.id);
    if(c.platform!==row.platform)throw new AppError('O destino mudou. Atualize a lista.');
    row.previousEvent=row.eventId;
    const account=this.identity(c),fingerprint=hash(JSON.stringify([c.url,c.secret,c.channelUrl]));
    if(account?.id!==row.account?.id||fingerprint!==row.destinationHash){row.previousEvent='';row.applied=[];}
    row.account=account;row.destinationHash=fingerprint;row.revision=c.broadcastDetails?.revision||0;
    row.pending=row.keys.filter(k=>sharedProfile(row.platform).direct.includes(k)&&!row.applied.includes(k));
    row.eventId='';row.events=[];row.error='';row.status='checking';
   }catch(error){row.status='blocked';row.error=error.message;}
  }
  plan.phase='reviewing';this.track(plan,()=>this.review(plan));return this.view(plan);
 }
 async review(plan){
  let index=0;
  const worker=async()=>{
   while(index<plan.rows.length){
    const row=plan.rows[index++];
    if(row.status!=='checking')continue;
    try{
     const c=this.assertCurrent(row),profile=this.details.get(c.id);
     if(this.studio.closing)throw new AppError('A aplicação está a encerrar.',503);
     if(plan.mode==='save'||!row.pending.length){row.status='ready';continue;}
     if(!row.account){row.status='unlinked';row.error='Autorize a conta deste destino.';continue;}
     const bound=c.platform==='Twitch'?null:row.account;
     const {request,account}=await this.details.connection(c.platform,c.id,row,row.account.id,bound,()=>this.assertCurrent(row));
     if(c.platform==='YouTube')row.events=await youtubeTargets(request,account,c,profile,this.studio.vault);
     else if(c.platform==='Facebook')row.events=await facebookTargets(request,account,c,this.studio.vault);
     else if(c.platform==='Twitch'){
      if(!profile.fields.broadcaster||profile.fields.broadcaster!==account.name.toLowerCase())throw new AppError('O canal Twitch deve corresponder à conta autorizada.',403);
      row.events=[{id:account.id,title:account.name}];
     }
     if(row.events.length===1)row.eventId=row.events[0].id;
     else if(row.previousEvent && row.events.some(e=>e.id===row.previousEvent))row.eventId=row.previousEvent;
     if(row.applied.length && row.previousEvent!==row.eventId){row.applied=[];row.pending=row.keys.filter(k=>sharedProfile(row.platform).direct.includes(k));}
     row.status=row.eventId?'ready':'choose';
    }catch(error){row.status='blocked';row.error=error.message;}
   }
  };
  await Promise.all(Array.from({length:Math.min(3,plan.rows.length)},worker));
  plan.phase='review';
 }
 start(id,input){
  const plan=this.get(id);
  if(input.confirmed!==true)throw new AppError('Confirme os destinos selecionados.');
  if(plan.phase==='running')return this.view(plan);
  if(!['review','done'].includes(plan.phase))throw new AppError('Aguarde a revisão dos destinos.',409);
  if(!Array.isArray(input.targets)||!input.targets.length)throw new AppError('Escolha pelo menos um destino.');
  const rowsById=new Map(plan.rows.map(r=>[r.id,r])),seen=new Set(),remoteTargets=new Map(),chosen=[];
  for(const row of plan.rows)if(row.applied.length&&row.eventId)remoteTargets.set(JSON.stringify([row.platform,row.account.id,row.eventId]),row.id);
  for(const target of input.targets){
   const row=rowsById.get(target?.id);
   if(!row||seen.has(row.id))throw new AppError('Destino inválido ou repetido.');
   seen.add(row.id);
   if(['applied','saved','manual','unsupported','invalid'].includes(row.status))continue;
   const event=target.eventId??row.eventId;
   if((event||row.events.length)&&!row.events.some(e=>e.id===event))throw new AppError('Escolha a emissão de cada destino.');
   if(event&&plan.mode==='apply'){
    const key=JSON.stringify([row.platform,row.account?.id,event]);
    if(remoteTargets.has(key)&&remoteTargets.get(key)!==row.id)throw new AppError('Há destinos que apontam para a mesma emissão.');
    remoteTargets.set(key,row.id);
   }
   chosen.push({row,event});
  }
  if(!chosen.length)return this.view(plan);
  for(const row of plan.rows)row.selected=seen.has(row.id);
  for(const {row,event} of chosen)if(event){
   if(row.eventId&&row.eventId!==event){row.applied=[];row.pending=row.keys.filter(k=>sharedProfile(row.platform).direct.includes(k));}
   row.eventId=event;
  }
  plan.phase='running';
  this.track(plan,async()=>{
   // Commit all local drafts in one transaction, keeping identifiers and other
   // fields per destination. Partial provider failures never undo other drafts.
   const writes=[];
   for(const {row} of chosen){
    try{
     const c=this.assertCurrent(row);
     if(this.details.applying.has(c.id))throw new AppError('Aguarde a aplicação das definições.',409);
     const changes=this.changes(c,Object.fromEntries(row.keys.map(key=>[key,plan.fields[key]])));
     const current=c.broadcastDetails?.fields||{};
     const values={...current,...changes};
     if(plan.mode==='apply'&&c.platform==='YouTube'&&row.eventId)values.eventId=row.eventId;
     const changed=!c.broadcastDetails||JSON.stringify(values)!==JSON.stringify(current);
     const draft=changed?{platform:c.platform,revision:row.revision+1,fields:values}:c.broadcastDetails;
     writes.push({row,draft,changed});
    }catch(error){row.status='failed';row.error=error.message;}
   }
   if(writes.some(w=>w.changed))this.store.update(s=>{
    const channels=new Map(s.channels.map(c=>[c.id,c]));
    for(const {row,draft,changed} of writes)if(changed)channels.get(row.id).broadcastDetails=draft;
   });
   // Read the original on demand once per confirmed run. Only its path is persisted.
   let image;
   const loadThumbnail=path=>image??=readThumbnail(path);
   for(const {row,draft} of writes){
    row.revision=draft.revision;row.saved=true;
    if(plan.mode==='save'){row.status='saved';row.error='';continue;}
    if(!row.pending.length){row.status='manual';row.error='';continue;}
    if(!row.eventId||!row.account){row.status='blocked';continue;}
    row.status='running';row.error='';
    try{
     const c=this.assertCurrent(row);
     if(this.details.applying.has(row.id))throw new AppError('Aguarde a aplicação das definições.',409);
     this.details.applying.add(row.id);
     try{
      const bound=c.platform==='Twitch'?null:row.account;
      const {request,account}=await this.details.connection(c.platform,c.id,row,row.account.id,bound,()=>this.assertCurrent(row));
      const values=Object.fromEntries(row.pending.map(k=>[k,plan.fields[k]]));
      const event=row.events.find(e=>e.id===row.eventId);
      let result;
      if(c.platform==='YouTube')result=await applyYouTube(request,account,{...values,eventId:row.eventId},{streamId:event.streamId,loadThumbnail});
      if(c.platform==='Facebook')result=await applyFacebook(request,account,c,this.studio.vault,event,values,loadThumbnail);
      if(c.platform==='Twitch')result=await applyTwitch(request,account,{...values,broadcaster:account.name.toLowerCase()});
      row.applied=[...new Set([...row.applied,...result.applied])];row.pending=result.pending;row.error=result.error;
      row.status=result.error?(row.applied.length?'partial':'failed'):'applied';
     }finally{this.details.applying.delete(row.id);}
    }catch(error){row.status='failed';row.error=error.message;}
   }
   plan.phase='done';
  });
  return this.view(plan);
 }
}
