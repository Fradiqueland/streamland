import {streamKeyStatus,destinations,platformInstructions,authorizationText} from './channel-guide.js';
import {setupChannelLogin} from './channel-login.js';
import {openBulkEditor} from './bulk-editor.js';
import {openBroadcastEditor} from './broadcast-editor.js';
import {overlayEditor,overlayValues,renderBanner,imageData,overlayPreview,styleOverlayPreview} from './overlays-ui.js';
import {LiveCapturePanel} from './live-capture.js';
import {ChatPanel} from './unified-chat.js';
import {RecorderPanel} from './recorder.js';
import {uiText,installContextHelp} from './ui-help.js';
import {tr,language,localeTag,setLanguage,applyLocale} from './i18n.js';
import { editedScheduleUtc, utcToLocal } from './timezones.js';
import { advancedSettings, downloadsPanel, migrationSettings, openMigration, migrationRestoreNotice } from './extras.js';
import {icon,filterHistory,filterToolbar,platformGuidance,helpPanel,updatePanel,paginate,paginationBar} from './studio-ui.js';
const $ = (s, root = document) => root.querySelector(s);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const names = {dashboard:tr("Visão geral"),golive:tr("Entrar em direto"),capture:tr('Câmara e ecrã ao vivo'),live:tr("Em direto agora"),media:tr("Biblioteca de vídeos"),channels:tr("Canais"),playlists:tr("Playlists"),schedules:tr("Agendamento"),tools:tr("Ferramentas"),history:tr("Histórico"),settings:tr("Definições"),help:tr("Ajuda")};
const paging={};
let videoGroupFilter='';
const selectedMediaIds = new Set();
let matchingMediaIds = [];
let channelGroupFilter = '*';
const selectedChannelIds = new Set();
const selectionStorageKey = 'streamland-selected-channel-ids';
try {
  const saved = JSON.parse(sessionStorage.getItem(selectionStorageKey) || '[]');
  if (Array.isArray(saved)) for (const id of saved) if (typeof id === 'string') selectedChannelIds.add(id);
} catch {}
function persistChannelSelection() {
  try {
    if (selectedChannelIds.size) sessionStorage.setItem(selectionStorageKey, JSON.stringify([...selectedChannelIds]));
    else sessionStorage.removeItem(selectionStorageKey);
  } catch {}
}
let collapsedGroups = new Set();
try {
  const saved = JSON.parse(localStorage.getItem('streamland-collapsed-channel-groups') || '[]');
  if (Array.isArray(saved)) collapsedGroups = new Set(saved.filter(id => typeof id === 'string'));
} catch {}
// Search results open independently of the normal group view.
const collapsedSearchGroups = new Set();
let toggledGroup;
let channelToReveal;
let lastFacebookSync = null;
let capturePanel;
let chatPanel;
let recorderPanel;
names.recorder=uiText('Video & audio recorder','Gravador de vídeo e áudio');
names.chat=tr('Chat unificado');
function mountChat(container){chatPanel ||= new ChatPanel({api,toast,onFeature:message=>{if(capturePanel)capturePanel.featuredComment=message;else toast(tr('Abra a pré-visualização ao vivo para mostrar comentários.'));}});chatPanel.mount(container,state.chat,state.channels);}
let interfaceClosing=false,exitPending=false,navigationMarkup='',poll=null,startupComplete=false,startupDeferred=false;
let lastRenderedMarkup, lastRenderedHeading;
let downloadsQuery='';
const pendingActions=new Set(), settingsDrafts=new Map();
let refreshRequested=0, refreshApplied=0, dialogGeneration=0, modalSubmissions=0, settingsSaving=false, settingsSavingForm='';
function pageRows(rows,key){const result=paginate(rows,paging[key]||{});paging[key]={page:result.page,size:result.size};return result;}
const searchBar=(label)=>`<div class="toolbar"><input id="search" class="search" placeholder="${tr("Pesquisar…")}" aria-label="${label}" value="${esc(query)}"></div>`;
let mediaLayout='list';try{const saved=localStorage.getItem('media-layout');if(['list','grid'].includes(saved))mediaLayout=saved;}catch{}
const filters={dashboard:{period:'all',sort:'newest'},history:{period:'all',kind:'all',sort:'newest',search:''}};
let state = { media: [], channels: [], playlists: [], schedules: [], history: [], jobs: [], settings: {} }, health, page = location.hash.slice(1) || 'dashboard', query = '', loading = false;
const active = job => ['countdown', 'starting', 'running', 'pausing', 'paused', 'retrying', 'reconfiguring', 'stopping'].includes(job.status);
const labels = { cancelled:tr("Cancelado"),countdown:tr("Contagem decrescente"),reconfiguring:tr("A atualizar emissão"), pausing: tr("A pausar"), paused: tr("Pausado"), retrying: tr("A recuperar ligação"), starting: tr("A iniciar"), running: tr("Em transmissão"), stopping: tr("A parar"), stopped: tr("Parado"), completed: tr("Concluído"), error: tr("Erro"), pending: tr("Pendente"), triggered: tr("Iniciado"), missed: tr("Horário ultrapassado"), interrupted: tr("Interrompido") };
const fmt = seconds => { const n = Math.floor(seconds || 0); return `${Math.floor(n / 3600) ? Math.floor(n / 3600) + ':' : ''}${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`; };
const bytes = n => n >= 1073741824 ? (n / 1073741824).toFixed(1) + ' GB' : (n / 1048576).toFixed(1) + ' MB';
const date = (v, timeZone) => v ? new Date(v).toLocaleString(localeTag(), { dateStyle: 'short', timeStyle: 'short', ...(timeZone ? { timeZone } : {}) }) : '—';
const mediaDuration = media => media.duration > 0 ? fmt(media.duration) : '—';
const status = s => `<span class="badge ${esc(s)}">${esc(labels[s] || s)}</span>`;
const empty = (icon, title, subtitle, action = '') => `<div class="empty"><div class="empty-icon">${icon}</div><h3>${esc(title)}</h3><p>${esc(subtitle)}</p>${action}</div>`;
const btn = (action, text, cls = 'primary', id = '', disabled = false) => `<button ${disabled?'disabled data-unavailable="true"':''} class="${cls}" data-action="${action}" data-id="${esc(id)}">${text}</button>`;
const thumb = m => m.thumbnail ? `<img src="/api/thumb/${m.id}" alt="" loading="lazy">` : '<span class="film-icon">▷</span>';
async function api(url, data, method = 'POST') {
  const res = await fetch(url, data === undefined ? {} : { method, headers: { 'Content-Type': 'application/json', 'X-Go-Streams': '1' }, body: JSON.stringify(data) });
  const result = await res.json().catch(() => ({ error: tr("A sessão local terminou. Volte a abrir o Streamland.") }));
  if (!res.ok) throw Error(tr(result.error || "Não foi possível concluir a operação.")); return result;
}
function toast(message, error = false) {
  const el = $('#toast'); el.textContent = tr(message); el.className = error ? 'error' : ''; el.hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(() => { el.hidden = true; }, error ? 9000 : 4500);
}
async function refresh(render = true, {preserveUnchanged = false} = {}) {
  if(interfaceClosing)return;
  const request=++refreshRequested, next=await api('/api/state');
  if(interfaceClosing)return;
  if(request<refreshApplied){
    // A later background poll can update state without repainting this page.
    if(render===true)draw({preserveUnchanged:true});
    return;
  }
  const previousCheck = state.dependencyStatus?.status;
  refreshApplied=request;state=next;
  updateComponentNotice();
  if (page === 'settings' && previousCheck !== state.dependencyStatus?.status) {
    const panel = $('#component-settings');
    if (panel) panel.outerHTML = componentPanel();
  }
  capturePanel?.update(state);
  chatPanel?.update(state.chat,state.channels);
  recorderPanel?.update(state);
  if(typeof render==='function'?render():render)draw({preserveUnchanged});
  if(typeof CustomEvent==='function')document.dispatchEvent(new CustomEvent('go-streams-ready'));
  const banner=$('#connection-warning');if(banner)banner.hidden=true;
}
function connectionFailed(){if(interfaceClosing)return;const banner=$('#connection-warning');if(banner)banner.hidden=false;}
function applyBusyActions(){document.querySelectorAll('[data-action]').forEach(b=>{if(pendingActions.has(b.dataset.action+':'+(b.dataset.id||'')))b.disabled=true;});}
function rememberSettings(event){
 const form=event.target.closest('form');
 if(!form||!['settings-form','encoding-form','notification-form','operation-form','update-form'].includes(form.id))return;
 settingsDrafts.set(form.id,[...form.elements].filter(e=>e.name).map(e=>({name:e.name,value:e.value,checked:e.checked})));
}
function restoreSettings(){
 for(const [id,fields] of settingsDrafts){const form=document.getElementById(id);if(!form)continue;for(const field of fields){const el=form.elements.namedItem(field.name);if(el){el.value=field.value;if(el.type==='checkbox')el.checked=field.checked;}}if(id==='update-form')form.closest('details').open=true;}
 document.querySelectorAll('#content form button').forEach(b=>{if(settingsSaving)b.disabled=true;});
 if(settingsSavingForm){const saving=document.getElementById(settingsSavingForm);if(saving)for(const control of saving.elements)control.disabled=true;}
 syncEncodingControls();
}
function syncEncodingControls(){
 const form=document.getElementById('encoding-form');if(!form)return;
 const copy=form.elements.namedItem('copy');if(!copy)return;
 const preserve=copy.checked&&!['top','bottom','image'].some(name=>state.settings?.overlays?.[name]?.enabled);
 for(const name of ['videoBitrate','audioBitrate','fps','aspect']){const control=form.elements.namedItem(name);if(control)control.disabled=settingsSaving||(preserve&&['fps','aspect'].includes(name));}
}

