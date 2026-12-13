import {offerLogin} from './channel-login.js';
import {authorizationText} from './channel-guide.js';
import {googleSetupFields,saveGoogleDesktopFile} from './youtube-oauth.js';
import {tr,language} from './i18n.js';
import {escapeHtml as esc} from './studio-ui.js';
import {sharedProfile,broadcastFields} from './broadcast-fields.js';
import {renderField,collected,bindThumbnail,providerPanels} from './broadcast-editor.js';

const base='/api/broadcast-batches';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const label=k=>tr(broadcastFields[k].label);
function reportIncludedValidity(form){
 const temporarilyDisabled=[];
 for(const include of form.querySelectorAll('[data-include]')){
  if(include.checked)continue;
  const field=form.elements.namedItem('detail-'+include.dataset.include);
  if(field&&!field.disabled){field.disabled=true;temporarilyDisabled.push(field);}
 }
 try{return form.reportValidity();}
 finally{for(const field of temporarilyDisabled)field.disabled=false;}
}
const statuses={
 checking:'A verificar…',ready:'Pronto',choose:'Escolha a emissão',unlinked:'Autorizar conta',blocked:'Por aplicar',
 invalid:'Campos inválidos',unsupported:'Sem campos compatíveis',saved:'Guardado no Streamland',
 manual:'Guardado para o painel da plataforma',running:'A aplicar na plataforma…',
 applied:'Aplicado na plataforma',partial:'Parcialmente aplicado',failed:'Falhou'
};
function button(text,action,cls='secondary'){
 return '<button type="button" class="'+cls+'" data-bulk="'+action+'">'+esc(tr(text))+'</button>';
}
function subDialog(title){
 const modal=document.createElement('dialog');
 modal.className='publication-dialog bulk-publication';
 modal.setAttribute('aria-label',title);
 modal.innerHTML='<div class="dialog-head"><h2>'+esc(title)+'</h2><button type="button" class="close" aria-label="'+tr('Fechar')+'">×</button></div><div data-body></div>';
 modal.addEventListener('close',()=>modal.remove(),{once:true});
 document.body.append(modal);
 return modal;
}
async function accountDialog(channel,api){
 const endpoint='/api/channels/'+encodeURIComponent(channel.id)+'/publication-account';
 let data=await api(endpoint);
 const modal=subDialog(tr('Conta de publicação')+' · '+channel.name);
 const body=modal.querySelector('[data-body]');
 let busy=false,timer,waiting=false,attempt=0;
 const close=()=>{if(!busy)modal.close();};
 modal.querySelector('.close').onclick=close;
 modal.oncancel=event=>{event.preventDefault();close();};
 const done=new Promise(resolve=>modal.addEventListener('close',()=>{clearTimeout(timer);resolve();},{once:true}));
 const statusMessage=value=>{const element=body.querySelector('[role=status]');if(element)element.textContent=value;};
 function render(){
  const list=data.accounts.map(a=>'<option value="'+esc(a.id)+'" '+(data.linked?.id===a.id?'selected':'')+'>'+esc(a.name)+' · '+esc(a.id)+'</option>').join('');
  body.innerHTML='<fieldset><legend>'+esc(channel.platform)+'</legend>'+
   (list?'<label>'+tr('Contas autorizadas')+'<select name="existing"><option value="">'+tr('Selecionar')+'</option>'+list+'</select></label>'+button('Associar ao destino','bind'):'')+
   (channel.platform==='YouTube'?
    '<details data-google-setup '+(data.configured?'':'open')+'><summary>'+tr('Configuração da aplicação OAuth')+'</summary>'+
    googleSetupFields(data)+'</details>'+button(data.accounts.length?'Autorizar outra conta YouTube':'Autorizar no Google','google','primary'):
    '<div data-page-login></div><label>'+tr('Token de acesso da Página Facebook')+'<input name="pageToken" type="password" autocomplete="new-password"></label>'+button('Ligar Página','facebook','primary'))+
   (data.linked?'<div class="actions">'+button('Desassociar deste destino','unlink','text-button')+button('Remover autorização guardada','forget','text-button')+'</div>':'')+
   '</fieldset><div role="status" class="publication-status" aria-live="polite"></div>';
 }
 async function poll(before,generation){
  if(!modal.isConnected||!waiting||generation!==attempt)return;
  try{
   const fresh=await api(endpoint);
   if(!modal.isConnected||generation!==attempt)return;
   if(fresh.linked?.generation && (fresh.linked.generation!==before?.generation||fresh.linked.id!==before?.id)){data=fresh;modal.close();return;}
   if(!fresh.pending){
    waiting=false;statusMessage(tr(fresh.authorizationError || 'A autorização do YouTube foi cancelada.'));return;
   }
  }catch(error){if(modal.isConnected && generation===attempt)statusMessage(tr(error.message));}
  if(modal.isConnected&&waiting&&generation===attempt)timer=setTimeout(()=>void poll(before,generation),1800);
 }
 function updateGoogleSettings(settings){
  data={...data,clientId:settings.clientId,hasClientSecret:settings.hasClientSecret,configured:settings.configured};
  render();
  body.querySelector('fieldset').disabled=busy;
 }
 async function startGoogle(){
  const generation=++attempt;
  waiting=false;clearTimeout(timer);
  const flow=await api(endpoint+'/authorize',{});
  const link=document.createElement('a');
  link.href=flow.url;link.rel='noopener noreferrer';link.target='_blank';link.className='button primary';link.textContent=tr('Continuar no Google');
  body.querySelector('[role=status]').replaceChildren(link);
  waiting=true;void poll(data.linked,generation);
 }
 body.addEventListener('change',async event=>{
  const input=event.target;
  if(!input.matches('[data-google-credentials]') || !input.files?.length || busy)return;
  busy=true;body.querySelector('fieldset').disabled=true;
  waiting=false;attempt++;clearTimeout(timer);
  try{
   const settings=await saveGoogleDesktopFile(input,api);
   if(settings){updateGoogleSettings(settings);await startGoogle();}
  }catch(error){statusMessage(tr(error.message));}
  finally{busy=false;if(modal.isConnected)body.querySelector('fieldset').disabled=false;}
 });
 body.addEventListener('click',async event=>{
  const action=event.target.closest('button[data-bulk]')?.dataset.bulk;
  if(!action||busy)return;
  const field=name=>body.querySelector('[name="'+name+'"]')?.value.trim();
  busy=true;body.querySelector('fieldset').disabled=true;
  try{
   if(action==='bind'){if(!field('existing'))throw Error(tr('Escolha uma conta.'));await api(endpoint,{accountId:field('existing')},'PUT');modal.close();}
   if(action==='unlink'){await api(endpoint,{accountId:''},'PUT');modal.close();}
   if(action==='forget'&&window.confirm(tr('Remover esta autorização de todos os destinos associados?'))){
    await api(endpoint+'/forget',{accountId:data.linked.id,confirmed:true});modal.close();
   }
   if(action==='facebook'){await api(endpoint+'/facebook',{pageToken:field('pageToken')});modal.close();}
   if(action==='google'){
    const id=field('clientId'),secret=field('clientSecret');
    if(!data.configured||id!==data.clientId||secret){
     if(!id){
      body.querySelector('[data-google-setup]').open=true;
      throw Error(tr('Importe o JSON do Google ou introduza o Client ID da aplicação para computador.'));
     }
     const accounts=await api('/api/chat/settings',{provider:'YouTube',clientId:id,clientSecret:secret},'PUT');
     updateGoogleSettings(accounts.YouTube);
    }
    await startGoogle();
   }
  }catch(error){statusMessage(tr(error.message));}
  finally{busy=false;if(modal.isConnected)body.querySelector('fieldset').disabled=false;}
 });
 render();modal.showModal();
 const pageLogin=body.querySelector('[data-page-login]');
 if(channel.platform==='Facebook' && pageLogin){
  offerLogin(pageLogin,'Facebook',api,(account,state)=>{
   pageLogin.querySelector('button[data-bind-page]')?.remove();
   if(!account){statusMessage('');return;}
   if(account.hasPageToken===false){statusMessage(authorizationText(language(),'Facebook','missingToken'));return;}
   statusMessage('');
   const confirm=document.createElement('button');
   confirm.type='button';confirm.dataset.bindPage='';confirm.textContent=tr('Associar ao destino');
   confirm.onclick=async()=>{
    if(busy)return;
    busy=true;body.querySelector('fieldset').disabled=true;
    try{await api(endpoint+'/facebook',{loginState:state,accountId:account.id});modal.close();}
    catch(error){statusMessage(tr(error.message));}
    finally{busy=false;body.querySelector('fieldset').disabled=false;}
   };
   pageLogin.append(confirm);
  });
 }
 return done;
}

