import {destinations, guideText, loginText, helpPages, platformInstructions, authorizationText, facebookDiscoveryText} from './channel-guide.js';
import {language, tr} from './i18n.js';

function element(tag, text) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  return el;
}
function link(label, url) {
  const el = element('a', label);
  el.href = url;
  el.target = '_blank';
  el.rel = 'noopener noreferrer';
  return el;
}
function button(label) {
  const el = element('button', label);
  el.type = 'button';
  el.className = 'secondary small';
  return el;
}
const saveAccountText = {
  'pt-PT':['Adicionar à lista de canais','Podes escolher um grupo mais tarde. Antes de transmitir, abre «Editar canal» e introduz o servidor e a chave.'],
  en:['Add to channel list','You can choose a group later. Before streaming, open Edit channel and enter the server and stream key.'],
  es:['Añadir a la lista de canales','Puedes elegir un grupo más tarde. Antes de emitir, abre Editar canal e introduce el servidor y la clave.'],
  fr:['Ajouter à la liste des chaînes','Vous pourrez choisir un groupe plus tard. Avant de diffuser, modifiez la chaîne pour saisir le serveur et la clé de diffusion.'],
  hi:['चैनल सूची में जोड़ें','समूह बाद में चुन सकते हैं। प्रसारण से पहले चैनल संपादित करके सर्वर और स्ट्रीम कुंजी दर्ज करें।'],
  ar:['إضافة إلى قائمة القنوات','يمكنك اختيار مجموعة لاحقًا. قبل البث، افتح تعديل القناة وأدخل الخادم ومفتاح البث.'],
  zh:['添加到频道列表','你可以稍后选择分组。开播前，请编辑频道并填写服务器地址和推流密钥。'],
  bn:['চ্যানেলের তালিকায় যোগ করুন','পরে একটি গ্রুপ বেছে নিতে পারবেন। সম্প্রচারের আগে চ্যানেল সম্পাদনা করে সার্ভার ও স্ট্রিম কী লিখুন।'],
  ru:['Добавить в список каналов','Группу можно выбрать позже. Перед трансляцией откройте настройки канала и введите адрес сервера и ключ трансляции.'],
  id:['Tambahkan ke daftar saluran','Grup dapat dipilih nanti. Sebelum siaran, edit saluran lalu masukkan server dan kunci siaran.']
};
function manualGuide(platform) {
  const [address, path, server] = destinations[platform];
  const t = guideText(language());
  const guide = element('details');
  guide.open = true;
  guide.append(element('summary', t[0] + ' · ' + tr(platform)));
  const steps = element('ol');
  const first = element('li');
  if (address) {
    first.append(link(t[1], address), element('p', t[2]), element('strong', path),
      element('p', platformInstructions(platform, language())));
    if (server) first.append(element('p', tr('Servidor RTMP / RTMPS') + ' · ' + server));
  } else first.textContent = t[5];
  steps.append(first, element('li', t[3]), element('li', t[4]));
  guide.append(steps);
  if (['TikTok','Instagram','LinkedIn','Amazon Live'].includes(platform)) guide.append(element('p', t[9]));
  if (helpPages[platform]) guide.append(link(tr('Ajuda') + ' · ' + tr(platform), helpPages[platform]));
  return guide;
}

