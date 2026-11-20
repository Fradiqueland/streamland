import {randomBytes, createHash} from 'node:crypto';
import {AppError} from './errors.mjs';

const service = 'https://contas.streamland.antoniofradique.net';
const supported = new Set(['Facebook', 'Instagram', 'Twitch', 'LinkedIn', 'TikTok', 'Restream', 'Amazon Live']);
const nonce = () => randomBytes(32).toString('base64url');
const expired = () => new AppError('A autorização expirou. Volte a ligar a conta.', 410);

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
  start(provider, port) {
    this.prune();
    if (!supported.has(provider)) throw new AppError('Plataforma indisponível.');
    if (this.sessions.size >= 32) throw new AppError('Feche as autorizações pendentes.', 429);
    const state = nonce(), verifier = nonce();
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const url = new URL('/start', service);
    url.search = new URLSearchParams({provider, state, challenge, port}).toString();
    this.sessions.set(state, {provider, verifier, status: 'waiting', expires: Date.now() + 600000});
    return {state, url: url.href};
  }
  get(state) {
    this.prune();
    const item = this.sessions.get(state);
    if (!item) throw expired();
    return item;
  }
  async callback(params) {
    const state = params.get('state'), item = this.get(state);
    if (item.status !== 'waiting') throw expired();
    if (params.get('cancelled') === '1') { delete item.verifier; item.status = 'cancelled'; return; }
    const ticket = params.get('ticket');
    if (!/^[A-Za-z0-9_-]{43}$/.test(ticket || '')) throw new AppError('Autorização inválida.');
    item.status = 'redeeming';
    item.controller = new AbortController();
    try {
      const result = await this.remote('/redeem', {method: 'POST',
        headers: {'Content-Type':'application/json'}, body: JSON.stringify({ticket, verifier:item.verifier}),
        signal:item.controller.signal}, Math.min(120000, Math.max(1, item.expires - Date.now())));
      if (this.get(state) !== item || result.provider !== item.provider || !Array.isArray(result.accounts)) throw expired();
      item.accounts = result.accounts.filter(a => a && typeof a.id === 'string' && a.id && typeof a.name === 'string');
      item.status = item.accounts.length ? 'ready' : 'empty';
      if (item.status === 'ready') item.expires = Date.now() + 600000;
    } catch (error) { item.status = 'failed'; throw error; }
    finally { delete item.verifier; delete item.controller; }
  }
  status(state) {
    const item = this.get(state);
    return {status:item.status, expires:item.expires, accounts:(item.accounts || []).map(({id,name,channelUrl,url,key}) =>
      ({id,name,channelUrl:channelUrl || '', url:url || '', hasKey:Boolean(key)}))};
  }
  selected(state, provider, accountId) {
    const item = this.get(state);
    const account = item.accounts?.find(a => a.id === accountId);
    if (item.status !== 'ready' || item.provider !== provider || !account) throw new AppError('Selecione uma conta autorizada.', 409);
    return account;
  }
}
