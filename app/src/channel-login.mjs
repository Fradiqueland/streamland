import {randomBytes, createHash} from 'node:crypto';
import {AppError} from './errors.mjs';
import {authorizationText, facebookDiscoveryText} from '../public/channel-guide.js';

const service = 'https://contas.streamland.antoniofradique.net';
const supported = new Set(['Facebook', 'Instagram', 'Twitch', 'LinkedIn', 'TikTok', 'Restream', 'Amazon Live']);
const nonce = () => randomBytes(32).toString('base64url');
export const isAccountPlatform = platform => supported.has(platform);
const expired = () => new AppError('A autorização expirou. Volte a ligar a conta.', 410);

function facebookAccount(raw) {
  if (!raw || typeof raw !== 'object') return null;
  // Meta IDs are opaque decimal strings. Convert numbers only when exact.
  const id = typeof raw.id === 'string' ? raw.id.trim() :
    Number.isSafeInteger(raw.id) && raw.id > 0 ? String(raw.id) : '';
  if (!/^\d{1,32}$/.test(id)) return null;
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.replace(/[\x00-\x1f]/g,' ').trim().slice(0,160) : '';
  const pageToken = [raw.pageToken, raw.access_token].find(value =>
    typeof value === 'string' && value.length > 0 && value.length <= 10000 && !/\s/.test(value)) || '';
  let channelUrl = 'https://www.facebook.com/' + id;
  try {
    const address = new URL(raw.channelUrl || raw.link);
    if (address.href.length <= 2000 && address.protocol === 'https:' && ['www.facebook.com','facebook.com','m.facebook.com'].includes(address.hostname)
        && !address.username && !address.password && !address.port) channelUrl = address.href;
  } catch {}
  const pageUrl = pageToken ? channelUrl : 'https://www.facebook.com/' + id;
  return {id, name:name || 'Facebook · ' + id, pageToken, channelUrl:pageUrl, ...(channelUrl!==pageUrl ? {alternatePageUrl:channelUrl} : {}),
    url: typeof raw.url === 'string' ? raw.url : '', key: typeof raw.key === 'string' ? raw.key : ''};
}

// Only non-identifying summary fields cross into the desktop response. Keep
// unknown counts null so an old broker cannot appear to report zero Pages.
function facebookDiscovery(raw) {
  if (!raw || typeof raw !== 'object' || raw.version !== 3) return {version:0};
  const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 1000000 ? value : null;
  const granted = value => typeof value === 'boolean' ? value : null;
  const report = {
    version:3,
    listingGranted:granted(raw.listingGranted),
    businessGranted:granted(raw.businessGranted),
    selectedCount:count(raw.selectedCount),
    directCount:count(raw.directCount),
    businessCount:count(raw.businessCount),
    partial:raw.partial === true
  };
  for (const field of ['assignedCount','portfolioCount']) {
    if (Object.hasOwn(raw,field)) report[field] = count(raw[field]);
  }
  return report;
}