// Bind the request and its timers to the dialog that opened it. The same
// dialog element can be reused for another form before a response arrives.
const discoveryMessages = {
  'pt-PT':['A verificar a ligação ao serviço de contas…','O serviço de contas não está a responder. Podes tentar a autorização ou continuar pelo guia manual.','Esta plataforma ainda não está ativada no serviço de contas. Podes voltar a verificar ou seguir o guia manual.'],
  en:['Checking the account service…','The account service is unreachable. You can try authorization or follow the manual guide.','This platform is not enabled on the account service yet. Check again or follow the manual guide.'],
  es:['Comprobando el servicio de cuentas…','No se puede contactar con el servicio. Puedes intentar la autorización o seguir la guía manual.','Esta plataforma aún no está habilitada. Vuelve a comprobarlo o sigue la guía manual.'],
  fr:['Vérification du service de comptes…','Le service est injoignable. Essayez l’autorisation ou suivez le guide manuel.','Cette plateforme n’est pas encore activée. Vérifiez à nouveau ou suivez le guide manuel.'],
  hi:['खाता सेवा की जाँच हो रही है…','खाता सेवा से संपर्क नहीं हो पा रहा है। अनुमति देकर देखें या मैन्युअल निर्देश अपनाएँ।','यह प्लेटफ़ॉर्म खाता सेवा में अभी सक्रिय नहीं है। फिर जाँचें या मैन्युअल निर्देश अपनाएँ।'],
  ar:['جارٍ التحقق من خدمة الحسابات…','يتعذر الاتصال بخدمة الحسابات. يمكنك تجربة التفويض أو اتباع الدليل اليدوي.','هذه المنصة غير مفعّلة حاليًا في خدمة الحسابات. تحقّق مجددًا أو اتبع الدليل اليدوي.'],
  zh:['正在检查账号服务…','无法连接账号服务。你可以尝试授权或按照手动指南操作。','账号服务尚未启用此平台。请重新检查或按照手动指南操作。'],
  bn:['অ্যাকাউন্ট পরিষেবা যাচাই করা হচ্ছে…','পরিষেবার সঙ্গে যোগাযোগ করা যাচ্ছে না। অনুমোদনের চেষ্টা করুন অথবা ম্যানুয়াল নির্দেশনা অনুসরণ করুন।','পরিষেবায় এই প্ল্যাটফর্ম এখনও সক্রিয় নয়। আবার যাচাই করুন অথবা ম্যানুয়াল নির্দেশনা অনুসরণ করুন।'],
  ru:['Проверка сервиса аккаунтов…','Сервис недоступен. Попробуйте авторизацию или следуйте инструкции по ручной настройке.','Платформа пока не включена в сервисе. Повторите проверку или следуйте инструкции по ручной настройке.'],
  id:['Memeriksa layanan akun…','Layanan akun tidak dapat dihubungi. Coba otorisasi atau ikuti panduan manual.','Platform ini belum diaktifkan pada layanan akun. Periksa kembali atau ikuti panduan manual.']
};
const discoveryEndpoint = '/api/channel-login/service/providers';
export function offerLogin(container, platform, api, onSelect, loadProviders = () => api(discoveryEndpoint), onConnected) {
  const t = guideText(language()), labels = loginText(language()), endpoint = '/api/channel-login';
  const [checking, offline, unconfigured] = discoveryMessages[language()] || discoveryMessages.en;
  const meta = platform === 'Facebook' || platform === 'Instagram';
  const title = t[6] + ' · ' + platform;
  const dialog = container.closest('dialog');
  const ownerDocument = container.ownerDocument || document;
  const ownerWindow = ownerDocument.defaultView;
  let closed = false, pollTimer, expiryTimer, session, picked = false, attempt = 0;
  let awaitingReturn, polling, businessPages = false;
  const active = () => !closed && dialog?.open && dialog.contains(container);
  const discard = state => { if (state) void api(endpoint + '/' + state, {}, 'DELETE').catch(() => {}); };

  function release() {
    clearTimeout(pollTimer);
    clearTimeout(expiryTimer);
    discard(session);
    session = null;
    awaitingReturn = null;
  }
  function stop() {
    closed = true;
    release();
    dialog?.removeEventListener('close', stop);
    ownerWindow?.removeEventListener('focus', resume);
    ownerDocument.removeEventListener('visibilitychange', resume);
  }
  // A backgrounded studio may have its polling timer suspended by the browser.
  function resume() {
    if (awaitingReturn && ownerDocument.visibilityState !== 'hidden') void poll(awaitingReturn);
  }
  ownerWindow?.addEventListener('focus', resume);
  ownerDocument.addEventListener('visibilitychange', resume);
  dialog?.addEventListener('close', stop, {once:true});

  function showAction(message, busy = false, caption = title) {
    const action = button(caption);
    action.dataset.accountAuthorize = '';
    action.className = 'primary';
    action.disabled = busy;
    action.onclick = () => check(true);
    const notice = element('p',message);
    notice.setAttribute('role','status');
    container.replaceChildren(action,notice);
  }
  function reset(message) {
    if (!active()) return stop();
    const lastState = session;
    release();
    if (picked) { picked = false; onSelect(null, lastState); }
    showAction(message);
  }
  function expireAt(time) {
    clearTimeout(expiryTimer);
    expiryTimer = setTimeout(() => reset(t[10]), Math.max(0, time - Date.now()));
  }
  async function poll(state) {
    if (!active() || state !== session || polling === state) return;
    clearTimeout(pollTimer);
    polling = state;
    try {
      const result = await api(endpoint + '/' + state);
      if (!active() || state !== session) return;
      if (result.status === 'waiting' || result.status === 'redeeming') {
        pollTimer = setTimeout(() => poll(state), 1100);
        return;
      }
      awaitingReturn = null;
      const discovery = platform === 'Facebook' ? facebookDiscoveryText(language(), result.facebookDiscovery || result.result?.facebookDiscovery, result.result) : '';
      const withDiscovery = label => [label, discovery].filter(Boolean).join(' ');
      if (result.status === 'connected' && onConnected) {
        const counts = result.result;
        const message = authorizationText(language(), platform, result.diagnostic || result.status, counts);
        if (!counts.connected) return reset(withDiscovery(message));
        stop();
        await onConnected(message,counts,result.firstChannelId,discovery);
        return;
      }
      if (result.status === 'empty' || result.status === 'cancelled') {
        return reset(withDiscovery(authorizationText(language(), platform, result.diagnostic || result.status)));
      }
      if (result.status === 'failed' && ['LinkedIn','Facebook'].includes(platform)) {
        const reason = platform === 'Facebook' ? 'facebookFailure' : 'linkedinFailure';
        return reset(withDiscovery(authorizationText(language(), platform, result.diagnostic || reason)));
      }
      if (result.status !== 'ready' || !result.accounts?.length) return reset(t[10]);
      expireAt(result.expires || Date.now() + 600000);
      const label = element('label', t[7]), select = element('select');
      const placeholder = element('option', t[7]);
      placeholder.value = '';
      select.append(placeholder);
      result.accounts.forEach((account, index) => {
        const option = element('option', account.name + ' · ' + account.id);
        option.value = String(index);
        select.append(option);
      });
      const message = element('p');
      message.setAttribute('role','status');
      select.onchange = () => {
        const account = select.value === '' ? null : result.accounts[Number(select.value)];
        picked = Boolean(account);
        const hint = onSelect(account, state);
        message.textContent = account && container.closest('[data-channel-login]') ? (hint || (account.hasKey ? labels.key : labels.manual)) : '';
      };
      label.append(select);
      const cancel = button(tr('Cancelar'));
      cancel.onclick = () => reset('');
      const another = button(title);
      another.dataset.accountAuthorize = '';
      another.onclick = () => { reset(''); void check(true); };
      const partial = platform === 'Facebook' && (result.partial || result.diagnostic === 'facebookPartial');
      const info = withDiscovery(partial ? authorizationText(language(), platform, 'facebookPartial') : '');
      const notice = info ? element('p', info) : null;
      if (notice) notice.setAttribute('role','status');
      container.replaceChildren(...(notice?[notice]:[]),label,message,cancel,another);
    } catch { if (active() && state === session) reset(t[10]); }
    finally { if (polling === state) polling = null; }
  }
  async function prepare(focusLink, version, message) {
    showAction(message || checking, true);
    try {
      const flow = await api(endpoint, {provider:platform, locale:language(),...(onConnected?{connect:true}:{}), ...(platform === 'Facebook' && businessPages ? {businessPages:true} : {})});
      if (!active() || version !== attempt) { discard(flow.state); return; }
      session = flow.state;
      expireAt(flow.expires || Date.now() + 600000);
      const authorize = link(title, flow.url);
      authorize.dataset.accountAuthorize = '';
      authorize.className = 'button primary';
      authorize.onclick = () => {
        // Keep the anchor attached until its default navigation has run.
        authorize.hidden = true;
        delete authorize.dataset.accountAuthorize;
        const waiting = button(title);
        waiting.dataset.accountAuthorize = '';
        waiting.disabled = true;
        const status = element('p', platform === 'LinkedIn' ? labels.wait + ' ' + authorizationText(language(),platform,'linkedinFailure') : labels.wait);
        status.setAttribute('role','status');
        const cancel = button(tr('Cancelar'));
        cancel.onclick = () => reset('');
        container.querySelector('[role=status]')?.remove();
        container.querySelector('[data-business-pages]')?.closest('label')?.remove();
        container.append(waiting,status,cancel);
        if (platform === 'LinkedIn') {
          const retry = button(t[8]);
          retry.dataset.accountRetry = '';
          retry.onclick = () => { reset(''); void check(true); };
          container.append(retry);
        }
        awaitingReturn = flow.state;
        void poll(flow.state);
      };
      if (platform === 'Instagram' || platform === 'Facebook') message = [message, authorizationText(language(), platform, 'guide')].filter(Boolean).join(' ');
      const notice = element('p',message);
      notice.setAttribute('role','status');
      const controls = [];
      if (platform === 'Facebook') {
        const label = element('label'), toggle = element('input');
        label.className = 'check';toggle.type = 'checkbox';toggle.checked = businessPages;
        toggle.dataset.businessPages = '';
        toggle.onchange = () => {
          businessPages = toggle.checked;
          release();
          void check(true);
        };
        label.append(toggle,ownerDocument.createTextNode(authorizationText(language(), platform, 'business')));
        controls.push(label);
      }
      container.replaceChildren(...controls,authorize,...(message ? [notice] : []));
      if (focusLink) authorize.focus();
    } catch { if (active() && version === attempt) reset(t[10]); }
  }
  async function check(explicit) {
    const version = ++attempt;
    if (meta || onConnected || explicit) showAction(checking, explicit);
    let info;
    try { info = await loadProviders(explicit); }
    catch { info = {available:false}; }
    if (!active() || version !== attempt) return;
    if (info?.providers?.includes(platform) || ((meta || onConnected) && explicit && info?.available === false)) {
      const editionHint = platform === 'TikTok' && info.edition === 'sandbox' ? authorizationText(language(),platform,'tiktokSandbox') : '';
      return prepare(explicit, version, [info.available === false ? offline : '',editionHint].filter(Boolean).join(' '));
    }
    if (platform === 'TikTok' && info?.available !== false && info?.edition === 'production') {
      return showAction(authorizationText(language(),platform,'tiktokProduction'), false, t[8] + ' · TikTok');
    }
    if (meta || onConnected) showAction(info?.available === false ? offline : unconfigured);
    else container.replaceChildren();
  }
  void check(false);
  return stop;
}

