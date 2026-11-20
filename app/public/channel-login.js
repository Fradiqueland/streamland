import {destinations, guideText} from './channel-guide.js';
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
    first.append(link(t[1], address), element('p', t[2]), element('strong', path));
    if (server) first.append(element('p', tr('Servidor RTMP / RTMPS') + ' · ' + server));
  } else first.textContent = t[5];
  steps.append(first, element('li', t[3]), element('li', t[4]));
  guide.append(steps);
  if (['TikTok','Instagram','LinkedIn','Amazon Live'].includes(platform)) guide.append(element('p', t[9]));
  return guide;
}

// The session belongs to this view. Switching platforms or closing the dialog
// invalidates any in-flight result and discards redeemed credentials on the server.
export function offerLogin(container, platform, api, onSelect) {
  const t = guideText(language()), endpoint = '/api/channel-login';
  let closed = false, timer, session;
  const active = () => !closed && container.isConnected && container.closest('dialog')?.open;
  const discard = state => { if (state) void api(endpoint + '/' + state, {}, 'DELETE').catch(() => {}); };
  function stop() {
    closed = true;
    clearTimeout(timer);
    discard(session);
    container.closest('dialog')?.removeEventListener('close', stop);
  }
  container.closest('dialog')?.addEventListener('close', stop, {once:true});
  function retry() {
    if (!active()) return;
    discard(session); session = null;
    const again = button(t[8]);
    again.onclick = begin;
    container.replaceChildren(element('p', t[10]), again);
  }
  async function poll() {
    if (!active()) return stop();
    try {
      const result = await api(endpoint + '/' + session);
      if (!active()) return;
      if (result.status === 'waiting' || result.status === 'redeeming') {
        timer = setTimeout(poll, 1100);
        return;
      }
      if (result.status !== 'ready') return retry();
      const label = element('label', t[7]), select = element('select');
      select.add(new Option(t[7], ''));
      result.accounts.forEach((a, index) => select.add(new Option(a.name + ' · ' + a.id, String(index))));
      select.onchange = () => onSelect(select.value === '' ? null : result.accounts[Number(select.value)], session);
      label.append(select);
      container.replaceChildren(label);
    } catch { retry(); }
  }
  async function begin() {
    container.replaceChildren();
    try {
      const flow = await api(endpoint, {provider: platform});
      if (!active()) { discard(flow.state); return; }
      session = flow.state;
      const next = link(t[11] + ' · ' + platform, flow.url);
      container.replaceChildren(next);
      next.focus();
      void poll();
    } catch { retry(); }
  }
  void api(endpoint + '/providers').then(({providers}) => {
    if (!active() || !providers.includes(platform)) return;
    const authorize = button(t[6] + ' · ' + platform);
    authorize.onclick = begin;
    container.replaceChildren(authorize);
  }).catch(() => {});
  return stop;
}

export function setupChannelLogin(form, saved, api) {
  const host = form.querySelector('[data-channel-login]');
  const field = name => form.elements.namedItem(name);
  let stop, previous;
  function show(platform) {
    stop?.();
    const auth = element('div');
    host.replaceChildren(auth, manualGuide(platform));
    field('loginState').value = '';
    field('accountId').value = '';
    const key = field('key');
    key.disabled = false;
    key.required = !(saved.hasKey && platform === saved.platform);
    if (previous && previous !== platform) {
      for (const name of ['key','url','producerUrl','channelUrl']) field(name).value = '';
    }
    previous = platform;
    if (platform === 'YouTube' || platform === 'Personalizado') return;
    const before = {};
    let picked = false;
    stop = offerLogin(auth, platform, api, (account, state) => {
      if (!picked) for (const name of ['name','channelUrl','url','key']) before[name] = field(name).value;
      picked = Boolean(account);
      field('loginState').value = account ? state : '';
      field('accountId').value = account?.id || '';
      field('name').value = account?.name || before.name;
      field('channelUrl').value = account?.channelUrl || (account ? '' : before.channelUrl);
      field('url').value = account?.url || (account ? '' : before.url);
      key.value = account ? '' : before.key;
      key.disabled = Boolean(account?.hasKey);
      key.required = !key.disabled && (picked || !(saved.hasKey && platform === saved.platform));
    });
  }
  form.addEventListener('change', e => { if (e.target.name === 'platform') show(e.target.value); });
  show(field('platform').value);
}