export async function openBulkEditor({api,channel,initial={},selectedIds}){
 let destinations=(await api(base)).channels;
 if(!destinations.length)throw Error(tr('Adicione primeiro um canal.'));
 const modal=subDialog(tr('Aplicar a vários canais')),body=modal.querySelector('[data-body]');
 const providers=[...new Set(destinations.map(c=>c.platform))];
 let platform=channel?.platform||destinations.find(c=>selectedIds?.includes(c.id))?.platform||(providers.includes('YouTube')?'YouTube':providers[0]);
 let filter=platform,template={...initial},reading=false;
 const legacy=template.thumbnail?.startsWith('data:');
 if(legacy)delete template.thumbnail;
 let thumb=template.thumbnail||'';
 let selectByPlatform=selectedIds===undefined;
 const selected=new Set(selectedIds||destinations.filter(c=>c.platform===platform).map(c=>c.id));
 const excluded=new Set(),reviewSelection=new Map(),reviewEvents=new Map();
 let reviewedFields={};
 let plan=null,working=false,dirty=Boolean(Object.keys(initial).length),form,step='edit',session=0;
 const statusesForRetry=new Set(['partial','failed','blocked','unlinked','choose']);
 const status=message=>{const el=body.querySelector('[data-status]');if(el)el.textContent=message;};
 const close=()=>{
  if(working||reading){status(tr('Aguarde a conclusão da operação.'));return;}
  if(step!=='done'&&dirty&&!window.confirm(tr('Fechar sem guardar as alterações?')))return;
  modal.close();
 };
 modal.querySelector('.close').onclick=close;
 modal.oncancel=e=>{e.preventDefault();close();};
 modal.addEventListener('close',()=>{session++;});
 function rememberFields(){
  const profile=sharedProfile(platform),values=collected(form,profile,thumb);
  for(const key of [...profile.direct,...profile.manual]){
   if(Object.hasOwn(values,key))template[key]=values[key];else delete template[key];
   if(form.querySelector('[data-include="'+key+'"]')?.checked)excluded.delete(key);else excluded.add(key);
  }
  return Object.fromEntries(Object.entries(values).filter(([key])=>!excluded.has(key)));
 }
 function field(k){
  return '<div class="bulk-field">'+renderField(k,template,platform,false)+
   '<label class="check bulk-include"><input type="checkbox" data-include="'+k+'" '+(excluded.has(k)?'':'checked')+'> '+tr('Incluir este campo')+'</label></div>';
 }
 const providerOptions=items=>items.map(p=>'<option value="'+esc(p)+'">'+esc(tr(p))+'</option>').join('');
 function edit(){
  plan=null;step='edit';
  const profile=sharedProfile(platform),all=[...profile.direct,...profile.manual],first=all.filter(k=>['title','description','tags','thumbnail'].includes(k));
  body.innerHTML='<form><fieldset data-work><legend>'+tr('Detalhes comuns')+'</legend>'+
   '<label>'+tr('Plataforma dos campos')+'<select name="provider">'+providerOptions(providers)+'</select></label>'+
   '<p class="form-hint">'+tr('Só os campos preenchidos e incluídos são copiados para os destinos selecionados.')+'</p>'+
   '<div class="publication-fields">'+first.map(field).join('')+'</div>'+
   '<details class="publication-section"><summary>'+tr('Definições adicionais')+'</summary><div class="publication-fields">'+all.filter(k=>!first.includes(k)).map(field).join('')+'</div></details>'+
   '<h3>'+tr('Destinos')+'</h3><div class="bulk-actions"><label>'+tr('Mostrar destinos')+'<select name="filter"><option value="">'+tr('Todas as plataformas')+'</option>'+providerOptions(providers)+'</select></label>'+
   button('Selecionar todos os visíveis','all')+button('Desmarcar os visíveis','none')+'</div>'+
   '<div data-rows class="bulk-rows"></div><p data-count aria-live="polite"></p><div class="publication-actions">'+
   button('Guardar nos destinos','review-save')+button('Rever e aplicar','review-apply','primary')+'</div></fieldset>'+
   '<p role="status" data-status class="publication-status"></p></form>';
  form=body.querySelector('form');form.onsubmit=e=>e.preventDefault();
  form.elements.provider.value=platform;form.elements.filter.value=filter;
  listDestinations();
  bindThumbnail(form,api,thumb,{changed:value=>{thumb=value;dirty=true;},busy:value=>{reading=value;},message:status});
  if(legacy&&!thumb)status(tr('Selecione o ficheiro original da miniatura.'));
  const sync=()=>{
   const slow=form.elements.namedItem('detail-slowSeconds');
   const slowEnabled=form.elements.namedItem('detail-slow')?.value==='true'&&form.querySelector('[data-include=slow]')?.checked;
   if(slow)slow.disabled=!slowEnabled;
   if(platform==='YouTube'){
    const kids=form.elements.namedItem('detail-audience')?.value==='true'&&form.querySelector('[data-include=audience]')?.checked;
    for(const k of ['chatEnabled','chatReplay','chatSummary','chatTranslate','leaderboard','participants','reactions','slow','slowSeconds']){
     const f=form.elements.namedItem('detail-'+k);
     if(f)f.disabled=kids||k==='slowSeconds'&&!slowEnabled;
    }
   }
  };
  sync();
  form.addEventListener('change',e=>{
   if(e.target.name==='provider'){
    if(reading){form.elements.provider.value=platform;return;}
    rememberFields();
    platform=e.target.value;filter=platform;
    if(selectByPlatform){
     selected.clear();for(const c of destinations)if(c.platform===platform)selected.add(c.id);
    }
    edit();return;
   }
   if(e.target.name==='filter'){filter=e.target.value;listDestinations();return;}
   const id=e.target.dataset.destination;
   if(id){selectByPlatform=false;if(e.target.checked)selected.add(id);else selected.delete(id);count();}
   dirty=true;sync();
  });
  form.addEventListener('input',()=>{dirty=true;});
 }
 function count(){const el=body.querySelector('[data-count]');if(el)el.textContent=tr('Destinos selecionados')+' · '+selected.size;}
 const matches=()=>destinations.filter(c=>!filter||c.platform===filter);
 function listDestinations(){
  const rows=body.querySelector('[data-rows]');
  rows.innerHTML=matches().map(c=>'<div class="bulk-row"><label class="check"><input type="checkbox" data-destination="'+esc(c.id)+'" '+(selected.has(c.id)?'checked':'')+'> <b>'+esc(c.name)+'</b></label>'+
   '<span>'+esc(tr(c.platform))+(c.account?' · '+esc(c.account.name):'')+'</span>'+
   (['YouTube','Facebook'].includes(c.platform)?'<button type="button" class="text-button" data-account-id="'+esc(c.id)+'">'+tr(c.account?'Alterar conta':'Ligar conta')+'</button>':'')+'</div>').join('');
  count();
 }
 function review(){
  step=plan.phase==='done'?'done':'review';
  const terminal=step==='done';
  body.innerHTML='<section><h3>'+tr(terminal?'Resultado por destino':'Rever destinos')+'</h3>'+
   '<p>'+esc(Object.keys(reviewedFields).map(label).join(' · '))+'</p>'+
   (plan.mode==='apply'&&!terminal?'<p class="form-hint">'+tr('Os destinos sem autorização guardam os detalhes para aplicar mais tarde.')+'</p>':'')+'<div class="bulk-rows">'+plan.rows.map(r=>{
    const done=['applied','manual','saved'].includes(r.status), unavailable=['invalid','unsupported'].includes(r.status);
    const chosenEvent=reviewEvents.get(r.id)??r.eventId;
    const selectedRow=reviewSelection.get(r.id)??r.selected;
    const selectEvent=r.events.length>1?'<select aria-label="'+tr('Escolha a emissão')+'" data-event="'+esc(r.id)+'"><option value="">'+tr('Escolha a emissão')+'</option>'+
     r.events.map(e=>'<option value="'+esc(e.id)+'" '+(e.id===chosenEvent?'selected':'')+'>'+esc(e.title)+' · '+esc(e.id)+'</option>').join('')+'</select>':'';
    const panel=destinations.find(c=>c.id===r.id)?.producerUrl||providerPanels[r.platform];
    const warnings=[r.saved&&tr('Guardado no Streamland'),r.error&&tr(r.error),r.manual.length&&tr('No painel da plataforma')+' · '+r.manual.map(label).join(', '),
     r.invalid?.length&&tr('Campos inválidos')+' · '+r.invalid.map(label).join(', '),
     r.skipped.length&&tr('Campos incompatíveis ignorados')+' · '+r.skipped.map(label).join(', '),
     r.applied.length&&tr('Aplicado na plataforma')+' · '+r.applied.map(label).join(', '),
     r.pending.length&&terminal&&r.status!=='saved'&&tr('Por aplicar')+' · '+r.pending.map(label).join(', ')].filter(Boolean);
    return '<div class="bulk-result"><label class="check"><input type="checkbox" data-target="'+esc(r.id)+'" '+(selectedRow&&!done&&!unavailable?'checked ':'')+(done||unavailable?'disabled':'')+'> <b>'+esc(r.name)+'</b></label>'+
     '<span>'+esc(r.platform+(r.account?' · '+r.account:''))+' · '+esc(tr(statuses[r.status]))+'</span>'+
     (r.eventId?'<small>'+esc((r.events.find(e=>e.id===r.eventId)?.title||'')+' · '+r.eventId)+'</small>':'')+selectEvent+
     (warnings.length?'<small>'+esc(warnings.join('\n'))+'</small>':'')+
     (panel&&(r.manual.length||r.status==='blocked')?'<a href="'+esc(panel)+'" target="_blank" rel="noopener noreferrer">'+tr('Painel do produtor')+'</a>':'')+
     (['unlinked','blocked','failed'].includes(r.status)&&['YouTube','Facebook'].includes(r.platform)?'<button type="button" class="text-button" data-account-id="'+esc(r.id)+'">'+tr('Configurar conta')+'</button>':'')+'</div>';
   }).join('')+'</div><div class="publication-actions">'+button('Voltar aos detalhes','back')+
   (plan.rows.some(r=>statusesForRetry.has(r.status))?button('Verificar pendentes','recheck'):'')+
   (plan.rows.some(r=>!['applied','saved','manual','invalid','unsupported'].includes(r.status))?
    button(terminal?'Aplicar aos pendentes':plan.mode==='apply'?'Confirmar e aplicar aos selecionados':'Confirmar e guardar','confirm','primary'):'')+
   '</div><p role="status" data-status class="publication-status"></p></section>';
 }
 async function follow(result){
  const token=session;
  plan=result;
  while(modal.isConnected&&token===session&&['reviewing','running'].includes(plan.phase)){
   const rows=plan.rows;const total=rows.length,completed=rows.filter(r=>plan.phase==='reviewing'?r.status!=='checking':['applied','saved','manual','partial','failed','blocked','unlinked','invalid','unsupported'].includes(r.status)).length;
   status(tr(plan.phase==='reviewing'?'A verificar destinos…':'A aplicar na plataforma…')+' '+completed+' / '+total);
   await sleep(450);
   plan=await api(base+'/'+plan.id);
  }
  if(modal.isConnected&&token===session)review();
 }
 body.addEventListener('change',event=>{
  const key=event.target.dataset;
  if(key.target)reviewSelection.set(key.target,event.target.checked);
  if(key.event)reviewEvents.set(key.event,event.target.value);
 });
 body.addEventListener('click',async e=>{
  const buttonEl=e.target.closest('button');if(!buttonEl||working)return;
  const action=buttonEl.dataset.bulk,accountId=buttonEl.dataset.accountId;
  if(!action&&!accountId)return;
  if(reading){status(tr('A carregar a miniatura…'));return;}
  if(action==='all'||action==='none'){selectByPlatform=false;for(const c of matches())if(action==='all')selected.add(c.id);else selected.delete(c.id);listDestinations();return;}
  if(action==='back'){edit();return;}
  working=true;const workingRegion=body.querySelector('[data-work]');
  try{
   if(accountId){
    await accountDialog(destinations.find(c=>c.id===accountId),api);
    destinations=(await api(base)).channels;
    if(step==='edit')listDestinations();else await follow(await api(base+'/'+plan.id+'/recheck',{}));
    return;
   }
   if(action==='review-save'||action==='review-apply'){
    if(!selected.size)throw Error(tr('Escolha pelo menos um destino.'));
    if(!reportIncludedValidity(form))return;
    reviewedFields=rememberFields();if(!Object.keys(reviewedFields).length)throw Error(tr('Preencha pelo menos um campo para aplicar.'));
    if(workingRegion)workingRegion.disabled=true;
    const mode=action==='review-apply'?'apply':'save';
    reviewSelection.clear();reviewEvents.clear();
    await follow(await api(base,{mode,platform,channelIds:[...selected],fields:reviewedFields}));
   }
   if(action==='confirm'){
    const targets=[...body.querySelectorAll('[data-target]:checked:not(:disabled)')].map(el=>{
     const id=el.dataset.target,row=plan.rows.find(r=>r.id===id);
     const eventId=[...body.querySelectorAll('[data-event]')].find(e=>e.dataset.event===id)?.value??row.eventId;
     if(row.events.length&&!eventId)throw Error(tr('Escolha a emissão de cada destino.'));
     return {id,eventId};
    });
    if(!targets.length)throw Error(tr('Escolha pelo menos um destino.'));
    await follow(await api(base+'/'+plan.id+'/apply',{targets,confirmed:true}));dirty=false;
   }
   if(action==='recheck')await follow(await api(base+'/'+plan.id+'/recheck',{}));
  }catch(error){
   status(tr(error.message));
   if(plan&&['reviewing','running'].includes(plan.phase)){
    const retry=document.createElement('button');retry.type='button';retry.className='secondary';retry.textContent=tr('Atualizar resultado');
    retry.onclick=async()=>{if(working)return;working=true;try{await follow(await api(base+'/'+plan.id));}catch(e){status(tr(e.message));}finally{working=false;}};
    body.append(retry);
   }
  }finally{working=false;if(workingRegion?.isConnected)workingRegion.disabled=false;}
 });
 edit();modal.showModal();
}
