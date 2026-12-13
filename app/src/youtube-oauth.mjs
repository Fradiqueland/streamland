import {AppError} from './errors.mjs';

export const youtubeScope = 'https://www.googleapis.com/auth/youtube.force-ssl';
export const googleErrors = {
  client: 'Verifique o ID e o segredo do cliente OAuth no ficheiro JSON da aplicação de computador.',
  redirect: 'A Google recusou o endereço de retorno. Importe as credenciais de uma aplicação de computador.',
  denied: 'A Google não concedeu autorização. Se o projeto estiver em teste, confirme que esta conta é um utilizador de teste.',
  policy: 'A política da organização Google bloqueou esta autorização. Contacte o administrador da conta.',
  expired: 'A autorização Google expirou ou foi revogada. Inicie novamente a autorização.',
  api: 'Ative a YouTube Data API v3 no projeto Google Cloud destas credenciais.',
  scope: 'Conceda ao Streamland a permissão pedida para gerir o canal do YouTube.',
  channel: 'A conta Google escolhida não apresentou um canal do YouTube. Escolha a conta ou o canal de marca pretendido.',
  quota: 'O projeto atingiu um limite da YouTube Data API. Tente novamente mais tarde.',
  offline: 'Volte a autorizar a conta para permitir ao Streamland renovar a sessão do YouTube.',
  unknown: 'Não foi possível concluir a autorização do YouTube. Volte a iniciar a ligação.'
};

const providerReasons = {
  invalid_client:'client', unauthorized_client:'client', deleted_client:'client',
  redirect_uri_mismatch:'redirect', access_denied:'denied', admin_policy_enforced:'policy',
  org_internal:'policy', invalid_grant:'expired', invalid_scope:'scope',
  insufficientPermissions:'scope', ACCESS_TOKEN_SCOPE_INSUFFICIENT:'scope',
  accessNotConfigured:'api', SERVICE_DISABLED:'api', youtubeSignupRequired:'channel',
  quotaExceeded:'quota', dailyLimitExceeded:'quota', rateLimitExceeded:'quota'
};
const statuses = {client:400, redirect:400, expired:401, offline:401, quota:429, unknown:502};

// Never return Google's raw description, which can contain request details.
export function googleFailure(value, fallback = 'unknown') {
  const error = value?.error;
  const reasons = typeof error === 'string' ? [error] : [
    ...(Array.isArray(error?.errors) ? error.errors.map(item => item?.reason) : []),
    ...(Array.isArray(error?.details) ? error.details.map(item => item?.reason) : [])
  ];
  const known = reasons.find(reason => typeof reason === 'string' && Object.hasOwn(providerReasons,reason));
  let category = known ? providerReasons[known] : fallback;
  if (error === 'invalid_request' && /client_secret/i.test(value.error_description || '')) category = 'client';
  return new AppError(googleErrors[category], statuses[category] || 403);
}

export function verifyYoutubeScope(tokens) {
  if (tokens.scope === undefined) return; // Some refresh responses omit unchanged scopes.
  const scopes = typeof tokens.scope === 'string' ? tokens.scope.split(/\s+/) : [];
  if (!scopes.includes(youtubeScope) && !scopes.includes('https://www.googleapis.com/auth/youtube')) {
    throw new AppError(googleErrors.scope, 403);
  }
}

export const googleClientId = /^\d+(?:-[a-zA-Z0-9_-]+)?\.apps\.googleusercontent\.com$/;
