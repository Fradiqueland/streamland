import {sameLocalFile} from './media-paths.mjs';
import {downloaderEnvironment,youtubeFailure} from './tool-paths.mjs';
import {StringDecoder} from 'node:string_decoder';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { AppError } from './errors.mjs';
import { stopProcessTree, spawnOwnedTool } from './processes.mjs';
import {probe,toolsFor,runProcess} from './core.mjs';

const folderError = 'Não foi possível guardar o vídeo nesta pasta. Escolha outra pasta ou verifique o espaço e as permissões.';

function writableDirectory(directory) {
  try {
    if (typeof directory !== 'string' || !path.isAbsolute(directory) || /[\x00-\x1f]/.test(directory)) throw Error();
    if (!fs.statSync(directory).isDirectory()) throw Error();
    fs.accessSync(directory, fs.constants.W_OK);
    return fs.realpathSync(directory);
  } catch { throw new AppError(folderError); }
}

export function downloadName(title, fallback) {
  let name = (title || '').replace(/[<>:"/\\|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g,' ').trim().replace(/\.mp4$/i,'').replace(/[. ]+$/,'');
  if (!name || !name.replace(/\./g,'')) return fallback;
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\s*\.|$)/i.test(name)) name = '_' + name;
  // Leave room for a numbered suffix and extension, without splitting Unicode characters.
  let stem = '';
  for (const char of name) {
    if (Buffer.byteLength(stem + char) > 240) break;
    stem += char;
  }
  return stem.replace(/[. ]+$/,'') || fallback;
}

