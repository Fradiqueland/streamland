export class AppError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Avoid passing credentials from encoder diagnostics to the UI or session history.
export function safeEncoderError(message, secrets, hidden, destination) {
  let result = String(message);
  for (const secret of secrets.filter(Boolean).sort((a,b) => b.length - a.length)) {
    result = result.replaceAll(secret, hidden);
  }
  return result.replace(/https?:\/\/[^\s'"]+/gi, '[source hidden]')
    .replace(/rtmps?:\/\/\S+/gi, destination)
    .replace(/(\bBearer\s+)[^\s'"]+/gi, '$1' + hidden)
    .replace(/(\b(?:access_token|refresh_token|stream_key|client_secret)["']?\s*[:=]\s*["']?)[^&\s"',}]+/gi, '$1' + hidden);
}