function navigate(next) { location.hash = next; }
function heading(title, subtitle, actions = '') { return `<div class="page-heading"><div><div class="eyebrow">${tr("ESTÚDIO /")} ${esc(names[page]?.toUpperCase())}</div><h1>${title}</h1><p>${subtitle}</p></div><div class="actions">${actions}</div></div>`; }
function draw({preserveUnchanged = false} = {}) {
  if(interfaceClosing)return;
  const focused=document.activeElement;
  const focusedHelp=Boolean(focused?.getAttribute?.('aria-describedby')?.split(/\s+/).includes('control-help'));
  const focusedSource=contextualHelp?.sourceFor(focused)||focused,focusedInfo=focusedSource!==focused;
  const focusSelector=focusedInfo?'#content button,#content a,#content input,#content select,#content textarea,#content summary':'#content button,#content a';
  const identity=el=>JSON.stringify([el.tagName,el.id,el.name,el.getAttribute('href'),...['action','id','capture','recorder','production','chat','move','remove','pageKey','page','filter','key','secret'].map(key=>el.dataset[key])]);
  const focusKey=focusedSource?.closest?.('#content')&&(focusedInfo||['BUTTON','A'].includes(focusedSource.tagName))?identity(focusedSource):null;
  const matchesFocus=el=>focusKey&&identity(el)===focusKey;
  const focusIndex=focusKey?[...document.querySelectorAll(focusSelector)].filter(matchesFocus).indexOf(focusedSource):-1;
  const retained = [...document.querySelectorAll('#normalize-select,#preview-select')].map(el => [el.id,el.value]);
  if (!Object.hasOwn(names, page)) page = 'dashboard';
  $('#crumb').textContent = names[page];
  const navigation = [[uiText('BROADCAST','TRANSMISSÃO'),['dashboard','capture','recorder','golive','live','chat']],[uiText('CONTENT & DESTINATIONS','CONTEÚDO E DESTINOS'),['media','playlists','channels','schedules']],[uiText('APPLICATION','APLICAÇÃO'),['tools','history','settings','help']]].map(([title,keys])=>`<div class="nav-section-title">${title}</div>`+keys.map(key=>`<a href="#${key}" title="${esc(names[key])}" aria-label="${esc(names[key])}" ${key===page?'aria-current="page"':''} class="nav-item ${key===page?'selected':''}"><span>${icon(key)}</span>${names[key]}${key==='media'&&state.media.length?`<b>${state.media.length}</b>`:''}</a>`).join('')).join('');
  if(navigationMarkup!==navigation||!$('#nav').innerHTML){$('#nav').innerHTML=navigation;navigationMarkup=navigation;}
  if(page==='capture'){
    capturePanel ||= new LiveCapturePanel({api,toast,getState:()=>state});
    capturePanel.mount($('#content'),state);
    mountChat(capturePanel.element);
  }else if(page==='recorder'){
    recorderPanel ||= new RecorderPanel({api,toast});recorderPanel.mount($('#content'),state);
  }else if(page==='chat'){
    if(!chatPanel?.element||chatPanel.element.parentNode!==$('#content'))$('#content').innerHTML='';
    mountChat($('#content'));
  }else {
    const content = $('#content');
    const markup = ({dashboard, golive:goLiveView, live:liveView, media:mediaView, channels, playlists, schedules, tools, history, settings, help:helpView}[page])();
    if (preserveUnchanged && markup === lastRenderedMarkup && content.firstElementChild === lastRenderedHeading) return;
    content.innerHTML = markup;
    lastRenderedMarkup = markup;
    lastRenderedHeading = content.firstElementChild;
  }
  if(page==='media') syncMediaSelection();
  if(page==='settings')restoreSettings();
  if(page==='channels') {
    $('#channel-group-filter').value = channelGroupFilter;
    syncChannelSelection();
  }
  applyBusyActions();
  for (const [id,value] of retained) { const el=document.getElementById(id); if(el&&[...el.options].some(o=>o.value===value))el.value=value; }
  contextualHelp?.refresh();
  if(focusIndex>=0){const replacement=[...document.querySelectorAll(focusSelector)].filter(matchesFocus)[focusIndex];if(replacement){if(contextualHelp)contextualHelp.restoreFocus(replacement,focusedHelp,focusedInfo);else replacement.focus({preventScroll:true});}}
}
function dashboardStart(){
 const ready=state.channels.filter(channel=>channel.hasKey || channel.autoDestination).length;
 const setup=!state.channels.length?uiText('First time? Add the platform where you want to broadcast.','Primeira vez? Adicione a plataforma onde pretende transmitir.'):ready?uiText('Your destinations are configured. Choose where to send each broadcast.','Os destinos estão configurados. Escolha para onde enviar cada transmissão.'):uiText('Add the missing stream keys in Channels before broadcasting.','Adicione em Canais as chaves em falta antes de transmitir.');
 return `<section class="dashboard-start" aria-labelledby="dashboard-start-title"><h2 id="dashboard-start-title">${uiText('How would you like to stream?','Como pretende transmitir?')}</h2><p class="muted">${uiText('Choose your content, then confirm the destinations. Nothing starts automatically.','Escolha o conteúdo e depois confirme os destinos. Nada começa automaticamente.')}</p><div class="dashboard-actions"><article class="start-card"><span class="start-icon">${icon('capture')}</span><h3>${uiText('Live camera or microphone','Câmara ou microfone ao vivo')}</h3><p>${uiText('Use a camera, share a screen, or go live with microphone sound and a background.','Use a câmara, partilhe o ecrã ou entre apenas com o som do microfone e um fundo.')}</p><a class="button primary" href="#capture">${uiText('Open live studio','Abrir estúdio ao vivo')}</a></article><article class="start-card"><span class="start-icon">${icon('media')}</span><h3>${uiText('Prepared videos or playlists','Vídeos ou playlists preparados')}</h3><p>${uiText('Select a video or playlist for one or more platforms, now or at a scheduled time.','Escolha um vídeo ou uma playlist para uma ou várias plataformas, agora ou num horário agendado.')}</p>${btn('go-live',tr('Preparar transmissão'),'secondary')}</article></div><div class="dashboard-setup"><p>${setup}</p>${state.channels.length?`<a class="button secondary small" href="#channels">${tr('Canais')} ${icon('arrow')}</a>`:btn('channel-new',tr('Adicionar canal'),'secondary small')}</div></section>`;
}
function dashboard() {
 const latestPreview = state.jobs.findLast(j => j.preview && j.status === 'completed' && j.output);
 const jobs=state.jobs.filter(active),upcoming=state.schedules.filter(s=>s.status==='pending').toSorted((a,b)=>a.at.localeCompare(b.at));
 const sessions=filterHistory(state.history.filter(r=>(r.kind==='session'||!r.kind)&&r.result&&!r.preview),filters.dashboard);
 return heading(tr("Visão geral"),tr("A sua programação, os seus canais e cada direto num só lugar."))+dashboardStart()+
 `<div class="stats">${[[tr("EM DIRETO"),jobs.filter(j=>!j.preview&&j.status==='running').length,tr("Canais a transmitir"),'live'],[tr("VÍDEOS"),state.media.length,fmt(state.media.reduce((n,m)=>n+m.duration,0))+tr(" de conteúdo"),'media'],[tr("CANAIS"),state.channels.length,tr("Destinos configurados"),'channels'],[tr("AGENDAMENTOS"),upcoming.length,upcoming.filter(s=>s.armed).length+tr(" ativos"),'schedules']].map(([label,n,sub,i])=>`<div class="stat"><div class="stat-top"><span>${label}</span>${icon(i)}</div><strong>${n}</strong><small>${sub}</small></div>`).join('')}</div>
 <div class="dashboard-grid"><section class="panel"><div class="panel-title"><h2><span class="dot"></span> ${tr("Monitor de transmissão")}</h2><a href="#live">${tr("Abrir monitor")} ${icon('arrow')}</a></div>${jobs.length?`<div class="job-list">${jobs.slice(0,2).map(jobCard).join('')}</div>`:`<div class="monitor-idle"><div class="monitor-orbit"><span>${icon('play')}</span></div><h3>${tr("O próximo direto começa aqui.")}</h3><p>${uiText("Choose one of the options above to prepare your next broadcast.","Escolha uma das opções acima para preparar a próxima transmissão.")}</p></div>`}</section>
 <section class="panel"><div class="panel-title"><h2>${tr("A seguir")}</h2><a href="#schedules">${tr("Agendamentos")} ${icon('arrow')}</a></div>${upcoming.length?upcoming.slice(0,4).map(s=>`<div class="schedule-summary"><span class="calendar-icon">${icon('schedules')}</span><div><strong>${esc(sourceName(s))}</strong><small>${date(s.at,s.timeZone)}</small><small>${s.channelIds.map(id=>esc(state.channels.find(c=>c.id===id)?.name)).join(', ')}</small></div><span class="badge ${s.armed?'ready':''}">${s.armed?tr("Ativo"):tr("Pausado")}</span></div>`).join(''):`<div class="side-empty">${icon('schedules')}<h3>${tr("Espaço para o próximo programa")}</h3><p>${tr("Escolha quando quer entrar em direto.")}</p>${btn('schedule-new',tr("Agendar transmissão"),'secondary')}</div>`}<div class="quick-links"><a href="#media">${icon('media')} ${tr("Biblioteca")}</a><a href="#channels">${icon('channels')} ${tr("Canais")}</a><a href="#help">${icon('help')} ${tr("Guia rápido")}</a></div></section></div>
 <section class="panel recent"><div class="panel-title"><h2>${tr("Transmissões terminadas")}</h2><a href="#history">${tr("Todos os registos")} ${icon('arrow')}</a></div>${filterToolbar(filters.dashboard,{prefix:'dashboard',kinds:false})}${sessionTable(pageRows(sessions,'dashboard').rows)}${paginationBar(pageRows(sessions,'dashboard'),'dashboard')}</section>`+
 (latestPreview?`<div class="preview-bar">${icon('check')} ${tr("Teste local concluído")} ${btn('view-preview',tr("Ver resultado"),'secondary small',latestPreview.id)}</div>`:'');
}
function sourceName(s){return s.mediaId?state.media.find(m=>m.id===s.mediaId)?.title||tr("Vídeo indisponível"):state.playlists.find(p=>p.id===s.playlistId)?.name||tr("Playlist indisponível");}
function channelLink(record){const channel=state.channels.find(c=>record.channelId?c.id===record.channelId:c.name===record.channel);return channel?.channelUrl?`<a class="button secondary small" href="${esc(channel.channelUrl)}" target="_blank" rel="noopener noreferrer">${tr("Abrir")}</a>`:'—';}
function sessionTable(rows){
 return rows.length?`<div class="table-scroll"><table><thead><tr><th>${tr("Canal / plataforma")}</th><th>${tr("Programa")}</th><th>${tr("Início")}</th><th>${tr("Fim")}</th><th>${tr("Resultado")}</th><th>${tr("Repetição")}</th><th>${tr("Ver")}</th></tr></thead><tbody>${rows.map(r=>`<tr><td><strong>${esc(r.channel||'—')}</strong><small>${esc(tr(r.platform||''))}</small></td><td>${esc(r.playlist)}${r.result==='error'?`<small class="session-error">${esc(r.detail||r.error||'')}</small>`:''}</td><td>${date(r.started)}</td><td>${date(r.ended)}</td><td>${status(r.result)}</td><td>${r.autoRestart?tr("Ativa"):'—'}</td><td>${channelLink(r)}</td></tr>`).join('')}</tbody></table></div>`:`<div class="quiet">${tr("Não há transmissões terminadas neste período.")}</div>`;
}
function bulkDetailsButton(){
 return state.channels.length?btn('bulk-details',tr('Aplicar a vários canais'),'secondary'):'';
}
function goLiveView(){
 const list=state.channels.filter(c=>(c.name+' '+c.platform).toLocaleLowerCase('pt-PT').includes(query.toLocaleLowerCase('pt-PT')));
 return `<div class="overlay-shortcut">${btn('overlays',tr("Banners e imagem"),'secondary')}</div>`+heading(tr("Entrar em direto"),tr("Prepare o conteúdo de cada canal. As escolhas ficam guardadas para a próxima sessão."),btn('go-live',tr("Preparar vários destinos"))+bulkDetailsButton())+
 `<div class="toolbar"><input id="search" class="search" placeholder="${tr("Pesquisar canais…")}" aria-label="${tr("Pesquisar canais")}" value="${esc(query)}"><span>${state.channels.length} ${tr("canais")}</span></div>`+
 (list.length?`<div class="channel-grid">${list.map(c=>{const plan=state.channelPlans?.[c.id],job=state.jobs.find(j=>j.channelId===c.id&&active(j));return `<article class="panel channel-card"><div class="channel-heading"><span class="platform-icon">${icon('channels')}</span><span class="badge">${esc(tr(c.platform))}</span></div><h2>${esc(c.name)}</h2><div class="channel-source"><small>${tr("CONTEÚDO PREPARADO")}</small><strong>${plan?esc(sourceName(plan)):tr("Escolha um vídeo ou uma playlist")}</strong><small>${plan?(plan.mediaId?tr("Vídeo único"):tr("Playlist"))+' · '+(plan.countdown??10)+tr(" s antes de emitir"):tr("Preparar não inicia a transmissão")}</small></div>${job?status(job.status):`<span class="badge">${tr("Pronto para preparar")}</span>`}<div class="card-actions">${job?`<a class="button secondary" href="#live">${tr("Controlar emissão")}</a>`:btn('plan-channel',plan?tr("Alterar conteúdo"):tr("Preparar canal"),'secondary',c.id)+(plan?btn('plan-start',tr("Entrar em direto"),'primary',c.id):'')}${btn('broadcast-details',tr('Detalhes da transmissão'),'secondary',c.id)}${btn('plan-schedule',tr("Agendar"),'text-button',c.id)}</div></article>`;}).join('')}</div>`:empty(icon('channels'),query?tr("Nenhum canal encontrado"):tr("Adicione um canal para entrar em direto"),query?tr("Experimente outro nome ou plataforma."):tr("Depois escolha o vídeo ou a playlist que quer emitir."),query?'':btn('channel-new',tr("Adicionar canal"))))+
 `<section class="panel preflight"><h2>${tr("Preparação rápida")}</h2><div>${[['media',tr("Importar vídeos")],['playlists',tr("Organizar playlists")],['tools',tr("Fazer um teste local")]].map(([i,t])=>`<a href="#${i}">${icon(i)} ${t} ${icon('arrow')}</a>`).join('')}</div></section>`;
}
function jobSettings(id){
 const job=state.jobs.find(j=>j.id===id);if(!job)return;
 dialog(tr("Opções desta emissão"),`<label class="check"><input type="checkbox" name="autoRestart" ${job.autoRestart?'checked':''}> ${tr("Repetir automaticamente")}</label><label class="check"><input type="checkbox" name="endOnVideoFailure" ${job.endOnVideoFailure?'checked':''}> ${tr("Terminar se um vídeo falhar")}</label><label class="check"><input type="checkbox" name="autoReconnect" ${job.autoReconnect?'checked':''}> ${tr("Recuperar ligação automaticamente")}</label><label class="check"><input type="checkbox" name="pauseOnDisconnect" ${job.pauseOnDisconnect?'checked':''}> ${tr("Pausar após perda de ligação")}</label><p class="form-hint">${tr("Alterar a repetição reabre a ligação, mantendo a posição. Pode existir uma interrupção no destino. As outras opções entram em vigor sem reabrir a ligação.")}</p>`,async form=>{await api(`/api/jobs/${id}/configuration`,{autoRestart:form.has('autoRestart'),endOnVideoFailure:form.has('endOnVideoFailure'),autoReconnect:form.has('autoReconnect'),pauseOnDisconnect:form.has('pauseOnDisconnect'),confirmed:true},'PUT');toast(tr("Opções da emissão atualizadas."));},{submit:tr("Aplicar opções")});
}
function queueForm(id){
 const job=state.jobs.find(j=>j.id===id);if(!job?.queue?.length)return;
 let draft=job.queue.map(m=>m.id);const protectedIndex=job.current?.index??0;
 function render(){
 dialog(tr("Fila desta emissão"),`<p class="form-hint">${tr("Pode alterar os próximos vídeos. O atual e os anteriores ficam preservados. A alteração aplica-se apenas a esta emissão.")} ${job.status==='paused'?tr("A sessão permanece pausada até escolher Retomar."):tr("A ligação é reaberta na posição guardada.")}</p><div class="sequence">${draft.map((mid,i)=>`<div><span class="sequence-number">${i+1}</span><span class="sequence-name">${esc(state.media.find(m=>m.id===mid)?.title||job.queue.find(m=>m.id===mid)?.title)}${i===protectedIndex?tr(" · A reproduzir"):''}</span>${i>protectedIndex?`<button type="button" class="icon-button" data-queue-move="${i}" data-dir="-1" aria-label="${tr("Subir vídeo")}" ${i===protectedIndex+1?'disabled':''}>↑</button><button type="button" class="icon-button" data-queue-move="${i}" data-dir="1" aria-label="${tr("Descer vídeo")}" ${i===draft.length-1?'disabled':''}>↓</button><button type="button" class="icon-button" data-queue-remove="${i}" aria-label="${tr("Retirar vídeo")}">×</button>`:`<span class="badge">${tr("Preservado")}</span>`}</div>`).join('')}</div><div class="form-row add-row"><select id="queue-add" aria-label="${tr("Vídeo a acrescentar")}">${state.media.map(m=>`<option value="${m.id}">${esc(m.title)}</option>`).join('')}</select><button type="button" id="queue-add-button" class="secondary">${tr("Adicionar")}</button></div>`,async()=>{await api(`/api/jobs/${id}/configuration`,{mediaIds:draft,confirmed:true},'PUT');toast(job.status==='paused'?tr("Fila guardada. A sessão continua pausada."):tr("Fila atualizada. Confirme a receção do sinal no destino."));},{submit:job.status==='paused'?tr("Guardar fila"):tr("Aplicar fila")});
 $('#queue-add-button').onclick=()=>{if($('#queue-add').value)draft.push($('#queue-add').value);render();};
 $('#dialog').querySelectorAll('[data-queue-move]').forEach(b=>{b.onclick=()=>{const i=Number(b.dataset.queueMove),j=i+Number(b.dataset.dir);[draft[i],draft[j]]=[draft[j],draft[i]];render();};});
 $('#dialog').querySelectorAll('[data-queue-remove]').forEach(b=>{b.onclick=()=>{draft.splice(Number(b.dataset.queueRemove),1);render();};});
 }render();
}
function liveView(){
 const allJobs=state.jobs.filter(active),jobs=allJobs.filter(j=>[j.channelName,j.playlistName,j.current?.title].some(value=>String(value||'').toLocaleLowerCase('pt-PT').includes(query.toLocaleLowerCase('pt-PT'))));
 return heading(tr("Em direto agora"),tr("Acompanhe o vídeo atual e controle cada destino."),btn('go-live',tr("+ Preparar transmissão"))+(allJobs.length?btn('stop-all',tr("Parar todas"),'danger'):''))+searchBar(tr("Pesquisar emissões"))+
 (jobs.length?`<div class="live-grid">${jobs.map(jobCard).join('')}</div>`:empty(icon('live'),allJobs.length?tr("Nenhuma emissão neste filtro"):tr("Nenhuma transmissão ativa"),allJobs.length?tr("Pesquise pelo canal, programa ou vídeo atual."):tr("Prepare um vídeo ou uma playlist para os seus canais."),btn('go-live',tr("Preparar transmissão"))))+
 (state.jobs.some(j=>j.ended&&!j.preview)?`<section class="panel recent"><div class="panel-title"><h2>${tr("Últimas sessões")}</h2></div>${sessionTable(state.jobs.filter(j=>j.ended&&!j.preview).toReversed().map(j=>({...j,channel:j.channelName,playlist:j.playlistName,result:j.status})))}</section>`:'');
}
function helpView(){return heading(tr("Ajuda e primeiros passos"),tr("Um guia prático para preparar, emitir e recuperar a sua programação."))+helpPanel(health?.version||'');}
function jobCard(j) {
  const current = j.current; const channel=state.channels.find(c=>c.id===j.channelId);
  return `<article class="job"><div class="job-top"><div><h3>${esc(j.channelName)}</h3><small>${esc(j.playlistName)}${j.preview ? tr(" · teste local") : ''}</small></div>${status(j.status)}</div>${j.countdownUntil?`<div class="countdown"><span>${tr("Entrará em direto dentro de")}</span><strong data-countdown="${esc(j.countdownUntil)}">${Math.max(0,Math.ceil((Date.parse(j.countdownUntil)-Date.now())/1000))}</strong><span>${tr("segundos · cancele para impedir o envio")}</span></div>`:''}<div class="job-metrics"><span><b>${fmt(j.elapsed)}</b> ${tr("reproduzidos")}</span><span><b>${j.fps>0?j.fps.toFixed(0):'—'}</b> fps</span><span><b>${esc(j.bitrate || '—')}</b></span></div>${current ? `<p>${tr("Vídeo")} ${current.index+1}: <strong>${esc(current.title)}</strong><br><small>${fmt(current.offset)} / ${fmt(current.duration)}</small></p>` : ''}${j.error?`<p class="job-error" role="${j.status==='error'?'alert':'status'}">${esc(tr(j.error))}</p>`:''}${j.skippedVideos?.length?`<p>${j.skippedVideos.length} ${tr("vídeo(s) ignorado(s):")} ${j.skippedVideos.map(m=>esc(m.title)).join(', ')}</p>`:''}${j.encoding?`<small>${j.encoding.copy?tr("Cópia direta"):`${j.encoding.aspect} · ${j.encoding.fps} fps · ${j.encoding.videoBitrate} kbps`}</small>`:''}${j.autoRestart?`<span class="badge loop">${tr("Repetição automática")}</span>`:''}${j.pauseReason==='network'?`<p class="connection-warning">${tr("Ligação perdida. A posição foi guardada. Retome quando a ligação estiver disponível.")}</p>`:''}${j.autoReconnect ? `<small>${tr("Recuperação automática ·")} ${j.retries}/3 ${tr('tentativas consecutivas')} · ${tr('Total de tentativas')} ${j.retryAttempts ?? j.retries}</small>` : ''}${j.nextRetry ? `<p>${tr("Próxima tentativa:")} ${date(j.nextRetry)}</p>` : ''}${j.status === 'paused' ? `<p class="form-hint">${tr("Ligação interrompida. Retomar abre uma nova ligação a partir da posição guardada; a continuidade do direto depende da plataforma.")}</p>` : ''}<div class="actions">${!j.preview && j.sourceType!=='live' && ['starting','running','retrying'].includes(j.status) ? btn('pause-job', tr("Pausar"), 'secondary small', j.id) : ''}${j.status === 'paused' ? btn('resume-job', tr("Retomar"), 'primary small', j.id) : ''}${!j.preview && j.sourceType!=='live' && !['stopping','countdown','reconfiguring'].includes(j.status)?btn('restart-job',tr("Recomeçar"),'secondary small',j.id):''}${!j.preview&&j.sourceType!=='live'&&['running','starting','paused','retrying'].includes(j.status)?btn('job-settings',tr("Opções"),'secondary small',j.id)+(j.playlistId&&!['Facebook','Restream'].includes(j.platform)?btn('job-queue',tr("Editar fila"),'secondary small',j.id):''):''}${channel?.channelUrl?`<a class="button secondary small" href="${esc(channel.channelUrl)}" target="_blank" rel="noopener noreferrer">${tr("Ver direto")}</a>`:''}${channel?.producerUrl?`<a class="button secondary small" href="${esc(channel.producerUrl)}" target="_blank" rel="noopener noreferrer">${tr("Painel do produtor")}</a>`:''}${btn('stop-job', j.status==='countdown'?tr("Cancelar transmissão"):j.status==='stopping'?tr("A parar…"):tr("Parar"), j.status==='countdown'?'danger small':'secondary small', j.id,j.status==='stopping')}</div></article>`;
}
const obsoleteLinkErrors = new Set([
  'O formato pedido não está disponível no YouTube. Para áudio e imagem separados, escolha cópias locais.',
  'Não foi possível obter um MP4 com áudio e imagem do YouTube. Experimente uma cópia local.',
  'YouTube source unavailable. Check yt-dlp, video access and availability of a combined MP4 format.',
]);
function mediaView() {
 const groups=state.videoGroups||[], group=groups.find(g=>g.id===videoGroupFilter);
 const byId=new Map(state.media.map(m=>[m.id,m]));
 const source=group?group.mediaIds.map(id=>byId.get(id)).filter(Boolean):state.media;
 const waiting=source.filter(m=>m.linkStatus==='queued').length, failed=source.filter(m=>m.linkStatus==='error'), saved=source.filter(m=>m.linkStatus==='saved');
 const groupBar=`<div class="toolbar"><label>${uiText('Video group','Grupo de vídeos')}<select id="video-group-filter"><option value="">${tr('Todos os grupos')}</option>${groups.map(g=>`<option value="${esc(g.id)}" ${g===group?'selected':''}>${esc(g.name)} (${g.mediaIds.length})</option>`).join('')}</select></label>
 ${waiting||failed.length||saved.length?`<span role="status">${uiText('Pending','Pendentes')}: ${waiting+saved.length} · ${uiText('Failed','Com falha')}: ${failed.length}</span>`:''}
 ${saved.length||failed.length?btn('retry-links',uiText('Check saved links','Verificar ligações guardadas'),'secondary'):''}
 ${[...failed,...saved].some(m=>m.source==='youtube')?btn('copy-links',uiText('Prepare local YouTube copies','Preparar cópias locais do YouTube'),'secondary'):''}</div>`;
 const mediaInfo=m=>m.linkStatus==='queued' && state.preparingLinkId===m.id
   ? (m.copyRequested ? uiText('Downloading','A descarregar')+' · '+(state.downloads?.findLast(d=>d.url===m.path)?.progress||0)+'%' : uiText('Checking link','A verificar a ligação'))
   : m.linkStatus==='saved'?uiText('Saved · not checked','Guardada · por verificar'):m.linkStatus==='queued'?uiText('Awaiting preparation','A aguardar preparação'):m.linkStatus==='error'?esc(tr(obsoleteLinkErrors.has(m.linkError) ? 'Volte a verificar a ligação para procurar as pistas de áudio e vídeo.' : m.linkError)):m.source?tr('Online · sem cópia local'):bytes(m.size);
 const matches=source.filter(m=>m.title.toLocaleLowerCase('pt-PT').includes(query.toLocaleLowerCase('pt-PT')));
 matchingMediaIds = matches.map(m => m.id);
 const eligible = new Set(matchingMediaIds);
 for (const id of selectedMediaIds) if (!eligible.has(id)) selectedMediaIds.delete(id);
 const choice = m => `<label class="channel-selection-choice" data-no-help><input type="checkbox" data-select-media value="${esc(m.id)}" aria-label="${esc(tr('Selecionar')+' '+m.title)}">${tr('Selecionar')}</label>`;
 const selection = !matches.length ? '' : `<div class="channel-selection-bar">
   <label class="channel-selection-choice" data-no-help><input type="checkbox" data-select-media-all>${tr('Selecionar todos os resultados')} (${matches.length})</label>
   <span role="status">${tr('Vídeos selecionados')} · <strong data-media-count></strong></span>
   <button type="button" class="secondary" data-remove-selection>${tr('Remover selecionados')}</button></div>`;
 const pageInfo=pageRows(matches,'media'),list=pageInfo.rows;
 const controls=m=>btn('single-live',tr('Transmitir'),'secondary small',m.id)+btn('test-media',tr("Testar"),'secondary small',m.id)+btn('rename-media',tr("Renomear"),'text-button',m.id)+btn('delete-media',tr("Remover"),'text-button',m.id);
 return heading(tr("Biblioteca de vídeos"),tr("Vídeos locais e por ligação, prontos para transmitir."),btn('import',icon('upload')+tr(" Importar vídeos")))+
 `<div class="toolbar"><input id="search" class="search" placeholder="${tr("Pesquisar vídeos…")}" value="${esc(query)}" aria-label="${tr("Pesquisar vídeos")}"><div class="actions"><span>${state.media.length} ${tr("vídeos ·")} ${bytes(state.media.reduce((s,m)=>s+m.size,0))}</span><div class="view-toggle">${btn('media-list',icon('playlists')+`<span class="sr-only">${tr("Vista em lista")}</span>`,mediaLayout==='list'?'secondary selected':'secondary')}${btn('media-grid',icon('dashboard')+`<span class="sr-only">${tr("Vista em grelha")}</span>`,mediaLayout==='grid'?'secondary selected':'secondary')}</div></div></div>`+
 groupBar+selection+(!list.length?empty(icon('media'),query?tr("Nenhum vídeo encontrado"):tr("A sua programação começa com um vídeo"),query?tr("Experimente outro nome."):tr("Importe vídeos do computador. Os originais permanecem na sua localização."),btn('import',tr("Importar vídeos"))):
 mediaLayout==='list'?`<section class="panel table-scroll"><table class="media-table"><thead><tr><th>${tr("Selecionar")}</th><th>${tr("Vídeo")}</th><th>${tr("Título / formato")}</th><th>${tr("Duração")}</th><th>${tr("Resolução")}</th><th>${tr("Ações")}</th></tr></thead><tbody>${list.map(m=>`<tr><td>${choice(m)}</td><td><button class="thumbnail mini-thumb" data-action="preview-media" data-id="${m.id}" aria-label="${tr("Pré-visualizar")} ${esc(m.title)}">${thumb(m)}<span class="play-overlay">${icon('play')}</span></button></td><td><strong>${esc(m.title)}</strong><small>${esc(m.codec?.toUpperCase())} · ${mediaInfo(m)}</small></td><td>${m.linkStatus?'—':mediaDuration(m)}</td><td>${m.linkStatus?'—':m.width+' × '+m.height}<small>${m.linkStatus?'':Number(m.fps||0).toFixed(1)+' fps'}</small></td><td><div class="actions">${controls(m)}</div></td></tr>`).join('')}</tbody></table></section>`:
 `<div class="media-grid">${list.map(m=>`<article class="media-card">${choice(m)}<button class="thumbnail" data-action="preview-media" data-id="${m.id}" aria-label="${tr("Pré-visualizar")} ${esc(m.title)}">${thumb(m)}<span class="duration">${mediaDuration(m)}</span><span class="play-overlay">${icon('play')}</span></button><div class="media-info"><h3 title="${esc(m.title)}">${esc(m.title)}</h3><p>${m.width} × ${m.height} · ${m.linkStatus?'':Number(m.fps||0).toFixed(1)+' fps'} · ${mediaInfo(m)}</p><div><span class="badge">${esc(m.codec?.toUpperCase())}</span>${controls(m)}</div></div></article>`).join('')}</div>`) + paginationBar(pageInfo,'media');
}
function syncMediaSelection() {
  const master = $('[data-select-media-all]');
  if (!master) return;
  master.checked = selectedMediaIds.size === matchingMediaIds.length;
  master.indeterminate = selectedMediaIds.size > 0 && !master.checked;
  for (const input of document.querySelectorAll('[data-select-media]')) input.checked = selectedMediaIds.has(input.value);
  $('[data-media-count]').textContent = selectedMediaIds.size;
  $('[data-remove-selection]').disabled = !selectedMediaIds.size;
}
function confirmMediaRemoval() {
  const ids = [...selectedMediaIds];
  if (!ids.length) return;
  const references = state.playlists.filter(p => p.mediaIds.some(id => selectedMediaIds.has(id)));
  const consent = references.length ? `<ul>${references.map(p => `<li>${esc(p.name)}</li>`).join('')}</ul><label class="check"><input type="checkbox" name="detach" required> ${tr('Retirar também todas as ocorrências destas playlists')}</label>` : '';
  dialog(tr('Remover selecionados'), `<p>${tr('Vídeos selecionados')} · <strong>${ids.length}</strong></p>${consent}<p>${tr('Os ficheiros originais permanecem no disco.')}</p>`, async form => {
    const result = await api('/api/media/remove-selected', {ids, playlistIds:references.map(p => p.id), detachFromPlaylists:form.has('detach')});
    for (const id of ids) selectedMediaIds.delete(id);
    toast(`${tr('Vídeos removidos')} · ${result.removed}`);
  }, {submit:tr('Remover')});
}
function groupOptions(groups, includeAll = false) {
  const choices = [{id:'', name:tr('Sem grupo')}, ...groups];
  if (includeAll) choices.unshift({id:'*', name:tr('Todos os grupos')});
  return choices.map(({id, name}) => `<option value="${esc(id)}">${esc(name)}</option>`).join('');
}
function channelCard(c, hasGroups, groupedHeadings) {
  const titleTag = groupedHeadings ? 'h3' : 'h2';
  const facebookPending = c.platform === 'Facebook' && c.connectedAccount && !c.autoDestination;
  const manualPending = !c.hasKey && ['Instagram','TikTok','LinkedIn'].includes(c.platform);
  return `<article class="panel channel-card">
    <div class="channel-heading"><span class="platform-icon ${esc(c.platform.toLowerCase())}">${c.platform === 'YouTube' ? '▶' : c.platform === 'Facebook' ? 'f' : c.platform === 'Twitch' ? '▣' : '⌁'}</span><span class="badge">${esc(tr(c.platform))}</span></div>
    <label class="channel-selection-choice" data-no-help><input type="checkbox" data-select-channel value="${esc(c.id)}" aria-label="${esc(tr('Selecionar')+' '+c.name)}">${tr('Selecionar')}</label>
    <${titleTag}>${esc(c.name)}</${titleTag}><p class="mono truncate">${esc(c.url)}</p>
    ${c.connectedAccount ? `<p>✓ ${esc(tr('Conta'))} · ${esc(c.connectedAccount)}</p>` : ''}
    <p class="key-status${(c.hasKey || c.autoDestination) ? '' : ' pending'}">${c.autoDestination ? uiText('New Facebook live destination at each start','Novo destino do Facebook em cada emissão') : esc(tr(streamKeyStatus(c)))}</p>
    <div class="actions">${c.channelUrl ? `<a class="button secondary small" target="_blank" rel="noopener noreferrer" href="${esc(c.channelUrl)}">${tr("Ver canal")}</a>` : ''}${c.producerUrl ? `<a class="button secondary small" target="_blank" rel="noopener noreferrer" href="${esc(c.producerUrl)}">${tr("Painel do produtor")}</a>` : ''}</div>
    <div class="card-actions">${manualPending ? btn('channel-stream-setup',tr('Configurar transmissão'),'primary',c.id) : ''}${facebookPending ? btn('facebook-prepare',uiText('Use a new Facebook destination for each broadcast','Usar um novo destino do Facebook em cada emissão'),'secondary',c.id) : ''}${btn('broadcast-details',tr('Detalhes da transmissão'),'secondary',c.id)}${btn('channel-edit', tr("Editar canal"), 'secondary', c.id)}${hasGroups ? btn('channel-group-move',tr('Mover para grupo'),'secondary',c.id) : ''}${btn('delete-channel', tr("Remover"), 'text-button', c.id)}</div>
  </article>`;
}
function syncChannelSelection() {
  const master = $('[data-select-channel-page]');
  if (!master) return;
  const choices = [...document.querySelectorAll('.channel-card [data-select-channel]')];
  let checked = 0;
  for (const choice of choices) {
    choice.checked = selectedChannelIds.has(choice.value);
    if (choice.checked) checked++;
  }
  master.checked = choices.length > 0 && checked === choices.length;
  master.indeterminate = checked > 0 && checked < choices.length;
  master.disabled = choices.length === 0;
  $('[data-channel-selection-count]').textContent = String(selectedChannelIds.size);
  $('[data-clear-channel-selection]').disabled = selectedChannelIds.size === 0;
}
function channels() {
  if (selectedChannelIds.size) {
    const available = new Set(state.channels.map(channel => channel.id));
    const previousSize = selectedChannelIds.size;
    for (const id of selectedChannelIds) if (!available.has(id)) selectedChannelIds.delete(id);
    if (previousSize !== selectedChannelIds.size) persistChannelSelection();
  }
  if (channelToReveal) {
    query = channelToReveal.platform;
    channelGroupFilter = '*';
    collapsedSearchGroups.clear();
  }
  const groups = state.channelGroups || [];
  const buckets = new Map(groups.map(group => [group.id, {name:group.name, channels:[]}]));
  buckets.set('', {name:tr('Sem grupo'), channels:[]});
  if (channelGroupFilter !== '*' && !buckets.has(channelGroupFilter)) channelGroupFilter = '*';
  const search = query.toLocaleLowerCase(localeTag());
  for (const channel of state.channels) {
    const groupId = buckets.has(channel.groupId) ? channel.groupId : '';
    if (channelGroupFilter !== '*' && channelGroupFilter !== groupId) continue;
    if ((channel.name + ' ' + channel.platform).toLocaleLowerCase(localeTag()).includes(search)) {
      buckets.get(groupId).channels.push(channel);
    }
  }
  const groupedHeadings = groups.length > 0;
  const folded = query ? collapsedSearchGroups : collapsedGroups;
  const rows = [];
  for (const [id,bucket] of buckets) {
    if (channelGroupFilter !== '*' && id !== channelGroupFilter) continue;
    if (!bucket.channels.length && (query || !id)) continue;
    // A collapsed or empty group takes one place, irrespective of its size.
    if (groupedHeadings && (folded.has(id) || !bucket.channels.length)) rows.push({id,bucket});
    else for (const channel of bucket.channels) rows.push({id,bucket,channel});
  }
  if (toggledGroup !== undefined && paging.channels) {
    const {page,size} = paging.channels;
    const start = (page-1)*size;
    if (!rows.slice(start,start+size).some(row=>row.id===toggledGroup)) {
      const index = rows.findIndex(row=>row.id===toggledGroup);
      if (index >= 0) paging.channels.page = 1 + Math.floor(index/size);
    }
    toggledGroup = undefined;
  }
  if (channelToReveal) {
    const index = rows.findIndex(row => row.channel?.id === channelToReveal.id);
    const size = paging.channels?.size || 10;
    paging.channels = {page:1 + Math.floor(Math.max(0,index)/size), size};
    channelToReveal = null;
  }
  const pageInfo = pageRows(rows, 'channels');
  let previousGroup;
  const cards = pageInfo.rows.map(({id,bucket,channel}) => {
    let header = '';
    if (groupedHeadings && previousGroup !== id) {
      const expanded = !folded.has(id);
      header = `<h2 class="channel-group-heading"><button type="button" data-action="channel-group-toggle" data-id="${esc(id)}" aria-expanded="${expanded}"><span class="group-caret" aria-hidden="true">${expanded ? '▾' : '▸'}</span><span>${esc(bucket.name)}</span><small>${bucket.channels.length}</small></button></h2>`;
      if (expanded && !bucket.channels.length) header += `<p class="group-empty">${tr('Este grupo ainda não tem canais.')}</p>`;
    }
    previousGroup = id;
    return header + (channel ? channelCard(channel, groupedHeadings, groupedHeadings) : '');
  }).join('');
  const createGroup = btn('channel-group-new', tr('Criar grupo'), 'secondary');
  const groupActions = (state.channels.length ? '' : createGroup) +
    (channelGroupFilter && channelGroupFilter !== '*' ? btn('channel-group-rename', tr('Mudar o nome do grupo'), 'text-button', channelGroupFilter) + btn('channel-group-delete', tr('Eliminar grupo'), 'text-button', channelGroupFilter) : '');
  const selectionBar = !state.channels.length ? '' : `<div class="channel-selection-bar" role="group" aria-label="${tr('Canais selecionados')}">
    <label class="channel-selection-choice" data-no-help><input type="checkbox" data-select-channel-page>${tr('Selecionar canais visíveis nesta página')}</label>
    <span role="status">${tr('Canais selecionados')} · <strong data-channel-selection-count></strong></span>
    <button type="button" class="text-button" data-clear-channel-selection>${tr('Limpar seleção')}</button>
    <div class="actions">${createGroup}${groups.length ? btn('channel-group-add',tr('Adicionar canais ao grupo'),'secondary') : ''}</div>
  </div>`;
  const toolbar = `<div class="toolbar channel-toolbar">
    <input id="search" class="search" placeholder="${tr("Pesquisar canais")}" aria-label="${tr("Pesquisar canais")}" value="${esc(query)}">
    <label>${tr('Grupo de canais')}<select id="channel-group-filter">${groupOptions(groups, true)}</select></label>
    <div class="actions">${groupActions}</div></div>`;
  let body;
  if (cards) body = `<div class="channel-grid">${cards}</div>`;
  else if (query) body = empty('⌁', tr("Nenhum canal encontrado"), tr("Experimente outro nome ou plataforma."));
  else if (channelGroupFilter !== '*') body = empty('⌁', tr('Este grupo ainda não tem canais.'), '', btn('channel-new', tr("Adicionar canal")));
  else body = empty('⌁', tr("Onde quer transmitir?"), tr("Adicione o servidor RTMP e a chave fornecidos pela sua plataforma."), btn('channel-new', tr("Adicionar primeiro canal")));
  const syncFacebook = state.channels.some(c=>c.platform==='Facebook')
    ? btn('facebook-sync',authorizationText(language(),'Facebook','sync'),'secondary') : '';
  const syncReport = lastFacebookSync ? `<section class="panel" aria-label="${esc(authorizationText(language(),'Facebook','last'))}"><h2>${esc(authorizationText(language(),'Facebook','last'))}</h2><p>${esc(lastFacebookSync.summary)}</p>${lastFacebookSync.discovery ? `<p>${esc(lastFacebookSync.discovery)}</p>` : ''}</section>` : '';
  return heading(tr("Os seus canais"), tr("Um só estúdio. Os destinos que escolher."), btn('channel-new', tr("＋ Adicionar canal")) + syncFacebook + bulkDetailsButton()) +
    syncReport + toolbar + selectionBar + body + paginationBar(pageInfo, 'channels');
}
function playlists() {
 const byId = new Map(state.media.map(item => [item.id, item]));
 const durationLabel = playlist => {
   let total = 0;
   for (const id of playlist.mediaIds) {
     const duration = byId.get(id)?.duration;
     if (!(duration > 0)) return '—';
     total += duration;
   }
   return fmt(total);
 };
 const pageInfo=pageRows(state.playlists.filter(p=>p.name.toLowerCase().includes(query.toLowerCase())),'playlists'),list=pageInfo.rows;
  return heading(tr("Playlists"), tr("Organize a sequência dos vídeos e prepare transmissões contínuas."), btn('playlist-new', tr("＋ Criar playlist"))) +
  searchBar(tr("Pesquisar playlists")) + (list.length ? `<div class="playlist-grid">${list.map(p => `<article class="panel playlist-card"><div class="playlist-art">${p.mediaIds.slice(0, 3).map(mid => { const m = byId.get(mid); return `<div>${m ? thumb(m) : ''}</div>`; }).join('') || '<span>☷</span>'}</div><div class="playlist-info"><div><span class="badge">${p.quality}</span>${p.loop ? `<span class="badge loop">${tr("∞ Em repetição")}</span>` : ''}</div><h2>${esc(p.name)}</h2><p>${p.mediaIds.length} ${tr("vídeos ·")} ${durationLabel(p)}</p><div class="card-actions">${p.mediaIds.length?btn('playlist-live',tr('Transmitir'),'primary',p.id):''}${btn('playlist-rename',tr("Renomear"),'text-button',p.id)}${btn('playlist-edit', tr("Editar sequência"), 'secondary', p.id)}${btn('preview-playlist', tr("▷ Testar"), 'secondary', p.id,!p.mediaIds.length)}${btn('delete-playlist', tr("Remover"), 'text-button', p.id)}</div></div></article>`).join('')}</div>` : empty('☷', query?tr("Nenhuma playlist encontrada"):tr("Dê uma sequência ao seu conteúdo"), query?tr("Experimente outro nome."):tr("Crie playlists, ordene os vídeos e ative a repetição quando precisar."), query?'':btn('playlist-new', tr("Criar primeira playlist")))) + paginationBar(pageInfo,'playlists');
}
function schedules() {
  return heading(tr("Agendamento"), tr("Planeie o próximo direto no seu fuso horário."), btn('schedule-new', tr("+ Agendar transmissão")) + (state.schedules.length ? btn('clear-schedules', tr("Remover todos"), 'secondary') : '')) +
  `<div class="info-banner">${tr("◷ Mantenha o Streamland aberto e o computador ligado, sem suspensão.")} ${state.settings.operations?.persistSchedules?tr("Os agendamentos já ativados mantêm-se ativos ao reabrir."):tr("Ao reabrir, reative os agendamentos ou configure a sua manutenção em Definições.")} ${tr("Fuso:")} <strong>${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}</strong>.</div>` +
  (state.schedules.length ? `<section class="panel table-scroll"><table><thead><tr><th>${tr("Data e hora")}</th><th>${tr("Playlist / canais")}</th><th>${tr("Estado")}</th><th>${tr("Controlo")}</th></tr></thead><tbody>${state.schedules.toSorted((a,b) => a.at.localeCompare(b.at)).map(s => `<tr><td><strong>${date(s.at, s.timeZone)}</strong><small>${esc(s.timeZone || 'UTC')}</small></td><td>${esc(sourceName(s))}<small>${s.channelIds.map(id => esc(state.channels.find(c => c.id === id)?.name || '—')).join(', ')}</small></td><td>${status(s.status)}<small>${s.status === 'pending' ? s.armed ? tr("● Ativo") : tr("Pausado") : esc(s.error)}</small></td><td><div class="actions">${s.status === 'pending' ? btn('arm', s.armed ? tr("Pausar") : tr("Ativar"), 'secondary small', s.id) : ''}${['pending','missed','error'].includes(s.status)?btn('schedule-edit',tr("Editar"),'secondary small',s.id):''}${btn('delete-schedule', tr("Remover"), 'text-button', s.id)}</div></td></tr>`).join('')}</tbody></table></section>` : empty('◷', tr("Cada direto, à sua hora"), tr("Escolha uma playlist, os canais e a hora de início."), btn('schedule-new', tr("Criar agendamento"))));
}
function mediaOperationsPanel(){
 const operations=state.mediaOperations||[];if(!operations.length)return '';
 const phases={probing:tr("A analisar o original"),converting:tr("A converter"),importing:tr("A incorporar na biblioteca"),cancelling:tr("A cancelar")};
 return `<section class="panel conversion-panel"><h2>${tr("Conversões em curso")}</h2><p>${tr("O original é preservado. Cancelar remove apenas o resultado incompleto; a incorporação final na biblioteca precisa de terminar.")}</p>${operations.map(op=>`<div class="conversion-row"><div><strong>${esc(op.title)}</strong><small>${op.kind==='normalize'?tr("Normalização 720p"):tr("Conversão MP4")} · ${esc(phases[op.phase]||op.phase)} ${tr("· Início")} ${date(op.started)}</small></div>${op.canCancel?btn('cancel-conversion',tr("Cancelar"),'secondary small',op.mediaId):`<span class="badge">${esc(phases[op.phase]||op.phase)}</span>`}</div>`).join('')}</section>`;
}
let dismissedComponents = '';
const editions = [
  ['win32', 'Windows', 'https://antoniofradique.net/streamland-windows'],
  ['win32-portable', 'Windows Portable', 'https://antoniofradique.net/streamland-windows-portable'],
  ['darwin', 'macOS Universal', 'https://antoniofradique.net/streamland-mac'],
  ['linux', 'Linux x86-64', 'https://antoniofradique.net/streamland-linux']
];

