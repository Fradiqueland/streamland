import {tr,localeTag} from './i18n.js';
import {escapeHtml as esc} from './studio-ui.js';
import {broadcastFields as fields,broadcastProfile,fieldLimit} from './broadcast-fields.js';

const imageHint='Imagem PNG ou JPG até 2 MB.';
export const providerPanels={
 YouTube:'https://studio.youtube.com/',Twitch:'https://dashboard.twitch.tv/',
 Facebook:'https://www.facebook.com/live/producer/',Instagram:'https://www.instagram.com/',
 TikTok:'https://www.tiktok.com/live/creator',LinkedIn:'https://www.linkedin.com/',
 Restream:'https://app.restream.io/', 'Amazon Live':'https://www.amazon.com/live'
};
const chatKeys=new Set(['chatEnabled','chatReplay','chatSummary','chatTranslate','leaderboard','participants','reactions','slow','slowSeconds','subscribers','followers','emotes']);
function messageText(message){
 const prefix='Valor inválido. ';
 if(message.startsWith(prefix)) return tr('Valor inválido.')+' '+tr(message.slice(prefix.length));
 const suffix=/^(A plataforma recusou o pedido\.)( \(.*\))$/.exec(message);
 return suffix?tr(suffix[1])+suffix[2]:tr(message);
}
export function renderField(key, values,platform,lookups=true){
 const def=fields[key], label=tr(def.label), value=values[key]??'', name='detail-'+key;
 const attrs=' name="'+name+'" id="'+name+'"';
 let control='';
 if(def.type==='select'){
  control='<select'+attrs+'><option value="">'+tr('Manter definição da plataforma')+'</option>'+
   def.choices.map(([v,l])=>'<option value="'+v+'" '+(v===value?'selected':'')+'>'+esc(tr(l))+'</option>').join('')+'</select>';
 }else if(def.type==='image'){
  const embedded=typeof value==='string'&&value.startsWith('data:');
  return '<div class="publication-image"><label for="'+name+'">'+esc(label)+'</label><img data-detail-preview alt="'+esc(label)+'" hidden>'+
   '<input'+attrs+' type="text" value="'+esc(embedded?'':value)+'" placeholder="'+esc(tr('Caminho do ficheiro original'))+'">'+
   '<small>'+tr(imageHint)+' '+tr('O Streamland utiliza a imagem na pasta de origem.')+'</small><div class="actions">'+
   '<button type="button" class="secondary small" data-pick-thumb>'+tr('Escolher a miniatura original')+'</button>'+
   '<button type="button" class="text-button" data-clear-thumb>'+tr('Retirar miniatura do rascunho')+'</button></div></div>';
 }else if(def.type==='textarea'){
  control='<textarea'+attrs+' rows="4" maxlength="'+fieldLimit(key,platform)+'">'+esc(value)+'</textarea>';
 }else{
  const type=def.type==='number'?'number':def.type==='date'?'date':'text';
  const bounds=type==='number'?' min="'+(platform==='Twitch'?3:def.min)+'" max="'+(platform==='Twitch'?120:def.max)+'" step="1"':'';
  const max=fieldLimit(key,platform);
  const placeholder=key==='eventId'?'https://www.youtube.com/watch?v=…':key==='language'?'pt-PT':key==='audioLanguage'||key==='twitchLanguage'?'pt':key==='playlists'?'PL…, PL…':'';
  control='<input'+attrs+' type="'+type+'" value="'+esc(Array.isArray(value)?value.join(', '):value)+'"'+bounds+(max?' maxlength="'+max+'"':'')+(placeholder?' placeholder="'+esc(placeholder)+'"':'')+'>';
 }
 const type={eventId:'events',category:'categories',playlists:'playlists',gameId:'games'}[key];
 let picker='';
 if(type && lookups){
  picker='<div class="publication-picker"><button type="button" class="secondary small" data-lookup="'+type+'" data-for="'+key+'">'+tr(type==='games'?'Pesquisar categoria':'Escolher da conta')+'</button><div data-results="'+key+'"></div></div>';
 }
 return '<div><label for="'+name+'">'+esc(label)+'</label>'+control+picker+'</div>';
}