export function setupChannelLogin(form, saved, api, onConnected) {
  const host = form.querySelector('[data-channel-login]');
  const field = name => form.elements.namedItem(name);
  const names = ['name','url','key','channelUrl','producerUrl'];
  const drafts = new Map();
  const values = () => Object.fromEntries(names.map(name => [name,field(name).value]));
  let stop, previous, manual, picked = false, providers;
  function loadProviders(refresh) {
    if (providers && !refresh) return providers;
    const request = api(discoveryEndpoint);
    providers = request;
    const settled = () => { if (providers === request) providers = null; };
    request.then(settled,settled);
    return request;
  }

  function applyDraft(draft) {
    for (const name of names) field(name).value = draft?.[name] || '';
  }
  function clearSelection(platform) {
    field('loginState').value = '';
    field('accountId').value = '';
    field('key').disabled = false;
    field('url').readOnly = false;
    const pending = savedPending(platform);
    field('url').required = !pending;
    field('key').required = !pending && !(saved.hasKey && platform === saved.platform);
  }
  function savedPending(platform) {
    return saved.id && platform === saved.platform && platform !== 'YouTube' && platform !== 'Personalizado' && !saved.url && !saved.hasKey;
  }
  function updatePendingFields() {
    field('url').required = Boolean(field('key').value);
    field('key').required = Boolean(field('url').value);
  }
  function show(platform) {
    if (previous === platform) return;
    if (previous) {
      drafts.set(previous, picked ? manual : values());
      stop?.();
      applyDraft(drafts.get(platform) || {name:drafts.get(previous).name});
    }
    stop = null;
    previous = platform;
    picked = false;
    clearSelection(platform);
    const auth = element('div'), guide = manualGuide(platform);
    host.replaceChildren(auth, guide);
    if (platform === 'YouTube' || platform === 'Personalizado') return;
    stop = offerLogin(auth, platform, api, (account, state) => {
      if (!picked && account) manual = values();
      if (!account) {
        host.querySelector('[data-save-account]')?.remove();
        if (picked) applyDraft(manual);
        picked = false;
        clearSelection(platform);
        return;
      }
      picked = true;
      field('loginState').value = state;
      field('accountId').value = account.id;
      field('name').value = account.name.slice(0,100);
      field('channelUrl').value = account.channelUrl || '';
      field('producerUrl').value = destinations[platform][0];
      field('url').value = account.url || '';
      field('url').readOnly = Boolean(account.url);
      field('key').value = '';
      field('key').disabled = account.hasKey;
      field('key').required = !account.hasKey;
      if ((!saved.id || savedPending(platform)) && ['Facebook','Instagram'].includes(platform) && !account.hasKey && !account.url) {
        updatePendingFields();
        if (!saved.id && !host.querySelector('[data-save-account]')) {
          const add = element('button',saveAccountText[language()][0]);
          add.type = 'submit';
          add.className = 'primary';
          add.dataset.saveAccount = '';
          host.insertBefore(add, guide);
        }
        if (platform === 'Facebook') return account.hasPageToken === false
          ? authorizationText(language(), platform, 'missingToken')
          : tr('Ao guardar a página, o Streamland pede a chave de transmissão ao Facebook.');
        return saveAccountText[language()][1];
      }
    }, loadProviders, saved.id ? undefined : onConnected);
  }
  form.addEventListener('change', event => {
    if (event.target.name === 'platform' && event.target.checked) show(event.target.value);
  });
  form.addEventListener('input', event => {
    if (['url','key'].includes(event.target.name) && (host.querySelector('[data-save-account]') || savedPending(previous)) && !field('key').disabled) updatePendingFields();
  });
  show(field('platform').value);
}
