import {tr} from './i18n.js';
import {applyMigrationInterface,collectMigrationInterface} from './migration-preferences.js';

const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const validId=id=>typeof id==='string'&&/^[\w-]{1,128}$/.test(id);
let prepared=null;
let nextExport=0, latestCompletedExport=0;
function downloadLink(){
  if(!prepared||prepared.expires<=Date.now())return '';
  return `<a class="button primary" href="/api/migration/files/${encodeURIComponent(prepared.id)}" download>${tr('Descarregar ficheiro .streamland')}</a>`;
}
export function migrationSettings(){
  return `<section class="panel tool-card"><h2>${tr('Mudar de computador')}</h2>
    <p>${tr('Transfira o projeto, as contas e as definições num ficheiro .streamland cifrado. Os vídeos da biblioteca ficam no computador de origem. Utilize uma versão compatível do Streamland nos dois computadores.')}</p>
    <div class="actions"><button class="primary" data-action="migration-export">${tr('Exportar estúdio')}</button>
    <button class="secondary" data-action="migration-restore">${tr('Restaurar estúdio')}</button>${downloadLink()}</div></section>`;
}
function passwordField(repeat=false){
  return `<label>${tr('Palavra-passe da cópia')}<input type="password" name="password" minlength="10" maxlength="1024" autocomplete="${repeat?'new-password':'current-password'}" required></label>`+
    (repeat?`<label>${tr('Repetir palavra-passe')}<input type="password" name="repeat" minlength="10" maxlength="1024" autocomplete="new-password" required></label>`:'');
}
function password(values){
  const pass=values.get('password');
  if(typeof pass!=='string'||pass.length<10||pass.length>1024)throw Error(tr('Use uma palavra-passe com pelo menos 10 caracteres.'));
  return pass;
}
function expiry(value){
  const time=typeof value==='number'?value:Date.parse(value);
  return Number.isFinite(time)?time:0;
}
export async function inspectMigration(file,pass,request=fetch){
  if(!file||typeof file.size!=='number'||!file.size)throw Error(tr('Selecione um ficheiro .streamland.'));
  const encoded=btoa(String.fromCharCode(...new TextEncoder().encode(pass)));
  const response=await request('/api/migration/inspect',{
    // WebKit otherwise sends an opaque Origin for this binary POST under the page's no-referrer policy.
    method:'POST',credentials:'same-origin',mode:'same-origin',referrerPolicy:'same-origin',redirect:'error',cache:'no-store',
    headers:{'Content-Type':'application/octet-stream','X-Go-Streams':'1','X-Streamland-Password':encoded},body:file
  });
  const result=await response.json().catch(()=>null);
  if(!response.ok||!validId(result?.id)||!Array.isArray(result?.media))throw Error(tr(result?.error||'Cópia de segurança inválida.'));
  return result;
}
const discard=(api,id)=>api('/api/migration/files/'+encodeURIComponent(id),{},'DELETE').catch(()=>{});