export class ChannelLogin {
  constructor(request = fetch) {
    this.request = request;
    this.sessions = new Map();
    this.lifetime = new AbortController();
    this.timer = setInterval(() => this.prune(), 60000);
    this.timer.unref();
  }
  close() {
    clearInterval(this.timer);
    this.lifetime.abort();
    this.sessions.clear();
  }
  get edition() {
    return new URL(service).hostname === 'streamland-teste.antoniofradique.net' ? 'sandbox' : 'production';
  }
  discard(state) {
    this.sessions.get(state)?.controller?.abort();
    this.sessions.delete(state);
  }
  prune() {
    for (const [state, item] of this.sessions) if (item.expires <= Date.now()) this.discard(state);
  }
  async remote(path, init, timeout = 8000) {
    const signals = [this.lifetime.signal, AbortSignal.timeout(timeout)];
    if (init?.signal) signals.push(init.signal);
    const response = await this.request(service + path, {
      ...init, redirect: 'error', signal: AbortSignal.any(signals)
    });
    if (!response.ok) throw new AppError('Não foi possível concluir a autorização.', 502);
    return response.json();
  }
  providers() {
    // Several open controls can ask concurrently. Release the request as soon
    // as it settles so a newly configured service is immediately discoverable.
    this.providerRequest ??= this.remote('/providers')
      .then(result => {
        if (!Array.isArray(result?.providers) || !result.providers.every(p => typeof p === 'string')) {
          throw new Error('Invalid provider list');
        }
        const providers = [...new Set(result.providers.filter(p => supported.has(p)))];
        this.lastDiscovery = {providers, expires:Date.now() + 60000};
        return {providers};
      })
      .catch(() => {
        if (this.lastDiscovery?.expires > Date.now() && this.lastDiscovery.providers.length) {
          return {providers:this.lastDiscovery.providers, available:false, stale:true};
        }
        return {providers:[], available:false};
      })
      .finally(() => { this.providerRequest = null; });
    return this.providerRequest;
  }
  start(provider, port, connect = false, locale = 'en', businessPages = false) {
    this.prune();
    if (!supported.has(provider)) throw new AppError('Plataforma indisponível.');
    if (this.sessions.size >= 32) throw new AppError('Feche as autorizações pendentes.', 429);
    const state = nonce(), verifier = nonce();
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const url = new URL('/start', service);
    url.search = new URLSearchParams({provider, state, challenge, port}).toString();
    if (provider === 'Facebook' && businessPages === true) url.searchParams.set('businessPages','1');
    this.sessions.set(state, {provider, verifier, connect, locale:typeof locale === 'string' && locale.length <= 10 ? locale : 'en', status: 'waiting', expires: Date.now() + 600000});
    return {state, url: url.href};
  }
  get(state) {
    this.prune();
    const item = this.sessions.get(state);
    if (!item) throw expired();
    return item;
  }
  async callback(params, connectAccounts) {
    const state = params.get('state'), item = this.get(state);
    if (item.status !== 'waiting') throw expired();
    const feedback = () => [
      authorizationText(item.locale, item.provider, item.status === 'failed' ? (item.diagnostic || item.status) : item.status, item.result),
      item.partial && ['ready','empty'].includes(item.status) ? authorizationText(item.locale,item.provider,'facebookPartial') : '',
      item.facebookDiscovery ? facebookDiscoveryText(item.locale,item.facebookDiscovery,item.result) : '',
      authorizationText(item.locale, item.provider, 'return')
    ].filter(Boolean).join(' ');
    const oauthError = params.get('error');
    if (params.get('cancelled') === '1' || oauthError === 'access_denied' || oauthError === 'user_cancelled_login' || oauthError === 'user_cancelled_authorize') {
      delete item.verifier;
      item.status = 'cancelled';
      return feedback();
    }
    if (item.provider === 'Facebook' && oauthError) {
      delete item.verifier;
      item.status = 'failed';
      item.diagnostic = 'facebookFailure';
      return feedback();
    }
    if (item.provider === 'LinkedIn' && oauthError) {
      delete item.verifier;
      item.status = 'failed';
      item.diagnostic = ['invalid_scope','unauthorized_scope_error'].includes(oauthError) ? 'linkedinScope'
        : oauthError === 'redirect_uri_mismatch' ? 'linkedinRedirect' : 'linkedinFailure';
      return feedback();
    }
    const ticket = params.get('ticket');
    if (!/^[A-Za-z0-9_-]{43}$/.test(ticket || '')) throw new AppError('Autorização inválida.');
    item.status = 'redeeming';
    item.controller = new AbortController();
    try {
      const result = await this.remote('/redeem', {method: 'POST',
        headers: {'Content-Type':'application/json'}, body: JSON.stringify({ticket, verifier:item.verifier}),
        signal:item.controller.signal}, Math.min(120000, Math.max(1, item.expires - Date.now())));
      if (this.get(state) !== item || result.provider !== item.provider || !Array.isArray(result.accounts)) throw expired();
      const accounts = new Map();
      const facebook = item.provider === 'Facebook';
      if (facebook) {
        item.facebookDiscovery = facebookDiscovery(result.facebookDiscovery);
        if (result.partial === true || result.complete === false || result.paging?.next || item.facebookDiscovery.partial) item.partial = true;
      }
      for (const raw of result.accounts) {
        const account = facebook ? facebookAccount(raw) : raw;
        if (!account || typeof account.id !== 'string' || !account.id.trim() || typeof account.name !== 'string') {
          if (facebook) item.partial = true;
          continue;
        }
        const previous = accounts.get(account.id);
        if (!previous || (facebook && !previous.pageToken && account.pageToken)) accounts.set(account.id,account);
      }
      if (item.partial) {
        item.diagnostic = 'facebookPartial';
        if (item.facebookDiscovery?.version === 3) item.facebookDiscovery.partial = true;
      }
      item.accounts = [...accounts.values()];
      if (item.connect && item.accounts.length) {
        const signal=item.controller.signal;
        const run=()=>{signal.throwIfAborted();return connectAccounts(item,signal);};
        const work=(this.connectionQueue || Promise.resolve()).then(run);
        this.connectionQueue=work.catch(()=>{});
        item.result=await work;
        if (facebook) item.result.facebookDiscovery = item.facebookDiscovery;
        if (item.partial) item.result.partial=true;
        item.accounts=[];
        item.status='connected';
      } else item.status = item.accounts.length ? 'ready' : 'empty';
      if (item.status === 'ready' || item.status === 'connected') item.expires = Date.now() + 600000;
      return feedback();
    } catch (error) {
      item.status = 'failed';
      item.accounts = [];
      if (item.provider === 'Facebook') {
        item.diagnostic = 'facebookFailure';
        return feedback();
      }
      throw error;
    } finally { delete item.verifier; delete item.controller; }
  }
  status(state) {
    const item = this.get(state);
    return {status:item.status, expires:item.expires, ...(item.facebookDiscovery?{facebookDiscovery:item.facebookDiscovery}:{}), ...(item.partial?{partial:true}:{}), ...(item.diagnostic?{diagnostic:item.diagnostic}:{}), ...(item.result?{result:item.result}:{}), ...(item.firstChannelId?{firstChannelId:item.firstChannelId}:{}), accounts:(item.accounts || []).map(({id,name,channelUrl,url,key,pageToken}) =>
      ({id,name,channelUrl:channelUrl || '', url:url || '', hasKey:Boolean(key), ...(item.provider==='Facebook'?{hasPageToken:Boolean(pageToken)}:{})}))};
  }
  selected(state, provider, accountId) {
    const item = this.get(state);
    const account = item.accounts?.find(a => a.id === accountId);
    if (item.status !== 'ready' || item.provider !== provider || !account) throw new AppError('Selecione uma conta autorizada.', 409);
    return account;
  }
}