export function bindThumbnail(form,api,initial,{changed,busy,message}){
 const input=form.elements.namedItem('detail-thumbnail');
 if(!input)return;
 const preview=form.querySelector('[data-detail-preview]');
 let generation=0;
 function show(src){
  preview.hidden=!src;
  if(src)preview.src=src;else preview.removeAttribute('src');
 }
 async function load(pick=false){
  const token=++generation,value=input.value.trim();
  if(!pick&&!value){show('');busy(false);return;}
  busy(pick);
  try{
   const data=await api('/api/publication-thumbnail/'+(pick?'pick':'preview'),pick?{}:{path:value});
   if(token!==generation||!form.isConnected)return;
   if(pick){if(!data.path)return;input.value=data.path;changed(data.path);}
   show(data.preview);message('');
  }catch(error){if(token===generation&&form.isConnected)message(messageText(error.message));}
  finally{if(token===generation)busy(false);}
 }
 input.oninput=()=>{generation++;busy(false);changed(input.value.trim());show('');};
 input.onchange=()=>void load();
 form.querySelector('[data-pick-thumb]').onclick=()=>void load(true);
 form.querySelector('[data-clear-thumb]').onclick=()=>{generation++;busy(false);input.value='';changed('');show('');message('');};
 if(initial?.startsWith('data:'))show(initial);else if(initial)void load();
}

export function collected(form,profile,savedThumb){
 const values={};
 for(const k of [profile.target,...profile.direct,...profile.manual].filter(Boolean)){
  if(k==='thumbnail'){if(savedThumb)values.thumbnail=savedThumb;continue;}
  const field=form.elements.namedItem('detail-'+k);
  if(field?.disabled) continue;
  const text=String(field?.value??'').trim();
  if(!text) continue;
  switch(fields[k].type){
   case 'tags': case 'playlists': values[k]=[...new Set(text.split(',').map(v=>v.trim()).filter(Boolean))];break;
   case 'number': values[k]=Number(text);break;
   default: values[k]=text;
  }
 }
 return values;
}