async function showOtherVersions() {
  if (!state.edition) await refresh(false);
  const links = editions.filter(([id]) => id !== state.edition).map(([,label,url]) =>
    `<a href="${url}" target="_blank" rel="noopener noreferrer"><span dir="ltr">${label}</span><span aria-hidden="true">↗</span></a>`
  );
  dialog(tr('Outras versões'), `<div class="edition-links">${links.join('')}</div>`);
}

function componentAction() {
  const check=state.dependencyStatus;
  if(check?.status==='updating')return `<strong role="status">${tr('A atualizar o yt-dlp…')}</strong>`;
  if(check?.components.some(item=>item.name==='yt-dlp' && item.outdated)){
    return btn('update-ytdlp',tr('Atualizar o yt-dlp'),'primary','',check.status==='checking');
  }
  const update = state.updateStatus;
  if (update?.state === 'downloaded') {
    return `<a href="#settings" class="secondary">${tr('Pacote guardado em')} ${esc(update.package)}</a>`;
  }
  if (update?.state === 'downloading') return `<strong>${Number(update.progress)||0}%</strong>`;
  if (update?.release?.available && update.state !== 'error') {
    return btn('download-update',tr('Clique para atualizar o Streamland')+' '+esc(update.release.version));
  }
  return `<span>${tr('Estes componentes são atualizados com o instalador do Streamland.')}</span>`;
}
function componentList(items) {
  return items.map(item => {
    const next = item.unavailable ? tr('Não foi possível verificar') : item.latest;
    return `<li><strong>${esc(item.name)}</strong> <bdi>${esc(item.current || '—')} → ${esc(next)}</bdi></li>`;
  }).join('');
}
function updateComponentNotice() {
  const banner = $('#component-notice');
  if (!banner) return;
  const items = state.dependencyStatus?.components.filter(item=>item.outdated) || [];
  const key = JSON.stringify(items);
  banner.hidden = !items.length || key === dismissedComponents;
  if (banner.hidden) return;
  const content = `<strong>${tr('Há componentes desatualizados.')}</strong>
    <ul>${componentList(items)}</ul><div class="actions">${componentAction()}${btn('dismiss-components',tr('Mais tarde'),'secondary')}</div>`;
  if (banner.dataset.rendered !== content) {
    banner.innerHTML = content;
    banner.dataset.rendered = content;
  }
}
function componentPanel() {
  const check = state.dependencyStatus;
  if (!check || check.status === 'idle') return '';
  const outdated = check.components.some(item=>item.outdated);
  return `<section id="component-settings" class="panel tool-card">
    <h2>${tr('Componentes do Streamland')}</h2>
    <p>${tr('Componentes incluídos verificados ao abrir a aplicação.')}</p>
    <small>${tr('Versão instalada')} → ${tr('Versão publicada')}</small>
    <ul>${componentList(check.components)}</ul>
    <div class="actions">${btn('check-components',tr('Verificar componentes'),'secondary')}
    ${check.status==='checking'?tr('A verificar versões…'):outdated?componentAction():''}</div>
  </section>`;
}
function transmissionDiagnostics() {
  const count = test => state.media.filter(test).length;
  const configured = state.channels.filter(c => c.hasKey || c.autoDestination).length;
  const failed = count(m => m.linkStatus === 'error');
  const pending = count(m => ['queued','saved'].includes(m.linkStatus));
  const jobs = state.jobs.filter(job => !job.preview);
  const retrying = jobs.filter(j => j.status === 'retrying').length;
  const paused = jobs.filter(j => j.status === 'paused' && j.pauseReason === 'network').length;
  const last = jobs.findLast(j => j.ended);
  const missing = ['ffmpeg','ffprobe'].filter(name => !health?.tools?.[name]?.available);
  const metric = (page, label, value, warning = false) =>
    `<a href="#${page}" class="diagnostic-metric${warning?' pending':''}"><span>${esc(label)}</span><strong>${esc(value)}</strong></a>`;
  let advice = '';
  if (last?.status === 'error') {
    const error = last.error || '';
    if (/token|chave|permiss|autoriz|unauthori[sz]ed|stream key|forbidden|\b(401|403)\b/i.test(error) && !/origem|source|vídeo/i.test(error)) {
      advice = tr('Reveja as permissões e a chave do canal.');
    } else if (/origem|vídeo|source|decod|invalid data|input file/i.test(error)) {
      advice = tr('Teste o vídeo original na biblioteca.');
    } else if (/network|broken pipe|timed? out|connection|ligaç|rede/i.test(error)) {
      advice = tr('Verifique a rede e o endereço do servidor.');
    }
  }
  return `<section class="panel diagnostics">
    <div class="panel-title"><h2>${tr('Diagnóstico da transmissão')}</h2>${btn('reconnect',tr('Verificar agora'),'secondary')}</div>
    <div class="diagnostic-grid">
      ${metric('settings',tr('Motor de transmissão'),!health?'…':missing.length?'⚠ '+missing.join(', '):'✓ FFmpeg / FFprobe',Boolean(health && missing.length))}
      ${metric('channels',tr('Canais configurados'),configured+' / '+state.channels.length,!configured)}
      ${metric('media',tr('Vídeos locais'),count(m => !m.source))}
      ${metric('media',tr('Ligações com erro'),failed,failed>0)}
      ${pending?metric('media',tr('Ligações por verificar'),pending):''}
      ${retrying?metric('live',tr('Em recuperação'),retrying,true):''}
      ${paused?metric('live',tr('Pausas por falha de ligação'),paused,true):''}
    </div>
    ${advice?`<p><a href="#live">${tr('Última sessão')} · ${esc(last.channelName)}</a> — ${esc(advice)}</p>`:''}
  </section>`;
}
function tools() {
  return heading(tr("Ferramentas de vídeo"), tr("Prepare ficheiros consistentes para uma transmissão estável.")) + transmissionDiagnostics() + `<div class="tool-grid"><section class="panel tool-card"><div class="tool-icon">◇</div><h2>${tr("Normalizar para transmissão")}</h2><p>${tr("Cria uma nova cópia em MP4, 720p, 30 fps, H.264 e áudio AAC estéreo. Use estas cópias para combinar vídeos com formatos diferentes na mesma playlist.")}</p><label>${tr("Vídeo original")}<select id="normalize-select">${state.media.filter(m=>!m.source).map(m => `<option value="${m.id}">${esc(m.title)}</option>`).join('')}</select></label>${btn('normalize', tr("Criar cópia normalizada"),'primary','',!state.media.some(m=>!m.source))}<small>${tr("O original é preservado. A conversão pode demorar vários minutos.")}</small></section><section class="panel tool-card"><div class="tool-icon">▷</div><h2>${tr("Teste local de transmissão")}</h2><p>${tr('O teste reproduz até 8 segundos. Se a playlist incluir vídeos por ligação, o excerto fica em memória. Nas playlists só com ficheiros locais, o excerto é guardado no disco.')}</p><label>${tr("Playlist")}<select id="preview-select">${state.playlists.filter(p=>p.mediaIds.length).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>${btn('tool-preview', tr("Executar teste local"), 'secondary','',!state.playlists.some(p=>p.mediaIds.length))}<small>${tr("Sem ligação aos seus canais. O teste aparece no monitor.")}</small></section></div>` + mediaOperationsPanel() + downloadsPanel(state,health,esc,date,btn,{query:downloadsQuery,...paging.downloads});
}
function history() {
 const filtered=filterHistory(state.history,filters.history),pageInfo=pageRows(filtered,'history'),rows=pageInfo.rows;
 return heading(tr("Histórico de atividade"),tr("Cada transmissão e cada vídeo, com os seus tempos e resultados."),`<a class="button secondary" href="/api/history.csv" download>${tr("Exportar CSV")}</a>`+btn('clear-history',tr("Limpar histórico"),'secondary'))+
 `<section class="panel">${filterToolbar(filters.history)}<div class="results-count">${filtered.length} ${tr("registos")}</div>${rows.length?`<div class="table-scroll"><table><thead><tr><th>${tr("Tipo / plataforma")}</th><th>${tr("Vídeo / programa")}</th><th>${tr("Canal")}</th><th>${tr("Início / fim")}</th><th>${tr("Resultado")}</th><th>${tr("Detalhes")}</th></tr></thead><tbody>${rows.map(r=>`<tr><td><span class="badge">${r.kind==='schedule'?tr("Agendamento"):r.kind==='video'?tr("Vídeo"):r.result?tr("Transmissão"):tr('Evento')}</span><small>${esc(tr(r.platform||''))}</small></td><td><strong>${esc(r.video||r.playlist||r.message)}</strong><small>${r.sequence?tr("Posição ")+r.sequence+tr(" · Ciclo ")+r.cycle:''}</small></td><td>${esc(r.channel||'—')}</td><td class="nowrap">${date(r.started||r.time)}<small>${date(r.ended)}</small></td><td>${r.result?status(r.result):esc(r.level)}<small>${r.elapsed!==undefined?fmt(r.elapsed):''}</small></td><td class="log-detail">${esc(r.detail||r.message)}</td></tr>`).join('')}</tbody></table></div>`:empty(icon('history'),tr("Nenhum registo neste filtro"),tr("Altere o período ou a pesquisa para consultar mais atividade."))}</section>` + paginationBar(pageInfo,'history');
}
function settings() {
  return heading(tr("Definições"), tr("O motor e os dados do seu estúdio local.")) + migrationSettings() + `<div class="tool-grid"><section class="panel tool-card"><h2>${tr("Motor de transmissão")}</h2><p>${tr("Deixe os campos vazios para utilizar o FFmpeg, FFprobe e yt-dlp incluídos na aplicação. Não é necessário instalá-los.")}</p><form id="settings-form"><label>${tr("Caminho do FFmpeg")}<input name="ffmpeg" value="${esc(state.settings.ffmpeg)}" placeholder="${tr("Detetar automaticamente")}"></label><label>${tr("Caminho do FFprobe")}<input name="ffprobe" value="${esc(state.settings.ffprobe)}" placeholder="${tr("Detetar automaticamente")}"></label><label>${tr("Caminho do yt-dlp")}<input name="ytdlp" value="${esc(state.settings.ytdlp||'')}" placeholder="${tr("Detetar automaticamente")}"></label><button class="primary">${tr("Guardar definições")}</button></form><div class="tool-health">${['ffmpeg', 'ffprobe','ytdlp'].map(k => `<div><span class="dot ${health?.tools[k]?.available ? '' : 'offline'}"></span><strong>${k}</strong><small>${esc(health?.tools[k]?.version || health?.tools[k]?.error || tr("A verificar…"))}</small></div>`).join('')}</div></section><section class="panel tool-card"><h2>${tr("Dados e privacidade")}</h2><p>${tr("A exportação simples omite as chaves. A cópia completa inclui-as protegidas por palavra-passe.")}</p><dl><dt>${tr("Proteção das chaves")}</dt><dd>${esc(health?.secureStorage || tr("A verificar…"))}</dd><dt>${tr("Pasta de dados")}</dt><dd class="mono">${esc(health?.dataDirectory || '')}</dd><dt>${tr("Versão")}</dt><dd>Streamland ${esc(health?.version || tr("A verificar…"))}</dd></dl><div class="actions"><a class="button secondary" href="/api/export" download>${tr("Exportar projeto sem chaves")}</a>${btn('import-project', tr("Importar projeto"), 'secondary')}</div><h2>${tr("Cópia de segurança completa")}</h2><p>${tr("Exporte e restaure projetos, definições ou tudo, incluindo chaves e palavras-passe, num ficheiro protegido por palavra-passe. O restauro substitui os dados da categoria escolhida e mantém os identificadores, sem duplicar conteúdos. Os vídeos não são incluídos.")}</p><div class="actions">${btn('backup-export',tr("Exportar cópia de segurança"),'secondary')}${btn('backup-restore',tr("Restaurar cópia de segurança"),'secondary')}</div><small>${tr("A importação simples acrescenta conteúdos e não inclui chaves. Para recuperar tudo sem duplicados, utilize Restaurar cópia de segurança.")}</small></section></div>` + `<section class="panel tool-card"><h2>${tr("Banners e imagem")}</h2><p>${tr("Dois textos rolantes com emojis e uma imagem sobreposta, sem alterar os vídeos originais.")}</p>${btn('overlays',tr("Configurar sobreposições"),'secondary')}</section>` + advancedSettings(state,health,esc,date) + componentPanel() + updatePanel(state,esc);
}
function interfacePreferences(){return {language:language(),layout:mediaLayout,compact:$('html').dataset.compactNav==='true'};}
function downloadJson(value,name){const url=URL.createObjectURL(new Blob([JSON.stringify(value)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function dialog(title, content, onSubmit, options = {}) {
  const generation=++dialogGeneration, el=$('#dialog');
  $('#dialog-content').innerHTML=`<div class="dialog-head"><h2 id="dialog-title">${esc(title)}</h2><button type="button" class="close" aria-label="${tr("Fechar")}">×</button></div><form id="modal-form">${content}<div class="form-error" role="alert" tabindex="-1" hidden></div><p class="form-progress" role="status" hidden>${tr("A concluir a operação. Fechar esta janela não cancela a operação.")}</p>${onSubmit?`<div class="dialog-actions"><button type="button" class="secondary cancel">${tr("Cancelar")}</button><button class="primary">${esc(options.submit||tr("Guardar"))}</button></div>`:''}</form>`;
  $('.close',el).onclick=()=>el.close();$('.cancel',el)?.addEventListener('click',()=>el.close());
  $('#modal-form').onsubmit=event=>event.preventDefault();
  if(onSubmit){
    const form=$('#modal-form');let submitting=false;
    form.onsubmit=async event=>{
      event.preventDefault();if(submitting)return;submitting=true;form.dataset.submitting='true';
      const values=new FormData(form),controls=[...form.elements].map(control=>[control,control.disabled]);
      for(const [control] of controls)control.disabled=true;
      const progress=$('.form-progress',form),box=$('.form-error',form);progress.hidden=false;box.hidden=true;
      modalSubmissions++;
      try{
        await onSubmit(values);
        if(dialogGeneration===generation&&el.open)el.close();
        await refresh(!el.open);
      }catch(error){
        if(dialogGeneration===generation&&el.open){box.textContent=tr(error.message);box.hidden=false;box.focus?.();}else toast(error.message,true);
        // Imports may have committed valid files before reporting another file's error.
        await refresh(false).catch(()=>{});
      }finally{modalSubmissions--;for(const [control,disabled] of controls)control.disabled=disabled;progress.hidden=true;submitting=false;delete form.dataset.submitting;}
    };
  }
  if(!el.open)el.showModal();
}

function overlaysForm(){
 const previous=structuredClone(state.settings.overlays||{}),savedImage=previous.image?.asset?'/api/overlays/'+previous.image.asset:'';let generation=0;
 dialog(tr('Banners e imagem'),overlayEditor(previous,esc),async form=>{
  const config=overlayValues(form,previous);
  for(const k of ['top','bottom'])if(config[k].enabled)config[k].data=await renderBanner(config[k]);
  const file=form.get('overlayImage');if(file?.size)config.image.data=await imageData(file);
  await api('/api/settings',{overlays:config},'PUT');toast(tr('Sobreposições guardadas. Aplicam-se às próximas emissões.'));
 },{submit:tr('Guardar sobreposições')});
 const form=$('#modal-form');
 const update=async()=>{
  const request=++generation,values=new FormData(form),config=overlayValues(values,previous),file=values.get('overlayImage');
  let selectedImage=savedImage;
  if(file?.size)try{selectedImage=await imageData(file);}catch(error){if(request===generation&&form.isConnected)toast(error.message,true);return;}
  if(request!==generation||!form.isConnected)return;
  const preview=$('[data-overlay-preview]',form);preview.innerHTML=overlayPreview(config,selectedImage,esc);styleOverlayPreview(preview,config);
 };
 form.addEventListener('input',update);form.addEventListener('change',update);update();
}

function groupChannelPicker() {
  if (!state.channels.length) return '';
  const groups = new Map(state.channelGroups.map(group => [group.id,group.name]));
  const rows = state.channels.map(channel => {
    const group = groups.get(channel.groupId) || tr('Sem grupo');
    return `<label class="group-pick-row"><input type="checkbox" name="channelIds" value="${esc(channel.id)}" ${selectedChannelIds.has(channel.id) ? 'checked' : ''}><span><strong>${esc(channel.name)}</strong><small>${esc(channel.platform)} · ${esc(group)}</small></span></label>`;
  }).join('');
  return `<fieldset class="group-channel-picker"><legend>${tr('Canais')}</legend>
    <input type="search" data-group-search aria-label="${tr('Pesquisar canais')}" placeholder="${tr('Pesquisar canais')}">
    <label class="group-pick-row group-pick-all"><input type="checkbox" data-group-all>${tr('Selecionar todos os visíveis')}</label>
    <div class="group-pick-list">${rows}</div><p data-group-no-match hidden>${tr('Nenhum canal encontrado')}</p></fieldset>`;
}
function setupGroupPicker() {
  const picker = $('.group-channel-picker', $('#modal-form'));
  if (!picker) return;
  const options = [...picker.querySelectorAll('[name="channelIds"]')];
  const search = $('[data-group-search]',picker), all = $('[data-group-all]',picker);
  function sync() {
    const term = search.value.trim().toLocaleLowerCase(localeTag());
    let visible = 0, selected = 0;
    for (const option of options) {
      const row = option.closest('label');
      row.hidden = !row.textContent.toLocaleLowerCase(localeTag()).includes(term);
      if (!row.hidden) { visible++; if (option.checked) selected++; }
    }
    all.checked = visible > 0 && visible === selected;
    all.indeterminate = selected > 0 && selected < visible;
    all.disabled = !visible;
    $('[data-group-no-match]',picker).hidden = visible > 0;
  }
  search.addEventListener('input',sync);
  picker.addEventListener('change',event=>{
    if (event.target === all) for (const option of options) {
      if (!option.closest('label').hidden) option.checked = all.checked;
    }
    sync();
  });
  sync();
}
function addChannelsToGroup() {
  const groups = state.channelGroups;
  if (!groups.length) return;
  const target = groups.some(g=>g.id===channelGroupFilter) ? channelGroupFilter : groups[0].id;
  const options = groups.map(g=>`<option value="${esc(g.id)}" ${g.id===target?'selected':''}>${esc(g.name)}</option>`).join('');
  dialog(tr('Adicionar canais ao grupo'), `<label>${tr('Grupo de canais')}<select name="groupId">${options}</select></label>${groupChannelPicker()}`, async form => {
    const channelIds = form.getAll('channelIds');
    if (!channelIds.length) throw Error(tr('Escolha pelo menos um destino.'));
    await api('/api/channel-group-memberships',{groupId:form.get('groupId'),channelIds},'PUT');
    selectedChannelIds.clear();
    persistChannelSelection();
    toast(tr('Grupo guardado.'));
  });
  setupGroupPicker();
}
function groupNameForm(group) {
  const title = group ? tr('Mudar o nome do grupo') : tr('Criar grupo');
  dialog(title, `<label>${tr('Nome do grupo')}<input name="name" maxlength="100" required autofocus value="${esc(group?.name)}"></label>${group ? '' : groupChannelPicker()}`, async form => {
    const url = group ? '/api/channel-groups/' + encodeURIComponent(group.id) : '/api/channel-groups';
    const data = {name:form.get('name').trim()};
    if (!group) data.channelIds = form.getAll('channelIds');
    await api(url, data, group ? 'PATCH' : 'POST');
    if (!group) { selectedChannelIds.clear(); persistChannelSelection(); }
    toast(tr('Grupo guardado.'));
  });
  if (!group) setupGroupPicker();
}
function deleteGroupForm(group) {
  dialog(tr('Eliminar grupo'), `<p><strong>${esc(group.name)}</strong></p><p>${tr('Os canais deste grupo ficarão em «Sem grupo».')}</p>`, async () => {
    await api('/api/channel-groups/' + encodeURIComponent(group.id), {}, 'DELETE');
    if (channelGroupFilter === group.id) channelGroupFilter = '*';
    toast(tr('Grupo eliminado.'));
  }, {submit:tr('Eliminar grupo')});
}
function groupMoveForm(channelId) {
  const channel = state.channels.find(c => c.id === channelId);
  if (!channel) throw Error(uiText('This channel is no longer available. Refresh the page.','Este canal já não está disponível. Atualize a página.'));
  dialog(tr('Mover para grupo'), `<strong>${esc(channel.name)}</strong><label>${tr('Grupo de canais')}<select name="groupId" autofocus>${groupOptions(state.channelGroups || [])}</select></label>`, async form => {
    await api('/api/channels/' + encodeURIComponent(channel.id) + '/group', {groupId:form.get('groupId')}, 'PUT');
    toast(tr('Canal movido.'));
  });
  $('#modal-form').elements.namedItem('groupId').value = channel.groupId || '';
}
function channelStreamSetup(channelId) {
  const channel = state.channels.find(c => c.id === channelId);
  if (!channel || channel.hasKey) throw Error(tr('O destino mudou. Atualize a lista.'));
  const dashboard = channel.producerUrl || destinations[channel.platform][0];
  dialog(tr('Configurar transmissão') + ' · ' + channel.name, `<p>${esc(platformInstructions(channel.platform,language()))}</p>
    <a class="button secondary" href="${esc(dashboard)}" target="_blank" rel="noopener noreferrer">${tr('Painel do produtor')}</a>
    <p>${esc(tr(streamKeyStatus(channel)))}</p>
    <label>${tr('Servidor RTMP / RTMPS')}<input name="url" value="${esc(channel.url)}" placeholder="rtmps://…" required maxlength="1000" spellcheck="false" dir="ltr"></label>
    <label>${tr('Chave de transmissão')}<input name="key" type="password" autocomplete="new-password" required maxlength="1000" spellcheck="false" dir="ltr"></label>
    <button type="button" class="secondary small secret-toggle" data-secret="key" aria-pressed="false">${tr('Mostrar chave introduzida')}</button>`, async form => {
      await api('/api/channels/' + encodeURIComponent(channel.id) + '/stream-credentials', {
        platform:channel.platform, url:form.get('url'), key:form.get('key')
      }, 'PUT');
      toast(tr('◆ Chave guardada e protegida'));
    });
}
function channelForm(channelId, initialPlatform) {
  const existing=state.channels.find(c => c.id === channelId);
  if(channelId&&!existing)throw Error(uiText('This channel is no longer available. Refresh the page.','Este canal já não está disponível. Atualize a página.'));
  const c = existing || {platform:initialPlatform};
  const groups = state.channelGroups || [];
  const selectedGroup = existing ? (c.groupId || '') : (page === 'channels' && groups.some(g => g.id === channelGroupFilter) ? channelGroupFilter : '');
  const groupField = groups.length ? `<label>${tr('Grupo de canais')}<select name="groupId">${groupOptions(groups)}</select></label>` : '';
  dialog(c.id ? tr("Editar canal") : tr("Adicionar canal"), `<label>${tr("Nome do canal")}<input name="name" value="${esc(c.name)}" maxlength="100" required placeholder="${tr("O meu canal de música")}"></label><fieldset class="channel-platforms" data-no-help><legend>${tr("Plataforma")}</legend><div class="channel-platform-grid">${['YouTube','Facebook','Twitch','Instagram','TikTok','LinkedIn','Restream','Amazon Live','Personalizado'].map(p => `<label><input type="radio" name="platform" value="${esc(p)}" ${p === (c.platform || 'YouTube') ? 'checked' : ''}><span>${esc(tr(p))}</span></label>`).join('')}</div></fieldset><div data-channel-login data-no-help></div><input type="hidden" name="loginState"><input type="hidden" name="accountId"><label>${tr("Servidor RTMP / RTMPS")}<input name="url" value="${esc(c.url)}" placeholder="rtmps://servidor/app" required></label><label>${tr("Chave de transmissão")}<input name="key" type="password" autocomplete="new-password" ${c.hasKey ? '' : 'required'} placeholder="${c.hasKey ? tr("Deixe vazio para manter a chave atual") : tr("Cole a chave fornecida pela plataforma")}"></label><button type="button" class="secondary small secret-toggle" data-secret="key" aria-pressed="false">${tr("Mostrar chave introduzida")}</button><label>${tr("Ligação pública do canal (opcional)")}<input name="channelUrl" type="url" value="${esc(c.channelUrl)}" placeholder="https://..."></label><label>${tr("Painel do produtor (opcional)")}<input name="producerUrl" type="url" value="${esc(c.producerUrl)}" placeholder="https://..."></label>${groupField}<label class="check"><input type="checkbox" name="autoRestart" ${c.autoRestart?'checked':''}> ${tr("Repetir automaticamente o conteúdo neste canal")}</label><p class="form-hint">${tr("Guardar um canal não inicia uma transmissão.")}</p>`, async form => {
    if (existing && form.get('groupId') === selectedGroup) form.delete('groupId');
    await api(c.id ? `/api/channels/${c.id}` : '/api/channels', {...Object.fromEntries(form),autoRestart:form.has('autoRestart')}, c.id ? 'PUT' : 'POST'); toast(tr("Canal guardado.")); });
  const form = $('#modal-form');
  if (form.isConnected) {
    const groupSelect = form.elements.namedItem('groupId');
    if (groupSelect) groupSelect.value = selectedGroup;
    setupChannelLogin(form, c, api, async (message,counts,firstChannelId,discovery) => {
      form.closest('dialog')?.close();
      await refresh(false);
      channelToReveal = state.channels.find(channel => channel.id === firstChannelId);
      if (channelToReveal?.platform === 'Facebook') lastFacebookSync = {summary:message, discovery};
      if (page === 'channels') draw(); else navigate('channels');
      toast(message,Boolean(counts.failed || counts.partial || counts.needsAuthorization));
    });
  }
}
function playlistForm(playlistId) {
  let mediaSearch='',selectedMediaId='';
  const old = state.playlists.find(p => p.id === playlistId);
  if(playlistId&&!old)throw Error(tr('Playlist indisponível.'));
  const mediaById = new Map(state.media.map(m => [m.id, m]));
  const library = [...mediaById.values()];
  const searchTitles = new Map(library.map(m => [m.id, m.title.toLocaleLowerCase('pt-PT')]));
  const localIds = library.filter(m => !m.source).map(m => m.id);
  const linkIds = library.filter(m => m.source || m.downloadUrl).map(m => m.id);
  const batches = new Map([
    [':local', {name:tr('Todos os vídeos locais'), ids:localIds}],
    [':library', {name:tr('Toda a biblioteca'), ids:[...mediaById.keys()]}],
    ['', {name:uiText('All saved links','Todas as ligações guardadas'), ids:linkIds}]
  ]);
  for (const group of state.videoGroups || []) {
    const key = group.id.startsWith(':') ? ':' + group.id : group.id;
    batches.set(key, {name:group.name, ids:group.mediaIds.filter(id => mediaById.has(id))});
  }
  let batchChoice = localIds.length ? ':local' : '';
  let draft = old ? structuredClone(old) : { name: '', mediaIds: [], loop: false, quality: '720p' };
  function render() {
    dialog(old ? tr("Editar playlist") : tr("Nova playlist"), `<label>${tr("Nome")}<input name="name" value="${esc(draft.name)}" placeholder="${tr("A minha programação")}" required maxlength="100"></label><div class="form-row"><label>${tr("Qualidade")}<select name="quality"><option ${draft.quality === '720p' ? 'selected' : ''}>720p</option><option ${draft.quality === '1080p' ? 'selected' : ''}>1080p</option></select></label><label class="check"><input type="checkbox" name="loop" ${draft.loop ? 'checked' : ''}> ${tr("Repetir playlist")}</label></div><div class="sequence-label"><strong>${tr("Sequência de reprodução")}</strong><span>${draft.mediaIds.length} ${tr("vídeos")}</span></div><div class="sequence">${draft.mediaIds.map((mid, i) => `<div draggable="true" data-sequence-index="${i}"><span class="sequence-number">${String(i+1).padStart(2,'0')}</span><span class="sequence-name">${esc(mediaById.get(mid)?.title)}</span><button type="button" class="icon-button" data-move="${i}" data-dir="-1" aria-label="${tr("Subir vídeo")}" ${i === 0 ? 'disabled' : ''}>↑</button><button type="button" class="icon-button" data-move="${i}" data-dir="1" aria-label="${tr("Descer vídeo")}" ${i === draft.mediaIds.length-1 ? 'disabled' : ''}>↓</button><button type="button" class="icon-button" data-remove="${i}" aria-label="${tr("Retirar vídeo")}">×</button></div>`).join('') || `<p class="muted">${tr("Adicione vídeos à sequência.")}</p>`}</div><div class="form-row add-row"><label>${uiText('Add videos in bulk','Adicionar vídeos em massa')}<select id="playlist-group">${[...batches].map(([key, batch]) => `<option value="${esc(key)}" ${batch.ids.length ? '' : 'disabled'}>${esc(batch.name)} (${batch.ids.length})</option>`).join('')}</select></label><button type="button" class="secondary" id="playlist-group-add">${uiText('Add to sequence','Adicionar à sequência')}</button></div><label>${tr("Pesquisar vídeos")}<input id="playlist-media-search" type="search" value="${esc(mediaSearch)}" placeholder="${tr("Nome do vídeo")}"></label><div class="form-row add-row"><select id="add-media" aria-label="${tr("Vídeo a adicionar")}">${state.media.map(m => `<option value="${m.id}" ${m.id===selectedMediaId?'selected':''}>${esc(m.title)} · ${mediaDuration(m)}</option>`).join('')}</select><button type="button" class="secondary" id="add-media-button" ${state.media.length ? '' : 'disabled'}>${tr("＋ Adicionar")}</button></div><p class="form-hint">${tr("Pode adicionar o mesmo vídeo várias vezes. Vídeos com formatos diferentes devem ser normalizados em Ferramentas.")}</p>`, async form => { draft.name = form.get('name'); draft.quality = form.get('quality'); draft.loop = form.has('loop'); await api(old ? `/api/playlists/${old.id}` : '/api/playlists', draft, old ? 'PUT' : 'POST'); toast(tr("Playlist guardada.")); });
    const filterMedia=()=>{mediaSearch=$('#playlist-media-search').value;const term=mediaSearch.toLocaleLowerCase('pt-PT');
      const matches=term ? library.filter(m=>searchTitles.get(m.id).includes(term)) : library;
      const previous=$('#add-media').value||selectedMediaId;$('#add-media').innerHTML=matches.map(m=>`<option value="${m.id}">${esc(m.title)} · ${mediaDuration(m)}</option>`).join('');selectedMediaId=matches.some(m=>m.id===previous)?previous:matches[0]?.id||'';$('#add-media').value=selectedMediaId;$('#add-media-button').disabled=!matches.length;};
    $('#playlist-media-search').oninput=filterMedia;filterMedia();
    const form=$('#modal-form');let dragged=null;
    $('#dialog').querySelectorAll('[data-sequence-index]').forEach(row=>{
      row.addEventListener('dragstart',event=>{if(form.dataset.submitting==='true'){event.preventDefault();return;}dragged=Number(row.dataset.sequenceIndex);event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',String(dragged));});
      row.addEventListener('dragover',event=>event.preventDefault());
      row.addEventListener('drop',event=>{event.preventDefault();if(dragged===null||form.dataset.submitting==='true')return;capture();const [mid]=draft.mediaIds.splice(dragged,1);draft.mediaIds.splice(Number(row.dataset.sequenceIndex),0,mid);render();});
    });
    const capture = () => { selectedMediaId=$('#add-media').value;const f = new FormData($('#modal-form')); draft.name = f.get('name'); draft.quality = f.get('quality'); draft.loop = f.has('loop'); };
    const groupPick=$('#playlist-group'), groupAdd=$('#playlist-group-add');
    groupPick.value=batchChoice;
    const bulkIds = () => batches.get(groupPick.value)?.ids || [];
    const updateBatch=()=>{batchChoice=groupPick.value;groupAdd.disabled=!bulkIds().length;};
    groupPick.onchange=updateBatch;updateBatch();
    groupAdd.onclick = () => {
      capture();
      draft.mediaIds = draft.mediaIds.concat(bulkIds());
      render();
    };
    $('#add-media-button').onclick = () => { capture(); if ($('#add-media').value) draft.mediaIds.push($('#add-media').value); render(); };
    $('#dialog').querySelectorAll('[data-move]').forEach(b => { b.onclick = () => { capture(); const i = Number(b.dataset.move), j = i + Number(b.dataset.dir); [draft.mediaIds[i], draft.mediaIds[j]] = [draft.mediaIds[j], draft.mediaIds[i]]; render(); }; });
    $('#dialog').querySelectorAll('[data-remove]').forEach(b => { b.onclick = () => { capture(); draft.mediaIds.splice(Number(b.dataset.remove), 1); render(); }; });
  }
  render();
}
function recordedDestinations(schedule, previous, planChannelId) {
  const groups = new Map();
  for (const channel of state.channels) {
    if (planChannelId && channel.id !== planChannelId) continue;
    if (!groups.has(channel.platform)) groups.set(channel.platform, []);
    groups.get(channel.platform).push(channel);
  }
  if (!groups.size) return '<p>'+tr('Adicione pelo menos um canal antes de transmitir.')+'</p>';
  return [...groups].map(([platform,channels]) => {
    const rows = channels.map(channel => {
      const busy = !schedule && state.jobs.some(job=>job.channelId===channel.id && active(job));
      const ready = channel.hasKey || channel.autoDestination;
      const reason = busy ? tr('Em utilização') : !ready ? tr(streamKeyStatus(channel)) : '';
      const disabled = busy || (!ready && !(planChannelId && !schedule));
      const checked = previous?.channelIds?.includes(channel.id) && !disabled;
      return `<label class="destination"><input type="checkbox" name="channelIds" value="${esc(channel.id)}" ${checked?'checked':''} ${disabled?'disabled':''}><span><strong>${esc(channel.name)}</strong>${reason?`<small>${esc(reason)}</small>`:''}</span></label>`;
    }).join('');
    const open = groups.size===1 || channels.some(channel=>previous?.channelIds?.includes(channel.id));
    return `<details class="recorded-platform" ${open?'open':''}><summary>${esc(tr(platform))} (${channels.length})</summary><div class="destination-list">${rows}</div></details>`;
  }).join('');
}
function youtubeSourceNotice() {
  return `<p id="youtube-source-notice" class="youtube-source-notice" role="note">${esc(tr("O Streamland verifica o áudio e o vídeo de cada link do YouTube. Se o YouTube recusar a leitura, a ligação fica guardada no projeto para nova verificação. Para transmitir sem guardar vídeos no disco, mantenha a cópia local desativada."))}</p>`;
}
function liveForm(schedule = false, scheduleId = null, mode = null, selectedMediaId = null, planChannelId = null) {
  if(scheduleId&&!state.schedules.some(item=>item.id===scheduleId))throw Error(uiText('This schedule is no longer available. Refresh the page.','Este agendamento já não está disponível. Atualize a página.'));
  if(planChannelId&&!state.channels.some(item=>item.id===planChannelId))throw Error(uiText('This channel is no longer available. Refresh the page.','Este canal já não está disponível. Atualize a página.'));
  if(selectedMediaId&&mode==='video'&&!state.media.some(item=>item.id===selectedMediaId))throw Error(uiText('This video is no longer available. Refresh the page.','Este vídeo já não está disponível. Atualize a página.'));
  if(selectedMediaId&&mode==='playlist'){const playlist=state.playlists.find(item=>item.id===selectedMediaId);if(!playlist)throw Error(tr('Playlist indisponível.'));if(!playlist.mediaIds.length)throw Error(uiText('This playlist is empty. Add a video before preparing a broadcast.','Esta playlist está vazia. Adicione um vídeo antes de preparar a transmissão.'));}
  const previous = planChannelId ? {...state.channelPlans?.[planChannelId],channelIds:[planChannelId]} : state.schedules.find(s=>s.id===scheduleId); const zone=previous?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const allowLinks = !schedule && !planChannelId;
  if (!allowLinks && !state.media.length) { toast(tr("Importe primeiro um vídeo."),true);navigate('media');return; }
  const sourceMode=previous?.mediaId?'video':previous?.playlistId?'playlist':mode||(state.playlists.some(p=>p.mediaIds.length)?'playlist':state.media.length?'video':'links');
  const soon = new Date(Date.now() + 3600000); const localDate = utcToLocal(previous?.at || soon.toISOString(),zone);
  dialog(schedule ? tr("Agendar transmissão") : planChannelId?tr("Preparar canal"):tr("Preparar transmissão"), `<div class="form-row"><label>${tr("Conteúdo")}<select id="source-mode" name="sourceMode"><option value="video" ${sourceMode==='video'?'selected':''}>${tr("Vídeo único")}</option><option value="playlist" ${sourceMode==='playlist'?'selected':''}>${tr("Playlist")}</option>${allowLinks?`<option value="links" ${sourceMode==='links'?'selected':''}>${tr("Transmitir por links")}</option>`:''}</select></label><label>${tr("Qualidade do vídeo")}<select name="quality"><option value="720p">720p</option><option value="1080p" ${previous?.quality==='1080p'?'selected':''}>1080p</option></select></label></div><label id="source-search-label">${tr("Pesquisar conteúdo")}<input id="source-search" type="search" placeholder="${tr("Nome do vídeo ou playlist")}"></label><label id="source-video">${tr("Vídeo")}<select name="mediaId">${state.media.map(m=>`<option value="${m.id}" ${m.id===(previous?.mediaId||selectedMediaId)?'selected':''}>${esc(m.title)} · ${mediaDuration(m)}</option>`).join('')}</select></label><label id="source-playlist">${tr("Playlist")}<select name="playlistId">${state.playlists.filter(p => p.mediaIds.length).map(p => `<option value="${p.id}" ${p.id===(previous?.playlistId||(mode==='playlist'?selectedMediaId:null))?'selected':''}>${esc(p.name)} · ${p.mediaIds.length} ${tr("vídeos")}</option>`).join('')}</select></label>${allowLinks?`<label id="source-links">${tr("Cole uma ligação por linha, pela ordem de transmissão.")}<textarea name="urls" rows="6" spellcheck="false" aria-describedby="youtube-source-notice"></textarea></label>`:''}${youtubeSourceNotice()}<label>${tr("Destinos")}</label>${recordedDestinations(schedule, previous, planChannelId)}<button type="button" class="secondary small" data-action="bulk-selected">${tr('Aplicar a vários canais')}</button><div id="platform-notes"></div>${schedule ? `<label>${tr("Fuso horário")}<input name="timeZone" list="time-zone-list" value="${esc(zone)}" required><datalist id="time-zone-list">${[...new Set([zone,'UTC',...Intl.supportedValuesOf('timeZone')])].map(z=>`<option value="${esc(z)}"></option>`).join('')}</datalist></label><label>${tr("Data e hora no fuso escolhido")}<input type="datetime-local" name="at" value="${localDate}" required></label><label>${tr("Se a hora se repetir na mudança de horário")}<select name="disambiguation"><option value="reject">${tr("Avisar antes de guardar")}</option><option value="earlier">${tr("Primeira ocorrência")}</option><option value="later">${tr("Segunda ocorrência")}</option></select></label><label class="check"><input type="checkbox" name="armed" ${previous?.armed?'checked':''}> ${tr("Ativar este agendamento nesta sessão")}</label><p class="form-hint">${tr("O computador e o Streamland precisam de permanecer ligados. Horários perdidos não são iniciados automaticamente.")}</p>` : `<p class="form-hint">${tr("Ao iniciar, os vídeos serão enviados para os canais selecionados. Confirme os destinos.")}</p>`}${!schedule?`<label>${tr("Contagem antes de iniciar")}<select name="countdown">${[...new Set([0,5,10,30,previous?.countdown??10])].sort((a,b)=>a-b).map(n=>`<option value="${n}" ${n===(previous?.countdown??10)?'selected':''}>${n?n+tr(" segundos"):tr("Iniciar imediatamente")}</option>`).join('')}</select></label>`:''}<label>${tr("Repetição automática")}<select name="autoRestart"><option value="default">${tr("Usar definição do canal / playlist")}</option><option value="yes" ${previous?.autoRestart===true?'selected':''}>${tr("Repetir conteúdo")}</option><option value="no" ${previous?.autoRestart===false?'selected':''}>${tr("Terminar no fim")}</option></select></label><label class="check"><input type="checkbox" name="pauseOnDisconnect" ${previous?.pauseOnDisconnect!==false?'checked':''}> ${tr("Pausar e guardar posição se a ligação cair")}</label><label class="check"><input type="checkbox" name="endOnVideoFailure" ${previous?.endOnVideoFailure!==false?'checked':''}> ${tr("Terminar se um vídeo falhar")}</label><p class="form-hint">${tr("Se desativar, vídeos indisponíveis são ignorados. Uma falha de descodificação pode interromper a ligação antes de avançar para o vídeo seguinte.")}</p><label class="check"><input type="checkbox" name="autoReconnect" ${previous?.autoReconnect?'checked':''}> ${tr("Recuperar a ligação em caso de falha (até 3 tentativas)")}</label><p class="form-hint">${tr("Ao pausar, a ligação ao canal é interrompida. A retoma volta à posição guardada na playlist.")}</p>${planChannelId&&!schedule?`<p class="form-hint">${tr("Preparação local: guardar não inicia a emissão.")}</p>`:`<label class="check consent"><input type="checkbox" name="confirmed" required> ${schedule?tr("Confirmo os canais e o horário selecionados."):tr("Confirmo o início da transmissão para estes canais.")}</label>`}`, async form => {
    let source;
    switch (form.get('sourceMode')) {
      case 'links': source = {urls:String(form.get('urls') || '').split(/\r?\n/).map(s=>s.trim()).filter(Boolean), quality:form.get('quality')}; break;
      case 'video': source = {mediaId:form.get('mediaId'),quality:form.get('quality')}; break;
      default: source = {playlistId:form.get('playlistId')};
    }
    const payload = { ...source, countdown:schedule?0:Number(form.get('countdown')), pauseOnDisconnect:form.has('pauseOnDisconnect'), ...(form.get('autoRestart')==='default'?{}:{autoRestart:form.get('autoRestart')==='yes'}), channelIds: form.getAll('channelIds'), confirmed: form.has('confirmed'), autoReconnect: form.has('autoReconnect'), endOnVideoFailure: form.has('endOnVideoFailure') };
    if(planChannelId&&!schedule){await api(`/api/channels/${planChannelId}/plan`,payload,'PUT');toast(tr("Preparação guardada. Nenhuma emissão foi iniciada."));navigate('golive');}
    else if (schedule) { payload.timeZone = String(form.get('timeZone')); payload.at = editedScheduleUtc(form.get('at'),payload.timeZone,form.get('disambiguation'),previous); payload.armed = form.has('armed'); await api(scheduleId ? `/api/schedules/${scheduleId}` : '/api/schedules', payload, scheduleId ? 'PUT' : 'POST'); toast(tr("Agendamento guardado.")); }
    else { await api('/api/start', payload); toast(tr("Transmissão preparada. Pode cancelar no monitor.")); navigate('live'); }
  }, { submit: schedule ? tr("Guardar agendamento") : planChannelId?tr("Guardar preparação"):tr("Iniciar transmissão") });
  const youtubeIds = new Set(state.media.filter(item => item.source === 'youtube').map(item => item.id));
  const updateSourceNotice = () => {
    const mode = $('#source-mode').value;
    const mediaId = $('select[name=mediaId]').value;
    const playlistId = $('select[name=playlistId]').value;
    const playlist = state.playlists.find(item => item.id === playlistId);
    const visible = mode === 'links' || (mode === 'video' && youtubeIds.has(mediaId)) ||
      (mode === 'playlist' && playlist?.mediaIds.some(id => youtubeIds.has(id)));
    $('#youtube-source-notice').hidden = !visible;
  };
  $('select[name=mediaId]').addEventListener('change', updateSourceNotice);
  $('select[name=playlistId]').addEventListener('change', updateSourceNotice);
  const updateSource=()=>{
    const mode=$('#source-mode').value;
    for (const [kind,name] of [['video','mediaId'],['playlist','playlistId'],['links','urls']]) {
      const label=$('#source-'+kind);
      if (!label) continue;
      const control=label.querySelector('[name="'+name+'"]');
      label.hidden=control.disabled=mode!==kind;
      control.required=mode===kind;
    }
    $('#source-search-label').hidden=mode==='links';
    $('select[name=quality]').disabled=mode==='playlist';
    updateSourceNotice();
  };
  $('#source-mode').onchange=()=>{updateSource();$('#source-search').value='';filterSource();};updateSource();
  const filterSource=()=>{if($('#source-mode').value==='links')return;const needle=$('#source-search').value.toLocaleLowerCase('pt-PT');const select=$('#source-mode').value==='video'?$('select[name=mediaId]'):$('select[name=playlistId]');for(const option of select.options){option.hidden=option.disabled=!option.textContent.toLocaleLowerCase('pt-PT').includes(needle);}if(select.selectedOptions[0]?.disabled)select.value=[...select.options].find(o=>!o.disabled)?.value||'';updateSourceNotice();};
  $('#source-search').oninput=filterSource;
  const updateNotes=()=>{const selected=[...document.querySelectorAll('input[name=channelIds]:checked')].map(el=>el.value);$('#platform-notes').innerHTML=platformGuidance(state.channels.filter(c=>selected.includes(c.id)));};
  document.querySelectorAll('input[name=channelIds]').forEach(el=>el.addEventListener('change',updateNotes));updateNotes();
}
function importForm() {
  const examplePath=health?.platform==='darwin'?'/Users/name/Movies/video.mp4':`D:\\${tr("Vídeos")}\\concerto.mp4`;
  dialog(tr("Importar vídeos"), `<p class="muted">${tr("Selecione os ficheiros ou introduza os caminhos completos, um por linha.")}</p><div class="actions import-options"><button type="button" class="secondary" id="pick-files">${tr("▣ Escolher ficheiros…")}</button><button type="button" class="secondary" data-action="import-link">${tr("Adicionar por ligação")}</button></div><label>${tr("Nome começa por (opcional)")}<input name="folderPrefix" type="text"></label><button type="button" class="secondary" id="pick-folder">${tr("Adicionar pasta e subpastas…")}</button><label>${tr("Caminhos locais")}<textarea name="paths" rows="5" required placeholder="${esc(examplePath)}"></textarea></label><label class="check"><input type="checkbox" name="convert"> ${tr("Converter formatos incompatíveis para MP4 / H.264 / AAC")}</label><p class="form-hint">${tr("Os vídeos são lidos da pasta de origem. Ative a conversão apenas se quiser criar um MP4 separado.")}</p>`, async form => {
    toast(tr("A analisar vídeos e criar miniaturas…")); const paths = String(form.get('paths')).split(/\r?\n/).map(s => s.trim().replace(/^"|"$/g,'')).filter(Boolean);
    if (!paths.length) throw Error(tr('Selecione pelo menos um vídeo.'));
    const failed = [];
    const imported = new Set();
    const progress = $('#modal-form .form-progress');
    const input = $('textarea[name=paths]');
    for (let offset = 0; offset < paths.length; offset += 32) {
      progress.textContent = tr('Importar vídeos') + ' · ' + offset + ' / ' + paths.length;
      let result;
      try {
        result = await api('/api/media/import', {paths:paths.slice(offset, offset + 32), convert:form.has('convert')});
      } catch (error) {
        input.value = [...failed.map(item => item.file), ...paths.slice(offset)].join('\n');
        throw error;
      }
      for (const id of result.imported) imported.add(id);
      progress.textContent = tr('Importar vídeos') + ' · ' + Math.min(offset + 32, paths.length) + ' / ' + paths.length;
      failed.push(...result.errors);
    }
    if (failed.length) {
      input.value = failed.map(item => item.file).join('\n');
      throw Error(`${imported.size} ${tr("vídeos disponíveis.")} ${failed.map(e => `${e.file}: ${e.message}`).join('\n')}`);
    }
    toast(`${imported.size} ${tr("vídeos disponíveis na biblioteca.")}`);
  }, { submit: tr("Importar vídeos") });
  const pathsField=$('textarea[name=paths]');
  const prefixField = $('[name=folderPrefix]');
  const pick = async folder => {
    const buttons = [$('#pick-files'), $('#pick-folder')];
    buttons.forEach(button => { button.disabled = true; });
    try {
      const result = folder
        ? await api('/api/media/pick-folder', {prefix:prefixField.value})
        : await api('/api/media/pick', {});
      if (result.cancelled || pathsField.isConnected === false) return;
      if (result.paths.length) {
        const existing = pathsField.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        pathsField.value = [...new Set([...existing, ...result.paths])].join('\n');
      }
      if (result.skipped) toast(tr('Não foi possível ler todas as entradas da pasta.'), true);
      else if (folder && !result.paths.length) toast(tr('Nenhum vídeo encontrado com estes critérios.'));
    } catch (err) {
      toast(err.message, true);
    } finally {
      buttons.forEach(button => { button.disabled = false; });
    }
  };
  $('#pick-files').onclick = () => pick(false);
  $('#pick-folder').onclick = () => pick(true);
}
function importLinksForm() {
  dialog(tr("Adicionar por ligação"), `
    <label>${tr("Ligações dos vídeos (uma por linha)")}<textarea name="urls" rows="6" required spellcheck="false" dir="ltr" aria-describedby="youtube-source-notice" placeholder="https://youtu.be/…&#10;https://example.com/video.mp4"></textarea></label>
    ${youtubeSourceNotice()}
    <label>${uiText('Video group (optional)','Grupo de vídeos (opcional)')}<input name="groupName" maxlength="100" list="video-group-names"><datalist id="video-group-names">${(state.videoGroups||[]).map(g=>`<option value="${esc(g.name)}"></option>`).join('')}</datalist></label>
    <label>${tr("Título (opcional)")}<input name="title" maxlength="200"></label>
    <label class="check"><input type="checkbox" name="localCopy"> ${uiText('Download local YouTube copies (uses disk space)','Descarregar cópias locais do YouTube (ocupa espaço no disco)')}</label>`, async form => {
    const urls = [...new Set(String(form.get('urls')).split(/\r?\n/).map(s=>s.trim()).filter(Boolean))];
    if (!urls.length) throw Error(tr('Introduza pelo menos uma ligação.'));
    const field=$('textarea[name=urls]');
    const result=await api('/api/media/links',{urls,groupName:form.get('groupName'),title:urls.length === 1 ? form.get('title') : '',localCopy:form.has('localCopy')});
    const summary=`${uiText('Saved links','Ligações guardadas')}: ${result.count}`;
    if (result.invalid.length) {
      field.value=result.invalid.join('\n'); field.dispatchEvent(new Event('input'));
      throw Error(`${summary}. ${uiText('Check these URLs','Verifica estas ligações')}:\n${result.invalid.join('\n')}`);
    }
    toast(summary);
  }, {submit:uiText('Save links','Guardar ligações')});
  const field=$('textarea[name=urls]'), title=$('input[name=title]');
  field.oninput=()=>{title.disabled=field.value.trim().split(/\r?\n/).filter(line=>line.trim()).length>1;};
}
async function previewPlaylist(id) { if (!id) throw Error(tr("Escolha primeiro uma playlist.")); await api('/api/start', { playlistId: id, preview: true }); navigate('dashboard'); toast(tr("Teste local em execução.")); }
document.addEventListener('click', async event => {
  const b = event.target.closest('[data-action]'); if (!b || b.disabled) return;
  const action=b.dataset.action,id=b.dataset.id,key=action+':'+(id||'');if(pendingActions.has(key))return;pendingActions.add(key);b.disabled=true;
  try {
    if(action==='media-list'||action==='media-grid'){mediaLayout=action==='media-list'?'list':'grid';let persisted=true;try{localStorage.setItem('media-layout',mediaLayout);}catch{persisted=false;}draw();if(!persisted)toast(tr('Esta preferência foi aplicada apenas nesta sessão.'));}
    else if (action === 'other-versions') await showOtherVersions();
    else if (action === 'import') importForm();
    else if(action==='import-link')importLinksForm();
    else if (action==='retry-links'||action==='copy-links') {
      const copy=action==='copy-links', group=state.videoGroups?.find(g=>g.id===videoGroupFilter);
      const members=group?new Set(group.mediaIds):null;
      const urls=state.media.filter(m=>(!members||members.has(m.id)) && ['saved','error'].includes(m.linkStatus) && (!copy||m.source==='youtube')).map(m=>m.path);
      if (!urls.length) return;
      if (copy && !confirm(uiText('Download local copies to this computer? Videos to prepare','Descarregar cópias locais para este computador? Vídeos a preparar')+' · '+urls.length)) return;
      await api('/api/media/links',{urls,localCopy:copy});await refresh();
    }
    else if(action==='bulk-details'||action==='bulk-selected'){
      const scope=b.closest('form')||b.parentElement;
      let ids;
      if (action==='bulk-selected') ids=[...scope.querySelectorAll('[name=channelIds]:checked,.capture-destinations input:checked')].map(input=>input.value);
      else if (page==='channels' && selectedChannelIds.size) ids=[...selectedChannelIds];
      await openBulkEditor({api,selectedIds:ids});
    }
    else if(action==='broadcast-details'){
      await openBroadcastEditor({channel:state.channels.find(c=>c.id===id),api,toast,accounts:state.chat?.accounts,bulk:(channel,initial)=>openBulkEditor({api,channel,initial}),setup:()=>{
        navigate('chat');
        const controls=document.querySelector('.chat-account-setup');
        if(controls){controls.open=true;controls.scrollIntoView();}
      }});
    }
    else if (action === 'facebook-sync') channelForm(undefined, 'Facebook');
    else if (action === 'channel-new' || action === 'channel-edit') channelForm(id);
    else if (action === 'channel-stream-setup') channelStreamSetup(id);
    else if (action === 'facebook-prepare') {
      await api('/api/channels/'+encodeURIComponent(id)+'/facebook-stream',{});
      await refresh();
      toast(uiText('Facebook will prepare a destination at broadcast start.','O Facebook vai preparar um destino ao iniciar a emissão.'));
    }
    else if (action === 'channel-group-toggle') {
      const folded = query ? collapsedSearchGroups : collapsedGroups;
      toggledGroup = id;
      if (folded.has(id)) folded.delete(id); else folded.add(id);
      if (!query) try { localStorage.setItem('streamland-collapsed-channel-groups',JSON.stringify([...folded])); } catch {}
      draw();
    }
    else if (action === 'channel-group-add') addChannelsToGroup();
    else if (action === 'channel-group-new') groupNameForm();
    else if (action === 'channel-group-rename' || action === 'channel-group-delete') {
      const group = state.channelGroups?.find(item => item.id === id);
      if (!group) { await refresh(); return; }
      if (action === 'channel-group-rename') groupNameForm(group);
      else deleteGroupForm(group);
    }
    else if (action === 'channel-group-move') groupMoveForm(id);
    else if (action === 'playlist-new' || action === 'playlist-edit') playlistForm(id);
    else if(action==='playlist-rename'){const playlist=state.playlists.find(p=>p.id===id);if(!playlist)throw Error(tr("Playlist indisponível."));dialog(tr("Renomear playlist"),`<label>${tr("Nome")}<input name="name" value="${esc(playlist.name)}" maxlength="100" required></label><p class="form-hint">${tr("Altera o nome sem modificar a sequência nem interromper emissões em curso.")}</p>`,async form=>{await api(`/api/playlists/${id}/name`,{name:form.get('name')},'PUT');toast(tr("Nome da playlist atualizado."));});}
    else if (action === 'go-live') liveForm();
    else if(action==='plan-channel')liveForm(false,null,null,null,id);
    else if(action==='plan-schedule')liveForm(true,null,null,null,id);
    else if(action==='overlays')overlaysForm();
    else if(action==='plan-start'){const channel=state.channels.find(c=>c.id===id);if(!channel)throw Error(uiText('This channel is no longer available. Refresh the page.','Este canal já não está disponível. Atualize a página.'));if(confirm(`${tr("Iniciar a transmissão preparada para")} ${channel.name}?`)){await api(`/api/channels/${id}/start`,{confirmed:true});navigate('live');await refresh();}}
    else if(action==='job-settings')jobSettings(id);
    else if(action==='job-queue')queueForm(id);
    else if(action==='download-import'){await api(`/api/downloads/${id}/import`,{});await refresh();toast(tr("Vídeo adicionado à biblioteca."));}
    else if(action==='reveal-download')await api(`/api/downloads/${id}/reveal`,{});
    else if(action==='preview-download')dialog(tr("Vídeo descarregado"),`<video class="video-player" controls autoplay src="/api/downloads/${id}/media"></video>`);
    else if(action==='single-live')liveForm(false,null,'video',id);
    else if(action==='playlist-live')liveForm(false,null,'playlist',id);
    else if (action === 'schedule-new') liveForm(true);
    else if (action === 'schedule-edit') liveForm(true,id);
    else if (action === 'clear-schedules') { if(confirm(tr("Remover todos os agendamentos? As transmissões já em curso continuam."))) {await api('/api/schedules',{},'DELETE');await refresh();} }
    else if (action === 'go-tools') navigate('tools');
    else if(action==='reconnect'){await refresh();health=await api(page==='tools'?'/api/health?refresh=1':'/api/health');showHealth();if(['settings','help','tools'].includes(page))draw();}
    else if(action==='test-media'){await api('/api/start',{mediaId:id,preview:true});navigate('dashboard');toast(tr("Teste local em execução."));}
    else if (action === 'preview-playlist') await previewPlaylist(id);
    else if (action === 'tool-preview') await previewPlaylist($('#preview-select').value);
    else if (action === 'view-preview' || action === 'preview-media') {
      const media = action === 'preview-media' ? state.media.find(m => m.id === id) : null;
      const title = media?.title || tr('Resultado do teste local');
      const hint = media?.source ? tr('Se o vídeo não abrir aqui, use Testar na biblioteca de vídeos.') : tr('Se o navegador não reproduzir o formato original, utilize o teste local ou normalize o vídeo.');
      dialog(title, `<video class="video-player" controls autoplay src="/api/${action === 'view-preview' ? 'preview' : 'media'}/${esc(id)}"></video>${media ? `<p class="form-hint">${hint}</p>` : ''}`);
    }
    else if (['delete-media','delete-channel','delete-playlist','delete-schedule'].includes(action)) {
      const collection = { media: 'media', channel: 'channels', playlist: 'playlists', schedule: 'schedules' }[action.slice(7)];
      const references=action==='delete-media'?state.playlists.filter(p=>p.mediaIds.includes(id)):[];
      if(references.length){
        dialog(tr("Remover vídeo da biblioteca"),`<p>${tr("Este vídeo faz parte de")} ${references.length} ${tr("playlist(s):")}</p><ul>${references.map(p=>`<li>${esc(p.name)}</li>`).join('')}</ul><label class="check"><input name="detachFromPlaylists" type="checkbox" required> ${tr("Retirar também todas as ocorrências destas playlists")}</label><p class="form-hint">${tr("O ficheiro original permanece no computador. Vídeos em emissão e playlists agendadas que ficariam vazias estão protegidos.")}</p>`,async form=>{await api(`/api/media/${id}`,{detachFromPlaylists:form.has('detachFromPlaylists')},'DELETE');toast(tr("Vídeo retirado da biblioteca e das playlists."));},{submit:tr("Remover referências")});
        return;
      }
      if (confirm(tr("Remover este item do Streamland? Os vídeos originais não serão apagados."))) { await api(`/api/${collection}/${id}`, {}, 'DELETE'); await refresh(); toast(tr("Item removido.")); }
    }
    else if (action === 'dismiss-components') {
      dismissedComponents = JSON.stringify(state.dependencyStatus.components.filter(item=>item.outdated));
      updateComponentNotice();
    }
    else if (action === 'check-components') {
      await api('/api/dependencies/check',{});
      await refresh();
    }
    else if (action === 'update-ytdlp') {
      toast(tr('A atualizar o yt-dlp…'));
      try {
        const {version}=await api('/api/dependencies/yt-dlp/update',{});
        toast(tr('yt-dlp atualizado.')+' '+version);
        health=await api('/api/health');
        showHealth();
      } finally { await refresh(); }
    }
    else if(action==='check-updates'){await api('/api/updates/check',{});await refresh();}
    else if(action==='download-update'){toast(tr("A descarregar e verificar o pacote."));await api('/api/updates/download',{});await refresh();toast(tr("Pacote verificado e guardado."));}
    else if(action==='migration-export'||action==='migration-restore'){
      openMigration(action,{dialog,api,interfacePreferences,onRestored:()=>settingsDrafts.clear()});
    }
    else if(action==='backup-export')dialog(tr("Exportar cópia de segurança"),`<label>${tr("Conteúdo")}<select name="scope"><option value="all">${tr("Projeto e definições")}</option><option value="project">${tr("Apenas projeto")}</option><option value="settings">${tr("Apenas definições")}</option></select></label><label>${tr("Palavra-passe da cópia")}<input type="password" name="password" minlength="10" maxlength="1024" autocomplete="new-password" required></label><label>${tr("Repetir palavra-passe")}<input type="password" name="repeat" minlength="10" maxlength="1024" autocomplete="new-password" required></label><p class="form-hint">${tr("Guarde esta palavra-passe: é necessária para restaurar as chaves e definições, incluindo noutro computador. Os ficheiros de vídeo permanecem nas localizações originais.")}</p>`,async form=>{if(form.get('password')!==form.get('repeat'))throw Error(tr("As palavras-passe não coincidem."));const backup=await api('/api/backups/export',{scope:form.get('scope'),password:form.get('password'),interface:interfacePreferences()});downloadJson(backup,'streamland-backup.json');toast(tr("Cópia de segurança exportada."));},{submit:tr("Exportar")});
    else if(action==='backup-restore')dialog(tr("Restaurar cópia de segurança"),`<label>${tr("Ficheiro da cópia")}<input type="file" name="backup" accept=".json,application/json" required></label><label>${tr("Palavra-passe da cópia")}<input type="password" name="password" minlength="10" maxlength="1024" autocomplete="current-password" required></label><p class="form-hint">${tr("Restaura os dados como foram exportados e substitui a categoria guardada na cópia. Inclui os automatismos configurados: agendamentos ativos, notificações e verificação de atualizações. Pare as operações em curso. As transmissões não são retomadas; os vídeos e ferramentas precisam de continuar acessíveis nos caminhos guardados.")}</p><label class="check"><input type="checkbox" name="confirmed" required> ${tr("Confirmo a substituição dos dados e o restauro dos automatismos guardados.")}</label>`,async form=>{const file=form.get('backup');if(file.size>24*1024*1024)throw Error(tr("A cópia excede o limite de 24 MB."));let backup;try{backup=JSON.parse(await file.text());}catch{throw Error(tr("O ficheiro não contém JSON válido."));}const result=await api('/api/backups/restore',{backup,password:form.get('password'),confirmed:form.has('confirmed')});settingsDrafts.clear();let preferencesFailed=false;if(result.interface){try{localStorage.setItem('media-layout',result.interface.layout);localStorage.setItem('nav-compact',result.interface.compact?'1':'0');setLanguage(result.interface.language);mediaLayout=result.interface.layout;setCompactNavigation(result.interface.compact,false);applyLocale();}catch{preferencesFailed=true;}}toast(tr(preferencesFailed?"Dados restaurados. Não foi possível guardar todas as preferências da interface.":"Cópia de segurança restaurada."));if(result.interface&&!preferencesFailed)location.reload();},{submit:tr("Restaurar")});
    else if (action === 'import-project') {
      dialog(tr("Importar projeto"), `<label>${tr("Ficheiro de configuração")}<input type="file" name="project" accept=".json,application/json" required></label><p class="form-hint">${tr("Acrescenta vídeos, playlists, canais e agendamentos. Os ficheiros de vídeo precisam de existir nos caminhos guardados. Não altera as chaves atuais nem ativa agendamentos. Se algum vídeo estiver indisponível, a importação é cancelada sem alterar o projeto.")}</p>`, async form => {
        const file = form.get('project'); if (file.size > 24*1024*1024) throw Error(tr("O limite do ficheiro é 24 MB."));
        let project; try { project = JSON.parse(await file.text()); } catch { throw Error(tr("O ficheiro não contém JSON válido.")); }
        const result = await api('/api/import', project);
        toast(`${tr("Importados:")} ${result.media} ${tr("vídeos,")} ${result.channels} ${tr("canais,")} ${result.playlists} ${tr("playlists e")} ${result.schedules} ${tr("agendamentos.")}`);
      }, { submit: tr("Importar projeto") });
    }
    else if (action === 'download-new') {
      let directory = state.downloadDirectory || '';
      dialog(tr("Descarregar vídeo"), `
        <label>${tr("URL do vídeo no YouTube")}<input type="url" name="url" placeholder="https://www.youtube.com/watch?v=..." required></label>
        <div class="download-destination">
          <label>${tr("Pasta de downloads")}<input id="download-directory" dir="ltr" readonly placeholder="${tr('Pasta do Streamland')}"></label>
          <div class="actions">
            <button type="button" class="secondary small" id="download-pick">${tr("Escolher pasta")}</button>
            <button type="button" class="text-button small" id="download-reset">${tr("Usar pasta do Streamland")}</button>
          </div>
          <p class="form-hint">${tr("A pasta escolhida será usada nos próximos downloads.")}</p>
        </div>
        <label class="check"><input type="checkbox" name="addToLibrary"> ${tr("Adicionar automaticamente à biblioteca")}</label>
      `, async form => {
        await api('/api/downloads',{url:form.get('url'),directory,addToLibrary:form.has('addToLibrary')});
        toast(tr("Download iniciado."));navigate('tools');
      },{submit:tr('Descarregar')});
      const field=$('#download-directory'),pick=$('#download-pick'),reset=$('#download-reset');
      const modal=$('#modal-form'),submit=$('.dialog-actions .primary',modal),errorBox=$('.form-error',modal);
      function setDirectory(value) {
        directory=value;
        field.value=value;
        field.title=value;
        field.scrollLeft=field.scrollWidth;
        reset.hidden=!value;
        errorBox.hidden=true;
      }
      setDirectory(directory);
      reset.onclick=()=>setDirectory('');
      pick.onclick=async()=>{
        pick.disabled=reset.disabled=submit.disabled=true;
        try {
          const choice=await api('/api/downloads/pick-directory',{});
          if(choice.directory!==null && modal===$('#modal-form'))setDirectory(choice.directory);
        } catch(error) {
          errorBox.textContent=error.message;errorBox.hidden=false;
        } finally { pick.disabled=reset.disabled=submit.disabled=false; }
      };
    }
    else if(action==='retry-download'){
      const download=(state.downloads||[]).find(d=>d.id===id);
      if(!download||!['error','cancelled','interrupted'].includes(download.status))throw Error(tr("Este download não pode ser repetido agora."));
      await api('/api/downloads',{url:download.url,addToLibrary:download.addToLibrary!==false});await refresh();toast(tr("Download iniciado."));
    }
    else if (action === 'cancel-download') {await api(`/api/downloads/${id}/cancel`,{});await refresh();}
    else if (action === 'remove-download') {await api(`/api/downloads/${id}`,{},'DELETE');await refresh();toast(tr("Registo retirado. O ficheiro no computador foi preservado."));}
    else if (action === 'test-email') {
      if(confirm(`${tr("Enviar um email de teste para")} ${state.notifications?.to||tr("o destinatário guardado")}?`)){await api('/api/notifications/test',{confirmed:true});toast(tr("Email enviado."));await refresh();}
    }
    else if (action === 'restart-job') {
      if(confirm(tr("Terminar esta ligação e recomeçar o conteúdo desde o início? A plataforma pode criar um novo direto."))){await api(`/api/jobs/${id}/restart`,{confirmed:true});await refresh();}
    }
    else if (action === 'rename-media') {
      const media = state.media.find(m => m.id === id);
      if(!media)throw Error(uiText('This video is no longer available. Refresh the page.','Este vídeo já não está disponível. Atualize a página.'));
      dialog(tr("Renomear vídeo"), `<label>${tr("Título")}<input name="title" value="${esc(media.title)}" maxlength="200" required></label>`, async form => { await api(`/api/media/${id}`, { title: form.get('title') }, 'PUT'); toast(tr("Título atualizado.")); });
    }
    else if (action === 'pause-job') { await api(`/api/jobs/${id}/pause`, {}); await refresh(); }
    else if (action === 'resume-job') {
      if (confirm(tr("Retomar o envio para este canal a partir da posição guardada?"))) { await api(`/api/jobs/${id}/resume`, { confirmed: true }); await refresh(); }
    }
    else if (action === 'clear-history') {
      if (confirm(tr("Limpar os registos de atividade? Os vídeos e as configurações serão preservados."))) { await api('/api/history', {}, 'DELETE'); await refresh(); }
    }
    else if (action === 'stop-job') { await api(`/api/jobs/${id}/stop`, {}); await refresh(); }
    else if (action === 'stop-all') { if (confirm(tr("Parar todas as transmissões e testes em curso?"))) { await api('/api/stop-all', {}); await refresh(); } }
    else if (action === 'arm') {
      const schedule = state.schedules.find(s => s.id === id);
      if(!schedule)throw Error(uiText('This schedule is no longer available. Refresh the page.','Este agendamento já não está disponível. Atualize a página.'));
      if (schedule.armed || confirm(tr("Ativar a transmissão automática para este horário e estes canais?"))) { await api(`/api/schedules/${id}/arm`, { armed: !schedule.armed, confirmed: true }); await refresh(); }
    }
    else if(action==='cancel-conversion'){await api(`/api/media-operations/${id}/cancel`,{});await refresh();toast(tr("Cancelamento da conversão pedido. O original será preservado."));}
    else if (action === 'normalize') {
      const mediaId = $('#normalize-select').value; if (!mediaId) throw Error(tr("Importe primeiro um vídeo."));
      b.textContent = tr("A normalizar…"); toast(tr("Conversão em curso. Pode continuar a usar o estúdio.")); await api('/api/normalize', { mediaId }); await refresh(); toast(tr("Cópia normalizada adicionada à biblioteca."));
    }
    else throw Error(tr("Ação indisponível. Atualize a janela e tente novamente."));
  } catch(e){toast(e.message,!(action==='normalize'&&e.message==='Operação cancelada.'));if(['check-updates','download-update','test-email'].includes(action))await refresh().catch(()=>{});}
  finally{pendingActions.delete(key);b.disabled=false;document.querySelectorAll('[data-action]').forEach(el=>{if(el.dataset.action===action&&(el.dataset.id||'')===(id||''))el.disabled=el.dataset.unavailable==='true'||(settingsSaving&&page==='settings');});if(action==='normalize')b.textContent=tr("Criar cópia normalizada");}

});
document.addEventListener('input', event => { if (event.target.id === 'search') { if (page==='media') selectedMediaIds.clear(); query = event.target.value; if (page==='channels') collapsedSearchGroups.clear(); if(paging[page])paging[page].page=1; const position = event.target.selectionStart; draw(); $('#search').focus(); $('#search').setSelectionRange(position, position); } });
document.addEventListener('input',rememberSettings);
document.addEventListener('change',event=>{
  const target = event.target;
  if (target.matches('[data-select-media], [data-select-media-all]')) {
    const ids = target.hasAttribute('data-select-media-all') ? matchingMediaIds : [target.value];
    for (const id of ids) {
      if (target.checked) selectedMediaIds.add(id);
      else selectedMediaIds.delete(id);
    }
    syncMediaSelection();
    return;
  }
  if (!target.matches('[data-select-channel], [data-select-channel-page]')) return;
  const choices = target.hasAttribute('data-select-channel-page')
    ? document.querySelectorAll('.channel-card [data-select-channel]')
    : [target];
  for (const choice of choices) {
    if (target.checked) selectedChannelIds.add(choice.value);
    else selectedChannelIds.delete(choice.value);
  }
  persistChannelSelection();
  syncChannelSelection();
});
document.addEventListener('click',event=>{
  if (event.target.closest('[data-remove-selection]')) { confirmMediaRemoval(); return; }
  if (!event.target.closest('[data-clear-channel-selection]')) return;
  selectedChannelIds.clear();
  persistChannelSelection();
  syncChannelSelection();
  $('[data-select-channel-page]')?.focus();
});
document.addEventListener('change', event => {
  if (event.target.id==='video-group-filter') {selectedMediaIds.clear(); videoGroupFilter=event.target.value; if(paging.media)paging.media.page=1; draw(); return;}
  if (event.target.id !== 'channel-group-filter') return;
  channelGroupFilter = event.target.value;
  if (paging.channels) paging.channels.page = 1;
  draw();
  $('#channel-group-filter')?.focus();
});
document.addEventListener('change',rememberSettings);
document.addEventListener('submit',async event=>{
 const form=event.target;
 if(!['settings-form','encoding-form','notification-form','operation-form','update-form'].includes(form.id))return;
 event.preventDefault();if(settingsSaving)return;
 const data=new FormData(form), controls=[...form.elements].map(el=>[el,el.disabled]);
 const encoding=form.id==='encoding-form'?Object.fromEntries(['videoBitrate','audioBitrate','fps','aspect'].map(name=>[name,form.elements.namedItem(name).value])):null;
 settingsDrafts.set(form.id,[...form.elements].filter(el=>el.name).map(el=>({name:el.name,value:el.value,checked:el.checked})));
 let saved=false;
 settingsSaving=true;settingsSavingForm=form.id;
 for(const [el] of controls)el.disabled=true;
 try{
  if(form.id==='settings-form')await api('/api/settings',Object.fromEntries(data),'PUT');
  else if(form.id==='encoding-form')await api('/api/settings',{encoding:{copy:data.has('copy'),videoBitrate:Number(encoding.videoBitrate),audioBitrate:Number(encoding.audioBitrate),fps:Number(encoding.fps),aspect:encoding.aspect}},'PUT');
  else if(form.id==='operation-form')await api('/api/settings',{operations:{maxConcurrent:Number(data.get('maxConcurrent')),historyLimit:Number(data.get('historyLimit')),persistSchedules:data.has('persistSchedules')},confirmed:data.has('persistSchedules')},'PUT');
  else if(form.id==='notification-form')await api('/api/notifications',{...Object.fromEntries(data),enabled:data.has('enabled'),port:Number(data.get('port'))},'PUT');
  else await api('/api/updates',{...Object.fromEntries(data),autoCheck:data.has('autoCheck')},'PUT');
  saved=true;
  if(form.id==='notification-form'){
   const password=form.elements.namedItem('password');if(password)password.value='';
   for(const field of settingsDrafts.get(form.id)||[])if(field.name==='password')field.value='';
  }
  await refresh(false);settingsDrafts.delete(form.id);
  if(form.id==='settings-form'){health=await api('/api/health');showHealth();}
  toast(tr("Definições guardadas."));
 }catch(error){if(saved)connectionFailed();toast(saved?uiText('Settings saved. The status could not be refreshed: ','Definições guardadas. Não foi possível atualizar o estado: ')+error.message:error.message,true);}
 finally{settingsSaving=false;settingsSavingForm='';for(const [el,disabled]of controls)el.disabled=disabled;draw();}
});
$('#dialog').addEventListener('close', () => {
  if ($('#dialog').open) return;
  const player = $('#dialog-content .video-player');
  if (player) {
    player.pause();
    player.removeAttribute('src');
    player.load();
  }
  dialogGeneration++;
  $('#dialog-content').innerHTML = '';
});
let closePreparation=null,closeInterface=null;
function cancelInterfaceClose(){
  if(!closeInterface)return;
  for(const [element,inert]of closeInterface.elements)element.inert=inert;
  $('#exit').disabled=closeInterface.exitDisabled;
  closeInterface.focused?.focus?.({preventScroll:true});
  closeInterface=null;closePreparation=null;interfaceClosing=false;exitPending=false;
  if(startupComplete&&startupDeferred){startupDeferred=false;void initializeStudio();}
  startPolling();
}
function prepareInterfaceClose(){
  if(closePreparation)return closePreparation;
  closeInterface={elements:[$('body'),$('#dialog')].map(element=>[element,element.inert]),exitDisabled:$('#exit').disabled,focused:document.activeElement};
  interfaceClosing=true;exitPending=true;$('#exit').disabled=true;
  for(const [element]of closeInterface.elements)element.inert=true;
  closePreparation=(async()=>{
    const pending=[];
    if(capturePanel?.busy||capturePanel?.production?.recording)pending.push(Promise.resolve().then(()=>capturePanel.release({throwOnError:true})));
    if(recorderPanel?.busy)pending.push(Promise.resolve().then(()=>recorderPanel.release()));
    const results=await Promise.allSettled(pending),failure=results.find(result=>result.status==='rejected');
    if(failure)throw failure.reason;
    if(capturePanel?.output||capturePanel?.session||capturePanel?.feedSession||capturePanel?.production?.recording||recorderPanel?.output||recorderPanel?.id||recorderPanel?.finishing)throw Error(uiText('The recording could not finish. Keep the studio open and retry saving it.','Não foi possível terminar a gravação. Mantenha o estúdio aberto e tente guardá-la novamente.'));
  })().catch(error=>{cancelInterfaceClose();throw error;});
  return closePreparation;
}
// The desktop shell can request the same drain as the in-app exit button.
// These callbacks expose no native capabilities and do not stop the backend.
window.GoStreamsPrepareClose=prepareInterfaceClose;
window.GoStreamsCancelClose=cancelInterfaceClose;
for(const type of ['click','keydown','submit','input','change','pointerdown'])window.addEventListener(type,event=>{if(interfaceClosing){event.preventDefault();event.stopImmediatePropagation();}},true);
$('#exit').onclick = async () => { if(exitPending||interfaceClosing)return; if (!confirm(tr("Encerrar o Streamland? As transmissões ativas serão paradas."))) return;try { await prepareInterfaceClose();await api('/api/shutdown', {}); $('#content').innerHTML = empty('✓', tr("A encerrar o estúdio"), tr("As operações estão a terminar. Pode fechar esta janela; volte a abrir pelo iniciador Streamland.")); clearInterval(poll); } catch(e) {cancelInterfaceClose();toast(e.message, true); } };
window.addEventListener('hashchange', () => {
  selectedMediaIds.clear();
  page = location.hash.slice(1) || 'dashboard';
  query = '';
  draw();
  const heading = $('#content h1');
  if (heading && !document.querySelector('dialog[open]')) {
    heading.tabIndex = -1;
    heading.focus({preventScroll:true});
    window.scrollTo(0,0);
  }
});
function showHealth() { $('.version').textContent=health?.version?'v'+health.version:''; const ok = health?.tools?.ffmpeg?.available && health?.tools?.ffprobe?.available; $('#engine-status').textContent = ok ? tr("● Motor disponível") : tr("● Configurar motor"); $('#engine-status').className = `badge ${ok ? 'ready' : 'error'}`; }
applyLocale();
const contextualHelp=installContextHelp(document,window);
$('#language-select').onchange=event=>{const select=event.target;if(modalSubmissions||chatPanel?.busy||capturePanel?.production?.preferencesBusy||recorderPanel?.busy){select.value=language();toast(tr('Aguarde a conclusão da operação antes de mudar o idioma.'),true);return;}if(chatPanel?.hasUnsavedChanges){select.value=language();toast(uiText('Send or clear the chat draft and save its account settings before changing language.','Envie ou apague o rascunho do chat e guarde a configuração das contas antes de mudar o idioma.'),true);return;}if($('#dialog').open||document.querySelector('dialog.publication-dialog[open]')?.open||settingsDrafts.size||settingsSaving||capturePanel?.busy||capturePanel?.production?.recordingPreferencesDirty||capturePanel?.production?.hasUnsavedChanges||recorderPanel?.hasUnsavedChanges){select.value=language();toast(tr('Guarde as alterações e feche a janela antes de mudar o idioma.'),true);return;}try{setLanguage(select.value);location.reload();}catch(error){select.value=language();toast(error.message,true);}};
async function initializeStudio(){
  try {
    await refresh();if(interfaceClosing){startupDeferred=true;return;}
    health=await api('/api/health');if(interfaceClosing){startupDeferred=true;return;}
    showHealth();if (['settings','help','tools'].includes(page)) draw();
  } catch(e) { if(interfaceClosing)startupDeferred=true;else{$('#content').innerHTML = empty('!', tr("Não foi possível abrir o estúdio"), e.message,btn('reconnect',tr("Tentar novamente")));connectionFailed();} }
}
function startPolling(){
  if(!startupComplete||interfaceClosing||poll!==null)return;
  poll=setInterval(async () => { if (loading) return; const requestedPage = page; loading = true; try { await refresh(()=>requestedPage === page && !contextualHelp?.isReading() && !$('#dialog').open && !['INPUT','SELECT','TEXTAREA'].includes(document.activeElement?.tagName) && ['dashboard','golive','live','schedules','history','tools','media'].includes(page), {preserveUnchanged:true}); } catch {connectionFailed();} finally { loading = false; } $('#clock').textContent = new Date().toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' }); }, 2000);
}
await initializeStudio();
startupComplete=true;startPolling();
const migrationNotice=migrationRestoreNotice();if(migrationNotice)toast(migrationNotice);

document.addEventListener('change',event=>{const target=event.target;if(target.dataset.filter){filters[target.dataset.filter][target.dataset.key]=target.value;if(paging[target.dataset.filter])paging[target.dataset.filter].page=1;draw();}});
setInterval(()=>{document.querySelectorAll('[data-countdown]').forEach(el=>{el.textContent=Math.max(0,Math.ceil((Date.parse(el.dataset.countdown)-Date.now())/1000));});},250);

document.addEventListener('click',event=>{const b=event.target.closest('[data-page-key]');if(!b||b.disabled)return;paging[b.dataset.pageKey]={...(paging[b.dataset.pageKey]||{}),page:Number(b.dataset.page)};draw();});
document.addEventListener('change',event=>{if(!event.target.dataset.pageSize)return;paging[event.target.dataset.pageSize]={page:1,size:Number(event.target.value)};draw();});

document.addEventListener('input',event=>{if(event.target.id!=='downloads-search')return;downloadsQuery=event.target.value;paging.downloads={...(paging.downloads||{}),page:1};const position=event.target.selectionStart;draw();$('#downloads-search').focus();$('#downloads-search').setSelectionRange(position,position);});

document.addEventListener('click',event=>{
 const button=event.target.closest('[data-secret]');if(!button||button.disabled)return;
 const input=button.closest('form')?.elements.namedItem(button.dataset.secret);if(!input)return;
 const visible=input.type==='password';input.type=visible?'text':'password';button.setAttribute('aria-pressed',String(visible));button.textContent=visible?tr("Ocultar valor introduzido"):button.dataset.secret==='key'?tr("Mostrar chave introduzida"):tr("Mostrar palavra-passe introduzida");
});

function setCompactNavigation(compact,persist=true){
 $('html').dataset.compactNav=String(compact);
 const toggle=$('#sidebar-toggle'),label=compact?tr("Expandir menu"):tr("Recolher menu");
 toggle.setAttribute('aria-expanded',String(!compact));toggle.setAttribute('aria-label',label);toggle.setAttribute('title',label);
 if(persist){try{localStorage.setItem('nav-compact',compact?'1':'0');}catch{}}
}
let initialCompact=false;try{initialCompact=localStorage.getItem('nav-compact')==='1';}catch{}
setCompactNavigation(initialCompact,false);
$('#sidebar-toggle').onclick=()=>setCompactNavigation($('html').dataset.compactNav!=='true');

document.addEventListener('change',event=>{if(event.target.name==='copy'&&event.target.closest('form')?.id==='encoding-form')syncEncodingControls();});


