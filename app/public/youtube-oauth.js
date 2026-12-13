import {tr} from './i18n.js';
import {escapeHtml as esc} from './studio-ui.js';

const desktopJsonError = 'Escolha o JSON de um cliente OAuth do tipo Aplicação para computador no Google Cloud.';
const credentialsError = 'Verifique o Client ID no JSON da aplicação para computador.';

export function googleSetupFields({clientId = '', hasClientSecret = false} = {}) {
  const link = (url,label) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${esc(tr(label))}</a>`;
  const api = link('https://console.cloud.google.com/apis/library/youtube.googleapis.com', 'Ativar a YouTube Data API v3');
  const clients = link('https://console.cloud.google.com/auth/clients', 'Criar cliente OAuth para computador');
  return `<p>${api} · ${clients}</p>
    <p class="form-hint">${esc(tr('No mesmo projeto Google Cloud, crie um cliente do tipo Aplicação para computador e descarregue o JSON.'))}</p>
    <label>${esc(tr('Importar e guardar JSON do Google'))}<input type="file" data-google-credentials accept=".json,application/json"></label>
    <label>OAuth Client ID<input name="clientId" value="${esc(clientId)}" required maxlength="256" autocomplete="off" spellcheck="false" dir="ltr"></label>
    <label>OAuth Client Secret (${esc(tr('opcional'))})<input name="clientSecret" type="password" maxlength="500" autocomplete="new-password" dir="ltr" placeholder="${hasClientSecret ? esc(tr('Guardado — deixe vazio para manter')) : ''}"></label>`;
}

export async function saveGoogleDesktopFile(input, api) {
  const file = input.files?.[0];
  if (!file) return null;
  try {
    if (file.size > 65536) throw Error(tr(desktopJsonError));
    let config;
    try { config = JSON.parse((await file.text()).replace(/^\uFEFF/, '')); }
    catch { throw Error(tr(desktopJsonError)); }
    if (!config?.installed || config.web || typeof config.installed !== 'object' || Array.isArray(config.installed)) {
      throw Error(tr(desktopJsonError));
    }
    const {client_id:clientId, client_secret:clientSecret = ''} = config.installed;
    if (typeof clientId !== 'string' || !clientId.trim() || typeof clientSecret !== 'string') {
      throw Error(tr(credentialsError));
    }
    const accounts = await api('/api/chat/settings', {provider:'YouTube', clientId, clientSecret}, 'PUT');
    return accounts.YouTube;
  } finally {
    input.value = '';
  }
}