export async function openBroadcastEditor({channel,api,toast,accounts,setup,bulk}){
 if(!channel) throw Error(tr('Canal não encontrado.'));
 const endpoint='/api/channels/'+encodeURIComponent(channel.id)+'/details', platform=channel.platform;
 const profile=broadcastProfile(platform), draft=await api(endpoint);
 if(draft.platform!==platform) throw Error(tr('As definições mudaram. Volte a abrir o editor.'));
 const modal=document.createElement('dialog');
 modal.className='publication-dialog';
 const account=draft.publicationAccount?{...draft.publicationAccount,authorized:true,broadcastAuthorized:true}:accounts?.[platform];
 const panel=channel.producerUrl||providerPanels[platform];
 const direct=profile.direct.filter(k=>!chatKeys.has(k)), liveChat=profile.direct.filter(k=>chatKeys.has(k));
 const manual=profile.manual.filter(k=>!chatKeys.has(k)), manualChat=profile.manual.filter(k=>chatKeys.has(k));
 const controls=keys=>keys.map(k=>renderField(k,draft.fields,platform)).join('');
 const group=(title,keys)=>keys.length?'<details class="publication-section"><summary>'+esc(tr(title))+'</summary><div class="publication-fields">'+controls(keys)+'</div></details>':'';
 const fieldName=k=>tr(fields[k].label);
 modal.innerHTML='<div class="dialog-head"><h2>'+tr('Detalhes da transmissão')+' · '+esc(channel.name)+'</h2><button type="button" class="close" data-pub-close aria-label="'+tr('Fechar')+'">×</button></div>'+
  '<form class="publication-form"><fieldset><legend>'+esc(platform)+'</legend>'+
  (profile.target?'<div class="publication-fields">'+controls([profile.target])+'</div>':'')+
  (profile.direct.length?'<p class="form-hint">'+tr('Os campos preenchidos podem ser aplicados à emissão selecionada.')+'</p>':'')+
  (profile.direct.length?'<p>'+tr('Conta')+' · <span data-account>'+esc(account?.name||tr('Sem conta ligada'))+'</span> <button type="button" class="text-button" data-accounts>'+tr('Configurar conta')+'</button></p>':'')+
  '<div class="publication-fields">'+controls(direct.slice(0,4))+'</div>'+
  group('Definições adicionais',direct.slice(4))+group('Chat em direto',liveChat)+
  (profile.manual.length?'<section class="publication-manual"><h3>'+tr('Configurar no painel da plataforma')+'</h3><p class="form-hint">'+tr('Guarda estas escolhas e utiliza-as ao configurar a emissão no painel.')+'</p>'+
  (profile.direct.length?group('Detalhes e personalização',manual):'<div class="publication-fields">'+controls(manual)+'</div>')+
  group('Chat em direto',manualChat)+'</section>':'')+
  '<div class="actions">'+(panel?'<a class="button secondary small" data-producer href="'+esc(panel)+'" target="_blank" rel="noopener noreferrer">'+tr('Painel do produtor')+'</a>':'')+
  '<button type="button" class="secondary small" data-copy>'+tr('Copiar detalhes')+'</button></div>'+
  '<div class="publication-actions">'+(bulk?'<button type="button" class="secondary" data-to-bulk>'+tr('Aplicar a vários canais')+'</button>':'')+'<button type="submit" class="secondary" data-save>'+tr('Guardar no Streamland')+'</button>'+
  (profile.direct.length?'<button type="button" class="primary" data-apply>'+tr('Guardar e aplicar na plataforma')+'</button>':'')+
  '</div></fieldset><p class="publication-status" role="status" aria-live="polite"></p></form>';
 document.body.append(modal);
 const form=modal.querySelector('form'), fieldset=form.querySelector('fieldset'), status=form.querySelector('[role=status]');
 let revision=draft.revision, thumb=draft.fields.thumbnail||'', dirty=false, pending=false, readingImage=false;
 modal.setAttribute('aria-label',tr('Detalhes da transmissão')+' · '+channel.name);
 const close=()=>{
  if(pending||readingImage){status.textContent=tr('Aguarde a conclusão da operação.');return;}
  if(!dirty||window.confirm(tr('Fechar sem guardar as alterações?'))) modal.close();
 };
 modal.addEventListener('cancel',event=>{event.preventDefault();close();});
 modal.addEventListener('close',()=>modal.remove(),{once:true});
 modal.querySelector('[data-pub-close]').onclick=close;
 form.addEventListener('input',()=>{dirty=true;});
 form.addEventListener('change',()=>{dirty=true;});
 bindThumbnail(form,api,thumb,{changed:value=>{thumb=value;dirty=true;},busy:value=>{readingImage=value;},message:text=>{status.textContent=text;}});
 const updateProducer=()=>{
  const value=form.elements.namedItem('detail-eventId')?.value.trim();
  const link=modal.querySelector('[data-producer]');
  if(link&&platform==='YouTube'&&panel)link.href=/^[\w-]{11}$/.test(value)?'https://studio.youtube.com/video/'+value+'/livestreaming':panel;
 };
 form.elements.namedItem('detail-eventId')?.addEventListener('input',updateProducer);updateProducer();
 async function save(apply){
  if(pending||readingImage||!form.reportValidity()){if(readingImage)status.textContent=tr('A carregar a miniatura…');return;}
  const values=collected(form,profile,thumb);
  if(apply){
   if(!account?.authorized || (platform==='Twitch'&&!account.broadcastAuthorized)) {status.textContent=tr('Configure a conta e autorize a gestão da transmissão.');return;}
   const target=values[profile.target];if(!target){form.elements.namedItem('detail-'+profile.target).focus();status.textContent=tr('Escolha o destino antes de aplicar.');return;}
   if(!window.confirm([tr('Aplicar os detalhes desta transmissão?'),platform+' · '+account.name,channel.name+' · '+target].join('\n')))return;
  }
  pending=true;fieldset.disabled=true;status.textContent=tr('A guardar…');
  try{
   const saved=await api(endpoint,{platform,revision,fields:values},'PUT');
   revision=saved.revision;dirty=false;
   if(!apply){status.textContent=tr('Rascunho guardado no Streamland.');return;}
   status.textContent=tr('A aplicar na plataforma…');
   const result=await api(endpoint+'/apply',{platform,revision,accountId:account.id,confirmed:true});
   const lines=[];
   if(result.applied.length)lines.push(tr('Aplicado na plataforma')+' · '+result.applied.map(fieldName).join(', '));
   if(result.error)lines.push(messageText(result.error));
   if(result.pending.length)lines.push(tr('Por aplicar')+' · '+result.pending.map(fieldName).join(', '));
   if(profile.manual.some(k=>values[k]!==undefined))lines.push(tr('Conclua as opções manuais no painel da plataforma.'));
   status.textContent=lines.join('\n');
  }catch(error){status.textContent=messageText(error.message);}
  finally{pending=false;fieldset.disabled=false;}
 }
 modal.querySelector('[data-to-bulk]')?.addEventListener('click',()=>{
  if(readingImage||pending||!form.reportValidity())return;
  const initial=collected(form,profile,thumb);
  void bulk(channel,initial).catch(error=>{status.textContent=messageText(error.message);});
 });
 form.onsubmit=e=>{e.preventDefault();void save(false);};
 modal.querySelector('[data-apply]')?.addEventListener('click',()=>void save(true));
 modal.querySelector('[data-accounts]')?.addEventListener('click',async()=>{
  if(dirty){await save(false);if(dirty)return;}
  if(account?.authorized && platform==='Twitch'&&!account.broadcastAuthorized){
   pending=true;fieldset.disabled=true;
   try{
    const state=await api('/api/chat/authorize',{provider:platform,broadcast:true});
    const pendingAuth=state.Twitch?.pending;
    status.textContent=tr('Conclui a autorização e volta a abrir os detalhes.')+' '+(pendingAuth?.code||'')+' ';
    if(pendingAuth?.url){const link=document.createElement('a');link.href=pendingAuth.url;link.target='_blank';link.rel='noopener noreferrer';link.textContent=tr('Autorizar conta');status.append(link);}
   }catch(error){status.textContent=messageText(error.message);}finally{pending=false;fieldset.disabled=false;}
  } else {modal.close();setup();}
 });
 modal.querySelector('[data-copy]').onclick=async()=>{
  const values=collected(form,profile,thumb);
  const lines=Object.entries(values).filter(([k])=>k!=='thumbnail').map(([k,v])=>{
   const choice=fields[k].choices?.find(([key])=>key===v);
   return fieldName(k)+' · '+(choice?tr(choice[1]):Array.isArray(v)?v.join(', '):v);
  });
  try{await navigator.clipboard.writeText(lines.join('\n'));status.textContent=tr('Detalhes copiados.');}
  catch{status.textContent=lines.join('\n');}
 };
 async function lookup(button,pageToken='',append=false){
  const type=button.dataset.lookup,key=button.dataset.for,input=form.elements.namedItem('detail-'+key),box=modal.querySelector('[data-results="'+key+'"]');
  const search=type==='games'?(append?button.dataset.search:input.value.trim()):'';
  if(type==='games'&&!search){status.textContent=tr('Escreva o nome da categoria para pesquisar.');return;}
  button.disabled=true;
  try{
   const region=new Intl.Locale(localeTag()).maximize().region||'US';
   const options=await api(endpoint+'/choices?'+new URLSearchParams({type,search,pageToken,region}));
   if(!modal.isConnected)return;
   if(!append)box.replaceChildren();
   box.querySelector('[data-more]')?.remove();
   const select=box.querySelector('select')||document.createElement('select');
   select.setAttribute('aria-label',fieldName(key));
   if(!select.parentNode){select.add(new Option(tr('Selecionar'),' '));box.append(select);}
   for(const item of options.items)select.add(new Option(item.name,item.id));
   select.onchange=()=>{
    const v=select.value.trim();if(!v)return;
    input.value=key==='playlists'?[...new Set([...input.value.split(',').map(s=>s.trim()).filter(Boolean),v])].join(', '):v;
    dirty=true;updateProducer();
   };
   if(options.next){
    const more=document.createElement('button');more.type='button';more.className='text-button';more.dataset.more='';more.textContent=tr('Mais resultados');
    more.onclick=()=>{more.disabled=true;void lookup(button,options.next,true).finally(()=>{more.disabled=false;});};box.append(more);
   }
   button.dataset.search=search;status.textContent=options.items.length?'':tr('Sem resultados nesta página.');
  }catch(error){status.textContent=messageText(error.message);}
  finally{button.disabled=false;}
 }
 for(const b of modal.querySelectorAll('[data-lookup]'))b.onclick=()=>void lookup(b);
 const syncChat = () => {
  const childSafe = platform==='YouTube' && form.elements.namedItem('detail-audience')?.value==='true';
  for (const key of ['chatEnabled','chatReplay','chatSummary','chatTranslate','leaderboard','participants','reactions','slow','slowSeconds']) {
   const field=form.elements.namedItem('detail-'+key);
   if (field) field.disabled=childSafe || key==='slowSeconds' && form.elements.namedItem('detail-slow')?.value!=='true';
  }
 };
 form.addEventListener('change',syncChat);
 syncChat();
 modal.showModal();
}
