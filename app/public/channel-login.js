import {destinations, guideText, loginText, helpPages, platformInstructions} from './channel-guide.js';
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
export function offerLogin(container, platform, api, onSelect, loadProviders = () => api('/api/channel-login/providers')) {
  const t = guideText(language()), labels = loginText(language()), endpoint = '/api/channel-login';
  const [checking, offline, unconfigured] = discoveryMessages[language()] || discoveryMessages.en;
  const meta = platform === 'Facebook' || platform === 'Instagram';
  const title = t[6] + ' · ' + platform;
  const dialog = container.closest('dialog');
  let closed = false, pollTimer, expiryTimer, session, picked = false, attempt = 0;
  const active = () => !closed && dialog?.open && dialog.contains(container);
  const discard = state => { if (state) void api(endpoint + '/' + state, {}, 'DELETE').catch(() => {}); };

  function release() {
    clearTimeout(pollTimer);
    clearTimeout(expiryTimer);
    discard(session);
    session = null;
  }
  function stop() {
    closed = true;
    release();
    dialog?.removeEventListener('close', stop);
  }
  dialog?.addEventListener('close', stop, {once:true});

  function showAction(message, busy = false) {
    const action = button(title);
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
    if (!active() || state !== session) return;
    try {
      const result = await api(endpoint + '/' + state);
      if (!active() || state !== session) return;
      if (result.status === 'waiting' || result.status === 'redeeming') {
        pollTimer = setTimeout(() => poll(state), 1100);
        return;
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
        onSelect(account, state);
        message.textContent = account && container.closest('[data-channel-login]') ? (account.hasKey ? labels.key : labels.manual) : '';
      };
      label.append(select);
      const cancel = button(tr('Cancelar'));
      cancel.onclick = () => reset('');
      const another = button(title);
      another.dataset.accountAuthorize = '';
      another.onclick = () => { reset(''); void check(true); };
      container.replaceChildren(label,message,cancel,another);
    } catch { if (active() && state === session) reset(t[10]); }
  }
  async function prepare(focusLink, version, message) {
    showAction(message || checking, true);
    try {
      const flow = await api(endpoint, {provider:platform});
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
        const status = element('p', labels.wait);
        status.setAttribute('role','status');
        const cancel = button(tr('Cancelar'));
        cancel.onclick = () => reset('');
        container.querySelector('[role=status]')?.remove();
        container.append(waiting,status,cancel);
        void poll(flow.state);
      };
      const notice = element('p',message);
      notice.setAttribute('role','status');
      container.replaceChildren(authorize,...(message ? [notice] : []));
      if (focusLink) authorize.focus();
    } catch { if (active() && version === attempt) reset(t[10]); }
  }
  async function check(explicit) {
    const version = ++attempt;
    if (meta || explicit) showAction(checking, explicit);
    let info;
    try { info = await loadProviders(explicit); }
    catch { info = {available:false}; }
    if (!active() || version !== attempt) return;
    if (info?.providers?.includes(platform) || (meta && explicit && info?.available === false)) {
      return prepare(explicit, version, info.available === false ? offline : '');
    }
    if (meta) showAction(info?.available === false ? offline : unconfigured);
    else container.replaceChildren();
  }
  void check(false);
  return stop;
}

export function setupChannelLogin(form, saved, api) {
  const host = form.querySelector('[data-channel-login]');
  const field = name => form.elements.namedItem(name);
  const names = ['name','url','key','channelUrl','producerUrl'];
  const drafts = new Map();
  const values = () => Object.fromEntries(names.map(name => [name,field(name).value]));
  let stop, previous, manual, picked = false, providers;
  function loadProviders(refresh) {
    if (providers && !refresh) return providers;
    const request = api('/api/channel-login/providers');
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
    field('key').required = !(saved.hasKey && platform === saved.platform);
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
    const auth = element('div');
    host.replaceChildren(auth, manualGuide(platform));
    if (platform === 'YouTube' || platform === 'Personalizado') return;
    stop = offerLogin(auth, platform, api, (account, state) => {
      if (!picked && account) manual = values();
      if (!account) {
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
    }, loadProviders);
  }
  form.addEventListener('change', event => {
    if (event.target.name === 'platform' && event.target.checked) show(event.target.value);
  });
  show(field('platform').value);
}
