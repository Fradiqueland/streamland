import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const appRoot=fileURLToPath(new URL('../',import.meta.url));
// yt-dlp invokes process.execPath for JavaScript challenges. In the desktop
// edition that executable is Electron, so its child must start as Node rather
// than opening another application window. Do not change the GUI's environment.
export function downloaderEnvironment({env=process.env,electron=process.versions.electron}={}) {
  return electron?{...env,ELECTRON_RUN_AS_NODE:'1'}:env;
}
export function ytdlpPath(settings={}, {root=appRoot,platform=process.platform}={}) {
  if(settings.ytdlp)return settings.ytdlp;
  if(['win32','darwin','linux'].includes(platform)){
    const file=path.join(root,'vendor','yt-dlp',platform,platform==='win32'?'yt-dlp.exe':'yt-dlp');
    try{if(fs.statSync(file).isFile())return file;}catch{}
  }
  if(fs.existsSync(path.join(root,'runtime')))throw Error('Bundled yt-dlp is missing. Extract the complete application folder again.');
  return 'yt-dlp';
}

export function mediaToolPath(name,settings={}, {root=appRoot,platform=process.platform,arch=process.arch}={}) {
  if(!['ffmpeg','ffprobe'].includes(name))throw Error('Unsupported media tool');
  if(settings[name])return settings[name];
  const target=platform==='win32'?'win32-x64':platform+'-'+arch;
  const file=path.join(root,'runtime',target,name+(platform==='win32'?'.exe':''));
  try{if(fs.statSync(file).isFile())return file;}catch{}
  if(fs.existsSync(path.join(root,'runtime')))throw Error('Bundled '+name+' is missing. Extract the complete application folder again.');
  return name;
}

// Return a user-facing category only. Tool output can include signed URLs.
export function youtubeFailure(stderr) {
  if (/sign in|login required|private video|age.restricted|members.only/i.test(stderr)) return 'O YouTube exige autenticação ou restringiu o acesso a este vídeo.';
  if (/no such option|javascript runtime|challenge solving failed/i.test(stderr)) return 'Verifique a versão do yt-dlp e o motor JavaScript nas ferramentas do Streamland.';
  if (/not available in your country|has been removed|video unavailable|not available in your region/i.test(stderr)) return 'Este vídeo foi removido ou está indisponível nesta região.';
  if (/429|too many requests/i.test(stderr)) return 'O YouTube limitou os pedidos. Tente novamente mais tarde.';
  if (/timed out|unable to connect|temporary failure|unable to resolve/i.test(stderr)) return 'Não foi possível contactar o YouTube. Verifique a ligação à Internet.';
  if (/requested format is not available|no video formats found/i.test(stderr)) return 'O YouTube não disponibilizou um formato de áudio e vídeo compatível para esta ligação.';
  return 'O yt-dlp não conseguiu obter o vídeo. Verifique a disponibilidade e a versão da ferramenta.';
}