function restoreFields(items){
  const choice=tr('Escolha uma opção'),locate=tr('Localizar neste computador'),skip=tr('Ignorar ficheiro');
  const rows=items.map((item,index)=>{
    const filename=item.filename||'',title=item.title||filename||item.id;
    const kind=tr(item.kind==='recording'?'Gravação local':item.kind==='download'?'Vídeo descarregado':'Vídeo da biblioteca');
    return `<fieldset data-no-help data-migration-row><legend>${escape(title)}</legend><p class="form-hint">${kind}${filename&&filename!==title?' · '+escape(filename):''}</p>
      <label>${choice}<select name="choice-${index}" required><option value="">${choice}</option><option value="locate">${locate}</option><option value="skip">${skip}</option></select></label>
      <div data-migration-path hidden><label>${tr('Caminho completo neste computador')}<input name="path-${index}" type="text" maxlength="4096" disabled></label>
      <button type="button" class="secondary small" data-migration-pick>${locate}</button><p role="alert" class="migration-pick-error" hidden></p></div></fieldset>`;
  }).join('');
  return `<p>${tr('O restauro substitui o projeto, as contas e as definições neste computador. Os agendamentos ficarão pausados.')}</p>`+
    (rows?`<p>${tr('Associe cada item a um ficheiro que já exista neste computador ou escolha ignorá-lo. Os itens ignorados são retirados das playlists, das preparações e das seleções de introdução e encerramento. Os agendamentos sem conteúdo são retirados.')}</p>
    <button type="button" class="secondary" data-migration-skip>${tr('Ignorar todos os ficheiros')}</button>${rows}
    <p data-migration-counts role="status"></p>`:'')+
    `<label class="check"><input type="checkbox" name="confirmed" required> ${tr('Confirmo que quero substituir os dados deste estúdio.')}</label>`;
}
export function restoreDecisions(items,values){
  if(!values.has('confirmed'))throw Error(tr('Confirme o restauro e a substituição dos dados.'));
  const decisions=Object.create(null);
  items.forEach(({id},index)=>{
    const choice=values.get('choice-'+index),path=values.get('path-'+index);
    if(choice==='skip')decisions[id]=null;
    else if(choice==='locate'&&typeof path==='string'&&path.trim())decisions[id]=path.trim();
    else throw Error(tr('Escolha como tratar cada ficheiro antes de restaurar.'));
  });
  return decisions;
}
function wireChoices(form,items,api){
  const rows=[...form.querySelectorAll('[data-migration-row]')];
  const counts=form.querySelector('[data-migration-counts]');
  function refreshCounts(){
    if(!counts)return;
    let linked=0,skipped=0;
    for(const row of rows){
      const choice=row.querySelector('select').value;
      if(choice==='skip')skipped++;
      if(choice==='locate'&&row.querySelector('input').value.trim())linked++;
    }
    counts.textContent=`${tr('Ficheiros associados')}: ${linked} · ${tr('Ficheiros ignorados')}: ${skipped} · ${tr('Por decidir')}: ${rows.length-linked-skipped}`;
  }
  function update(row){
    const locating=row.querySelector('select').value==='locate';
    row.querySelector('[data-migration-path]').hidden=!locating;
    const input=row.querySelector('input');input.disabled=!locating;input.required=locating;
    row.querySelector('[role=alert]').hidden=true;
  }
  const skipRow=rows.map((row,index)=>{
    const select=row.querySelector('select'),input=row.querySelector('input'),button=row.querySelector('[data-migration-pick]');
    let revision=0;
    const changed=()=>{revision++;update(row);};
    select.onchange=()=>{changed();refreshCounts();};
    input.oninput=()=>{revision++;row.querySelector('[role=alert]').hidden=true;refreshCounts();};
    button.onclick=async()=>{
      const started=revision,alert=row.querySelector('[role=alert]');alert.hidden=true;button.disabled=true;
      const current=()=>row.isConnected&&select.value==='locate'&&revision===started;
      try{
        const {path}=await api('/api/migration/pick',{kind:items[index].kind});
        if(path&&current()){input.value=path;refreshCounts();}
      }catch(error){if(current()){alert.textContent=tr(error.message);alert.hidden=false;}}
      finally{button.disabled=false;}
    };
    return ()=>{select.value='skip';changed();};
  });
  const skip=form.querySelector('[data-migration-skip]');
  if(skip)skip.onclick=()=>{for(const skip of skipRow)skip();refreshCounts();};
  refreshCounts();
}
function completeRestore(result,onRestored){
  latestCompletedExport=++nextExport;
  prepared=null;
  let status='ok';
  try{applyMigrationInterface(result.interface,localStorage);}catch{status='preferences';}
  onRestored();
  try{sessionStorage.setItem('streamland-migration-status',status);}catch{}
  location.reload();
}
export function migrationRestoreNotice(){
  let status;
  try{status=sessionStorage.getItem('streamland-migration-status');sessionStorage.removeItem('streamland-migration-status');}catch{}
  if(status==='ok')return tr('Estúdio restaurado. Os agendamentos estão pausados.');
  if(status==='preferences')return tr('Dados restaurados. Não foi possível guardar todas as preferências da interface.');
  return '';
}
function openMapping(stage,{dialog,api,onRestored}){
  let restoring=false;
  dialog(tr(stage.media.length?'Associar ficheiros neste computador':'Restaurar estúdio'),restoreFields(stage.media),async values=>{
    const decisions=restoreDecisions(stage.media,values);restoring=true;
    try{
      const result=await api('/api/migration/restore',{id:stage.id,decisions,confirmed:true});
      completeRestore(result,onRestored);
    }catch(error){
      if(!modal.open||form!==document.querySelector('#modal-form'))void discard(api,stage.id);
      throw error;
    }finally{restoring=false;}
  },{submit:tr('Restaurar')});
  const form=document.querySelector('#modal-form'),modal=document.querySelector('#dialog');
  wireChoices(form,stage.media,api);
  modal.addEventListener('close',()=>{if(!restoring)void discard(api,stage.id);},{once:true});
}
export function openMigration(action,dependencies){
  const {dialog,api,interfacePreferences}=dependencies;
  let form;
  const stillOpen=()=>document.querySelector('#dialog').open&&form===document.querySelector('#modal-form');
  if(action==='migration-export'){
    dialog(tr('Exportar estúdio'),`<p>${tr('Os vídeos, as gravações e os ficheiros descarregados ficam no computador de origem.')}</p>`+passwordField(true)+
      `<p class="form-hint">${tr('Termine as transmissões, gravações e transferências antes de exportar. Guarde a palavra-passe para abrir este ficheiro no outro computador.')}</p>`,async values=>{
      const pass=password(values);
      if(pass!==values.get('repeat'))throw Error(tr('As palavras-passe não coincidem.'));
      const sequence=++nextExport;
      const result=await api('/api/migration/export',{password:pass,interface:collectMigrationInterface(interfacePreferences(),localStorage)});
      if(!validId(result?.id)||expiry(result.expires)<=Date.now())throw Error(tr('Cópia de segurança inválida.'));
      if(sequence<latestCompletedExport){await discard(api,result.id);return;}
      latestCompletedExport=sequence;
      const previous=prepared;
      prepared={id:result.id,expires:expiry(result.expires)};
      if(previous && previous.id!==prepared.id)await discard(api,previous.id);
      if(stillOpen())dialog(tr('Exportar estúdio'),downloadLink());
    },{submit:tr('Exportar')});
  }else{
    dialog(tr('Restaurar estúdio'),`<label>${tr('Ficheiro da cópia')}<input name="archive" type="file" accept=".streamland" required></label>`+
      passwordField()+`<p class="form-hint">${tr('Os vídeos, as gravações e os ficheiros descarregados ficam no computador de origem.')}</p>`,async values=>{
      const stage=await inspectMigration(values.get('archive'),password(values));
      if(!stillOpen()){await discard(api,stage.id);return;}
      openMapping(stage,dependencies);
    },{submit:tr('Continuar')});
  }
  form=document.querySelector('#modal-form');
}