async function saveVideo(source, directory, stem) {
  // Never replace an existing file, even when two downloads finish together.
  for (let n = 1; n <= 9999; n++) {
    const file = path.join(directory, stem + (n === 1 ? '' : ' (' + n + ')') + '.mp4');
    if (file === source) return source;
    try {
      try { await fs.promises.link(source, file); }
      catch (error) {
        if (error.code === 'EEXIST') throw error;
        // Different volumes and some removable drives do not support hard links.
        await fs.promises.copyFile(source, file, fs.constants.COPYFILE_EXCL);
      }
      return file;
    } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  throw new AppError(folderError);
}

export function videoUrl(value) {
  let url; try { url = new URL(value); } catch { throw new AppError('Introduza um URL de vídeo válido.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !['youtube.com','www.youtube.com','m.youtube.com','youtu.be','www.youtu.be'].includes(url.hostname)) throw new AppError('Utilize uma ligação HTTPS de um vídeo do YouTube.');
  const id = url.hostname.endsWith('youtu.be') ? url.pathname.slice(1) : url.pathname === '/watch' ? url.searchParams.get('v') : /^\/(shorts|live|embed)\/([\w-]{11})\/?$/.exec(url.pathname)?.[2];
  if (!/^[\w-]{11}$/.test(id || '')) throw new AppError('Escolha um vídeo individual, não uma playlist ou canal.');
  return `https://www.youtube.com/watch?v=${id}`;
}
export class Downloads {
  constructor(studio, { spawnProcess = spawn, settings = () => studio.store.data.settings } = {}) {
    this.settings = settings;
    this.studio = studio; this.store = studio.store; this.spawn = spawnProcess; this.active = new Map(); this.closing = false; this.manualImports=new Map();
    this.store.update(s => {
      s.downloads ||= [];
      for(const d of s.downloads)if(d.status==='completed'&&!d.path&&/^[\w-]+$/.test(d.id)){
        const previous=s.media.find(m=>m.id===d.mediaId),file=path.join(this.store.directory,'downloads',d.id,'video.mp4');
        if(fs.existsSync(file)){d.path=file;if(previous){d.duration=previous.duration;d.width=previous.width;d.height=previous.height;d.size=previous.size;}d.thumbnail=false;}
      }
      for(const d of s.downloads){
        if(d.status!=='completed'||!d.path)continue;
        const media=s.media.find(m=>m.id===d.mediaId&&!m.source);
        if(media&&!media.downloadUrl&&sameLocalFile(media.path,d.path)){
          try{media.downloadUrl=videoUrl(d.url);}catch{}
        }
      }
      for (const d of s.downloads) if (['running','validating','importing','cancelling'].includes(d.status)) { d.status = 'interrupted'; d.error = 'O download foi interrompido ao fechar a aplicação.'; }
    });
  }
  update(id, values) {
    try { this.store.update(s => { const item = s.downloads.find(d => d.id === id); if (item) Object.assign(item, values); }); }
    catch(error) { const op=this.active.get(id);if(op)this.persistenceFailure(id,op);throw error; }
  }
  stopOwned(op) {
    if(!op.killing)op.killing=stopProcessTree(op.child).catch(()=>false);
    return op.killing;
  }
  persistenceFailure(id,op) {
    if(op.persistenceError)return;
    op.persistenceError=true;clearTimeout(op.timer);
    const item=this.store.data.downloads.find(d=>d.id===id);
    // Keep the previous disk state intact and expose the failure in this running session.
    if(item)Object.assign(item,{status:'error',persistenceError:true,ended:new Date().toISOString(),error:'Não foi possível guardar o estado do download. Os ficheiros locais foram preservados; verifique o espaço e as permissões da pasta de dados.'});
    if(op.child)this.stopOwned(op).then(stopped=>{op.treeStopped=stopped;if(!stopped)this.complete(id,op,'error','');});
    else if(!op.completing)queueMicrotask(()=>this.complete(id,op,'error',''));
  }
  markImported(id,mediaId) {
    try{this.store.update(s=>{
      const download=s.downloads.find(d=>d.id===id),media=s.media.find(m=>m.id===mediaId);
      if(download&&media&&!media.source){download.mediaId=mediaId;media.downloadUrl=download.url;}
    });}catch(error){const op=this.active.get(id);if(op)this.persistenceFailure(id,op);throw error;}
  }
  async prepareLibraryCopy(url) {
    // Reuse completed files, including downloads started from Tools.
    let entry;
    while (!this.closing) {
      entry = this.store.data.downloads.find(d=>d.url===url && d.status==='completed' && d.path && fs.existsSync(d.path));
      if (entry) break;
      entry = this.store.data.downloads.find(d=>d.url===url && this.active.has(d.id));
      if (!entry && this.active.size >= 2) {
        await Promise.race([...this.active.values()].map(op=>op.done));
        continue;
      }
      entry ||= this.start({url,addToLibrary:false});
      await this.active.get(entry.id)?.done;
      entry = this.store.data.downloads.find(d=>d.id===entry.id);
      if (entry?.status !== 'completed') throw new AppError(entry?.error || 'O download foi interrompido.');
      break;
    }
    if (this.closing) throw new AppError('A aplicação está a encerrar.');
    const metadata = await probe(entry.path, toolsFor(this.store.data.settings).ffprobe);
    return {...metadata,title:entry.title,thumbnail:false};
  }
  async pickDirectory(picker) {
    const initial = this.selectedDirectory || this.store.data.downloadDirectory || '';
    const directory = await picker({kind:'downloads', directory:fs.existsSync(initial) ? initial : ''});
    if (directory === null) return null;
    this.selectedDirectory = writableDirectory(directory);
    return this.selectedDirectory;
  }
  start(input) {
    if (this.closing) throw new AppError('A aplicação está a encerrar.', 409);
    const url = videoUrl(input.url);
    if (this.active.size >= 2) throw new AppError('Aguarde um dos dois downloads em curso.', 409);
    const duplicate = this.store.data.downloads.find(d => d.url === url && (this.active.has(d.id) || (d.status === 'completed' && ((d.path&&fs.existsSync(d.path))||this.store.data.media.some(m => m.id === d.mediaId && fs.existsSync(m.path))))));
    if (duplicate || this.store.data.media.some(m=>!m.source&&m.downloadUrl===url&&fs.existsSync(m.path))) throw new AppError('Este vídeo já foi descarregado ou está em curso.', 409);
    const saved = this.store.data.downloadDirectory || '';
    const destination = input.directory ?? saved;
    if (destination !== '' && destination !== saved && destination !== this.selectedDirectory) throw new AppError(folderError);
    if (destination && writableDirectory(destination) !== destination) throw new AppError(folderError);
    const id = crypto.randomUUID(); const directory = path.join(this.store.directory, 'downloads', id); fs.mkdirSync(directory, { recursive: true });
    const entry = { id, url, status: 'running', progress: 0, created: new Date().toISOString(), ended: null, mediaId: null, addToLibrary:input.addToLibrary!==false, error: '' };
    this.store.update(s => { s.downloadDirectory = destination; s.downloads.push(entry); });
    const op = { directory, destination, fallbackTitle:'YouTube ' + new URL(url).searchParams.get('v'), cancelled: false, child: null }; op.done = new Promise(resolve => { op.resolve = resolve; }); this.active.set(id,op);
    const settings = this.settings();
    const args = ['--ignore-config','--no-playlist','--no-cache-dir','--no-warnings','--newline','--no-simulate','--progress','--progress-template','download:PROGRESS:%(progress._percent_str)s','--print','after_move:TITLE:%(title)s','--max-filesize','5G','--restrict-filenames','-f','bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b','--merge-output-format','mp4','--recode-video','mp4','--paths',directory,'-o','video.%(ext)s'];
    let child;
    try {
      const ffmpeg=toolsFor(settings).ffmpeg;
      if(path.isAbsolute(ffmpeg))args.push('--ffmpeg-location',ffmpeg);
      args.push('--encoding','utf-8','--no-plugin-dirs','--js-runtimes',`node:${process.execPath}`,'--no-remote-components','--',url);
      child = spawnOwnedTool(toolsFor(settings).ytdlp, args, { windowsHide: true, shell: false, stdio: ['ignore','pipe','pipe'],env:downloaderEnvironment() },{spawnProcess:this.spawn}); op.child = child;
    }
    catch { this.complete(id,op,'error','Não foi possível iniciar as ferramentas de download. Extraia a aplicação completa ou reveja os caminhos nas Definições.'); return this.store.data.downloads.find(d=>d.id===id); }
    let lastProgress = -1, buffer = '', processError = false;
    op.timer = setTimeout(() => { op.timeout = true; this.stopOwned(op); }, 6*60*60*1000);
    const decoder=new StringDecoder('utf8');
    const consume=chunk=>{
      buffer += chunk; const lines = buffer.split(/\r?\n/); buffer = lines.pop().slice(-2000);
      for (const line of lines) {
        if (line.startsWith('TITLE:')) { op.title = line.slice(6).replace(/[\x00-\x1f]/g,' ').trim().slice(0,200); this.update(id,{title:op.title}); }
        const match = /PROGRESS:\s*(\d+(?:\.\d+)?)%/.exec(line);
        if (match) { const progress = Math.max(0,Math.min(99,Math.floor(Number(match[1])))); if (progress !== lastProgress) { lastProgress = progress; this.update(id,{progress}); } }
      }
    };
    child.stdout.on('data',chunk=>{if(op.persistenceError)return;try{consume(decoder.write(chunk));}catch{this.persistenceFailure(id,op);}});
    child.stderr.on('data',chunk=>{op.lastError=(op.lastError||'').concat(chunk.toString()).slice(-3000);}); // Remote messages can contain signed URLs; never persist them.
    child.on('error', () => { processError = true; });
    child.on('close', code => { try{if(!op.persistenceError){consume(decoder.end());if(buffer)consume('\n');}}catch{this.persistenceFailure(id,op);}this.finalize(id,op,code,processError).catch(() => this.complete(id,op,'error','Não foi possível concluir a importação do vídeo.')); });
    return entry;
  }
  async finalize(id,op,code,processError) {
    if(this.active.get(id)!==op)return;
    if(op.killing)op.treeStopped=await op.killing;
    op.child = null;
    if(op.persistenceError)return this.complete(id,op,'error','');
    if (op.cancelled || this.closing) return this.complete(id,op,'cancelled','');
    if (code !== 0 || processError || op.timeout) return this.complete(id,op,'error',processError ? 'yt-dlp indisponível. Extraia a aplicação completa ou reveja o caminho nas Definições.' : op.timeout ? 'O download excedeu seis horas.' : youtubeFailure(op.lastError||''));
    clearTimeout(op.timer);this.update(id,{status:'validating'});
    const output = path.join(op.directory,'video.mp4');
    if (!fs.existsSync(output)) return this.complete(id,op,'error','O download não produziu um vídeo MP4.');
    const tools=toolsFor(this.store.data.settings);let metadata;
    try{metadata=await probe(output,tools.ffprobe);}catch{return this.complete(id,op,'error','O ficheiro descarregado não contém um vídeo válido.');}
    if(op.cancelled||this.closing)return this.complete(id,op,'cancelled','');
    const title = op.title || op.fallbackTitle;
    this.update(id,{title,thumbnail:false});
    try{await runProcess(tools.ffmpeg,['-v','error','-protocol_whitelist','file,pipe','-ss','0','-i',output,'-frames:v','1','-vf','scale=480:-2','-y',path.join(op.directory,'thumb.jpg')]);this.update(id,{thumbnail:true});}catch{}
    if(op.persistenceError)return this.complete(id,op,'error','');
    if(op.cancelled||this.closing)return this.complete(id,op,'cancelled','');
    let file;
    try {
      if (op.destination && writableDirectory(op.destination) !== op.destination) throw new AppError(folderError);
      file = await saveVideo(output, op.destination || op.directory, downloadName(title, op.fallbackTitle));
      metadata.modified = fs.statSync(file).mtimeMs;
    } catch { return this.complete(id,op,'error',folderError); }
    this.update(id,{...metadata,path:file,linkedVideo:Boolean(op.destination)});
    if (file !== output) await fs.promises.unlink(output).catch(()=>{});
    if(!this.store.data.downloads.find(d=>d.id===id)?.addToLibrary)return this.complete(id,op,'completed','');
    this.update(id,{status:'importing'});
    // A failed library import must not remove a successful download.
    try {
      const result = await this.studio.importMedia([file]);
      if (!result.imported.length) return this.complete(id,op,'completed','O vídeo foi descarregado, mas não foi possível validá-lo.');
      if (op.title) this.studio.renameMedia(result.imported[0],op.title);
      this.markImported(id,result.imported[0]);
    } catch { return this.complete(id,op,'completed','Não foi possível concluir a importação do vídeo.'); }
    return this.complete(id,op,'completed','');
  }
  complete(id,op,status,error) {
    if (this.active.get(id)!==op||op.completing) return;
    op.completing=true;
    clearTimeout(op.timer);
    try { if(!op.persistenceError)this.update(id,{status,error,ended:new Date().toISOString(),...(status==='completed'?{progress:100}:{})}); }
    catch { /* update exposes a persistence error; capacity must still be released. */ }
    if (!op.persistenceError && status !== 'completed' && op.treeStopped !== false && !this.store.data.media.some(m => path.dirname(m.path) === op.directory)) {
      const base = path.resolve(this.store.directory,'downloads') + path.sep;
      const target = path.resolve(op.directory);
      if (target.startsWith(base) && path.basename(target) === id) { try { fs.rmSync(target,{recursive:true,force:true}); } catch {} }
    }
    this.active.delete(id); op.resolve();
  }
  cancel(id) { const op = this.active.get(id); if (!op) throw new AppError('O download já terminou.',409); if(!op.child)throw new AppError('O vídeo já foi descarregado e está a terminar a importação.',409); if(op.cancelled)return; op.cancelled = true; try{this.update(id,{status:'cancelling'});}finally{this.stopOwned(op);} }
  async addToLibrary(id) {
    if(this.closing)throw new AppError('A aplicação está a encerrar.',409);
    const d=this.store.data.downloads.find(d=>d.id===id);if(!d||d.status!=='completed'||!d.path)throw new AppError('Download indisponível.',404);
    const existing=this.store.data.media.find(m=>m.id===d.mediaId);if(existing)return {id:existing.id};
    this.importing ||= new Set();if(this.importing.has(id))throw new AppError('Aguarde a importação em curso.',409);this.importing.add(id);let resolve;const done=new Promise(r=>{resolve=r;});this.manualImports.set(id,done);
    try{const result=await this.studio.importMedia([d.path]);if(!result.imported[0])throw new AppError(result.errors[0]?.message||'Não foi possível importar o vídeo.');this.studio.renameMedia(result.imported[0],d.title||'Vídeo descarregado');this.markImported(id,result.imported[0]);return{id:result.imported[0]};}finally{this.importing.delete(id);this.manualImports.delete(id);resolve();}
  }
  file(id,thumbnail=false){
    const d=this.store.data.downloads.find(d=>d.id===id);if(!d||d.status!=='completed'||!d.path)throw new AppError('Download indisponível.',404);
    const directory=path.resolve(this.store.directory,'downloads',id),base=path.resolve(this.store.directory,'downloads')+path.sep;
    const linked = d.linkedVideo === true && path.isAbsolute(d.path) && /\.(mp4|mkv|mov|webm|avi|m4v|ts)$/i.test(d.path);
    const internal = path.dirname(path.resolve(d.path)) === directory && /^[^/\\:\x00-\x1f]+\.mp4$/i.test(path.basename(d.path));
    if(!directory.startsWith(base)||(!linked&&!internal))throw new AppError('Ficheiro de download inválido.',400);
    return thumbnail?path.join(directory,'thumb.jpg'):d.path;
  }
  remove(id) { if(this.importing?.has(id))throw new AppError('Aguarde a importação terminar.',409);if(this.active.has(id))throw new AppError('Cancele o download antes de o retirar da lista.',409);if(!this.store.data.downloads.some(d=>d.id===id))throw new AppError('Download não encontrado.',404);this.store.update(s=>{s.downloads=s.downloads.filter(d=>d.id!==id);}); }
  async shutdown() { this.closing = true; const operations = [...this.active.values()]; for (const [id,op] of this.active) if(op.child){try{this.cancel(id);}catch{this.persistenceFailure(id,op);}} await Promise.all([...operations.map(op => op.done),...this.manualImports.values()]); }
}
