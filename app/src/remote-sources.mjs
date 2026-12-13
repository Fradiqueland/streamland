import {APP_VERSION} from './version.mjs';
import {ytdlpPath,mediaToolPath,downloaderEnvironment,youtubeFailure} from './tool-paths.mjs';
import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {AppError} from './errors.mjs';

const invalid=()=>new AppError('Use a public HTTPS MP4 link or an individual YouTube video.');
const unavailableTracks = 'O YouTube não disponibilizou um formato de áudio e vídeo compatível para esta ligação.';
const unreadableTracks = 'Não foi possível ler as pistas de vídeo e áudio desta ligação.';
const probeErrors = {
  tool: 'Não foi possível executar o FFprobe. Verifique as ferramentas nas definições.',
  access: 'A origem recusou o acesso ao vídeo.',
  gone: 'O vídeo já não está disponível na origem.',
  limited: 'O limite de pedidos de leitura foi atingido. Tente novamente mais tarde.',
  network: 'Não foi possível contactar a origem do vídeo. Verifique a ligação à Internet.',
  tracks: 'O vídeo do YouTube não contém as pistas de vídeo e áudio necessárias para transmitir.',
  mp4: 'Não foi possível ler o vídeo MP4 remoto. Verifique a ligação do vídeo, a ligação à Internet e o formato.'
};
export function remoteReadFailure(stderr, fallback = unreadableTracks) {
  const status = /(?:HTTP error|Server returned) (\d{3})\b/i.exec(stderr)?.[1];
  if (status === '401' || status === '403') return probeErrors.access;
  if (status === '404' || status === '410') return probeErrors.gone;
  if (status === '429') return probeErrors.limited;
  if (['503','504'].includes(status) || /connection timed out|connection refused/i.test(stderr)) return probeErrors.network;
  return fallback;
}
const videoFormats = ['bv[ext=mp4][vcodec^=avc1][protocol=https]', 'bv[ext=mp4][protocol=https]', 'bv[ext=webm][protocol=https]'];
const audioFormats = ['ba[ext=m4a][protocol=https]', 'ba[ext=mp4][protocol=https]', 'ba[ext=webm][protocol=https]'];
const youtubeFormats = `b[ext=mp4][protocol=https]/(${videoFormats.join('/')})+(${audioFormats.join('/')})`;
const probeFormats = 'mov,matroska,webm';
const youtubeTrackTypes = {
  video: {mp4:'video/mp4', webm:'video/webm'},
  audio: {m4a:'audio/mp4', mp4:'audio/mp4', webm:'audio/webm'}
};

function youtubeTrack(format, role, commonHeaders) {
  if (!format || format.protocol !== 'https' || !format.url || format.has_drm) throw new AppError(unavailableTracks);
  const url = new URL(format.url);
  if (!Object.hasOwn(youtubeTrackTypes[role],format.ext) || url.protocol !== 'https:' || url.username || url.password || url.port ||
      !(url.hostname === 'googlevideo.com' || url.hostname.endsWith('.googlevideo.com'))) throw new AppError(unavailableTracks);
  const codec = role === 'audio' ? format.acodec : format.vcodec;
  if (typeof codec !== 'string' || !codec || codec === 'none') throw new AppError(unavailableTracks);
  // Without an extractor format ID, never serve a changed URL to an old range reader.
  const formatId = String(format.format_id || crypto.createHash('sha256').update(url.href).digest('hex'));
  return {url:url.href, headers:mediaHeaders({...commonHeaders,...format.http_headers}), codec, mime:youtubeTrackTypes[role][format.ext], formatId};
}

function youtubeSource(info) {
  if (info.is_live || info.is_upcoming || ['is_live','is_upcoming','post_live'].includes(info.live_status) || !(Number.isFinite(info.duration) && info.duration > 0)) throw new AppError(unavailableTracks);
  const title = String(info.title || 'YouTube video').replace(/[\x00-\x1f]/g,' ').slice(0,200);
  if (Array.isArray(info.requested_formats)) {
    const formats = info.requested_formats;
    if (formats.length !== 2) throw new AppError(unavailableTracks);
    const video = youtubeTrack(formats.find(f=>f.acodec==='none'), 'video', info.http_headers);
    const audio = youtubeTrack(formats.find(f=>f.vcodec==='none'), 'audio', info.http_headers);
    return {video,audio,title,duration:info.duration};
  }
  if (info.ext !== 'mp4' || !info.acodec || info.acodec === 'none') throw new AppError(unavailableTracks);
  return {...youtubeTrack(info, 'video', info.http_headers),title,duration:info.duration};
}
function abortable(work,signal,discard) {
  return new Promise((resolve,reject)=>{
    const abort=()=>{signal.removeEventListener('abort',abort);reject(new AppError('Remote source cancelled.'));};
    signal.addEventListener('abort',abort,{once:true});
    Promise.resolve(work).then(value=>{signal.removeEventListener('abort',abort);if(signal.aborted){discard?.(value);abort();}else resolve(value);},error=>{signal.removeEventListener('abort',abort);reject(error);});
    if(signal.aborted)abort();
  });
}
function requestedRange(value) {
  if(value===undefined)return null;
  const match=typeof value==='string'&&value.length<=100&&/^bytes=(\d*)-(\d*)$/.exec(value);
  if(!match||!match[1]&&!match[2])throw new AppError('Invalid range.',416);
  const start=match[1]?Number(match[1]):null,end=match[2]?Number(match[2]):null;
  if(start!==null&&!Number.isSafeInteger(start)||end!==null&&!Number.isSafeInteger(end)||start!==null&&end!==null&&end<start||start===null&&end===0)throw new AppError('Invalid range.',416);
  return start===null?{suffix:end}:{start,end};
}
function validatePartial(upstream,requested) {
  if(upstream.statusCode!==206)return null;
  const fail=()=>{throw new AppError('Remote source returned an invalid byte range.',502);};
  const match=/^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(String(upstream.headers['content-range']||''));
  if(!match)fail();
  const start=Number(match[1]),end=Number(match[2]),total=match[3]==='*'?null:Number(match[3]);
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<start||!Number.isSafeInteger(end-start+1)||total!==null&&(!Number.isSafeInteger(total)||end>=total))fail();
  const length=upstream.headers['content-length'];
  if(length!==undefined&&(!/^\d+$/.test(String(length))||Number(length)!==end-start+1))fail();
  if(requested?.start!==undefined&&(start!==requested.start||requested.end!==null&&end>requested.end))fail();
  if(requested?.suffix!==undefined&&(end-start+1>requested.suffix||total!==null&&(start!==Math.max(0,total-requested.suffix)||end!==total-1)))fail();
  return end-start+1;
}
function exactRangeBytes(expected) {
  let bytes=0;
  return new Transform({
    transform(chunk,encoding,done){bytes+=chunk.length;if(bytes>expected)done(new AppError('Remote source returned an invalid byte count.',502));else done(null,chunk);},
    flush(done){done(bytes===expected?null:new AppError('Remote source returned an incomplete byte range.',502));}
  });
}
export function sourceUrl(value) {
  if(typeof value!=='string'||value.length>4000||/[\x00-\x20]/.test(value))throw invalid();
  let u;try{u=new URL(value);}catch{throw invalid();}
  if(u.protocol!=='https:'||u.username||u.password||(u.port&&u.port!=='443')||u.hash)throw invalid();
  if(['youtube.com','www.youtube.com','m.youtube.com','music.youtube.com','youtu.be','www.youtu.be','www.youtube-nocookie.com','youtube-nocookie.com'].includes(u.hostname)){
    if (u.hostname.endsWith('youtube-nocookie.com') && !u.pathname.startsWith('/embed/')) throw invalid();
    const id=u.hostname.endsWith('youtu.be')?u.pathname.slice(1):u.pathname==='/watch'?u.searchParams.get('v'):/^\/(?:shorts|live|embed)\/([\w-]{11})\/?$/.exec(u.pathname)?.[1];
    if(!/^[\w-]{11}$/.test(id||''))throw invalid();
    return {source:'youtube',path:`https://www.youtube.com/watch?v=${id}`};
  }
  // Finite MP4 sources only: manifests can introduce additional, untrusted URLs.
  if(!/\.mp4$/i.test(u.pathname))throw invalid();
  return {source:'https',path:u.href};
}
export function publicAddress(address) {
  if(net.isIP(address)!==4)return false; // Fail closed for IPv6 and mapped/transition ranges.
  const [a,b,c]=address.split('.').map(Number);
  return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===168||b===0||b===2)||a===100&&b>=64&&b<=127||a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113);
}
export function mediaHeaders(input={}) {
  const output={};
  for(const [name,value] of Object.entries(input||{})){
    const key=name.toLowerCase();
    if(!['user-agent','accept','accept-language','referer','origin'].includes(key)||typeof value!=='string'||value.length>2000||/[^\x20-\x7e]/.test(value))continue;
    if(['referer','origin'].includes(key)){
      let u;try{u=new URL(value);}catch{continue;}
      if(u.protocol!=='https:'||u.username||u.password||u.port||!['youtube.com','www.youtube.com'].includes(u.hostname))continue;
    }
    output[key]=value;
  }
  return output;
}
async function resolveAddresses(host,lookup,signal,timeout) {
  if(signal?.aborted)throw new AppError('Remote source cancelled.');
  let timer,abort;
  try{
    return await Promise.race([
      Promise.resolve().then(()=>lookup(host,{family:4,all:true})),
      new Promise((resolve,reject)=>{
        timer=setTimeout(()=>reject(new AppError('Remote DNS lookup timed out.')),timeout);
        abort=()=>reject(new AppError('Remote source cancelled.'));
        signal?.addEventListener('abort',abort,{once:true});
      })
    ]);
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}
export async function publicTarget(value,lookup=dns.lookup,{signal,timeout=15000}={}) {
  let u;try{u=new URL(value);}catch{throw invalid();}
  if(u.protocol!=='https:'||u.username||u.password||(u.port&&u.port!=='443'))throw invalid();
  const records=await resolveAddresses(u.hostname,lookup,signal,timeout);
  if(!records.length||records.some(r=>!publicAddress(r.address)))throw new AppError('Private and reserved network addresses are not allowed.');
  return {url:u,address:records[0].address};
}
export async function openRemote(value,{range,signal,headers,lookup=dns.lookup,request=https.request,timeout=15000}={}) {
  for(let hop=0;hop<6;hop++){
    if(signal?.aborted)throw new AppError('Remote source cancelled.');
    const {url,address}=await publicTarget(value,lookup,{signal,timeout});
    const response=await new Promise((resolve,reject)=>{
      if(signal?.aborted)return reject(new AppError('Remote source cancelled.'));
      let timer,settled=false;
      const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);};
      const finish=(error,stream)=>{if(settled){stream?.destroy();return;}settled=true;cleanup();if(error)reject(error);else resolve(stream);};
      const abort=()=>{const error=new AppError('Remote source cancelled.');finish(error);req.destroy(error);};
      const req=request(url,{method:'GET',agent:false,signal,headers:{'user-agent':`Streamland/${APP_VERSION}`,...mediaHeaders(headers),'accept-encoding':'identity',...(range?{Range:range}:{})},lookup:(_host,options,cb)=>options.all?cb(null,[{address,family:4}]):cb(null,address,4)},stream=>finish(null,stream));
      req.setTimeout(timeout,()=>req.destroy(new Error('Remote source timed out.')));
      req.once('error',error=>finish(error));
      if(!settled){signal?.addEventListener('abort',abort,{once:true});timer=setTimeout(()=>{const error=new AppError('Remote source timed out.');finish(error);req.destroy(error);},timeout);}
      if(signal?.aborted)abort();else req.end();
    });
    if([301,302,303,307,308].includes(response.statusCode)){
      const location=response.headers.location;response.destroy();if(!location)throw invalid();
      value=new URL(location,url).href;continue;
    }
    return response;
  }
  throw new AppError('Too many redirects from the video source.');
}
export class RemoteSources {
  constructor({base,settings,execute,open=openRemote}) {
    this.base=base;this.settings=settings;this.execute=execute;this.open=open;this.entries=new Map();this.entriesByToken=new Map();this.requests=new Set();this.closed=false;this.probes=0;this.muxing=0;
  }
  entry(media) {
    if(this.closed)throw new AppError('Remote sources are shutting down.',503);
    const source=sourceUrl(media.path);
    let entry=this.entries.get(source.path);
    if (!entry) {
      entry={...source,token:crypto.randomBytes(32).toString('hex'),resolved:null,at:0};
      this.entries.set(source.path,entry);
      this.entriesByToken.set(entry.token,entry);
    }
    return entry;
  }
  input(media) {const e=this.entry(media);return `${this.base}/source/${e.token}`;}
  trackInputs(entry, resolved) {
    const base = `${this.base}/source/${entry.token}`;
    if (entry.source !== 'youtube') return [base];
    return (resolved.audio ? ['video','audio'] : ['muxed']).map(role=>{
      const track = role === 'muxed' ? resolved : resolved[role];
      const format = track.formatId ? '?format=' + encodeURIComponent(track.formatId) : '';
      return base+'/'+role+format;
    });
  }
  async inputs(media) {
    const entry = this.entry(media);
    return this.trackInputs(entry, await this.resolve(entry));
  }
  inputsChanged(media, inputs) {
    if (media.source !== 'youtube') return false;
    const entry = this.entries.get(sourceUrl(media.path).path);
    if (!entry?.resolved) return false;
    const current = this.trackInputs(entry,entry.resolved);
    return current.length !== inputs.length || current.some((input,index)=>input !== inputs[index]);
  }
  // Resolve only the next item's temporary addresses, without reading any media.
  async prepareNext(media) {
    if (media.source !== 'youtube' || this.closed) return;
    await this.resolve(this.entry(media),false,75000);
  }
  async resolve(entry,force=false,minimumLifetime=0) {
    if(entry.source==='https')return {url:entry.path};
    // A late rejection of an old signed URL must not discard a newer shared resolution.
    if(force&&(force===true||entry.resolved===force)){entry.at=0;entry.resolved=null;}
    if(entry.resolved&&Date.now()-entry.at+minimumLifetime<5*60*1000)return entry.resolved;
    if(entry.pending)return entry.pending;
    // Install the shared promise before tool-path checks can fail synchronously.
    entry.pending=Promise.resolve().then(async()=>{
      try{
        const settings=this.settings();
        const {stdout}=await this.execute(ytdlpPath(settings),['--ignore-config','--no-playlist','--no-cache-dir','--no-plugin-dirs','--no-remote-components','--js-runtimes',`node:${process.execPath}`,'--skip-download','--dump-single-json','--no-warnings','--socket-timeout','15','--retries','1','-f',youtubeFormats,'--',entry.path],{timeout:45000,maxBytes:4*1024*1024,signal:this.controller.signal,env:downloaderEnvironment(),classifyError:youtubeFailure});
        entry.resolved=youtubeSource(JSON.parse(stdout));
        entry.at=Date.now();
        return entry.resolved;
      }catch(error){
        if (error instanceof AppError) throw error;
        if (/Bundled yt-dlp is missing/.test(error.message)) throw new AppError('O yt-dlp incluído na aplicação está em falta.');
        throw new AppError(unavailableTracks);
      }
      finally{entry.pending=null;}
    });
    return entry.pending;
  }
  controller=new AbortController();
  async serveMuxed(req, res, entry, resolved, signal) {
    const headers = {'Content-Type':'video/mp4','Cache-Control':'no-store','Accept-Ranges':'none','X-Content-Type-Options':'nosniff'};
    if (req.method === 'HEAD') {res.writeHead(200,headers);res.end();return;}
    // Library previews have one HTML video input. Deliver a fragmented MP4 over
    // stdout. Broadcasts and probes read the two independently seekable tracks.
    const args = ['-nostdin','-hide_banner','-loglevel','error'];
    for (const input of this.trackInputs(entry,resolved)) {
      args.push('-protocol_whitelist','http,tcp','-format_whitelist',probeFormats,'-rw_timeout','15000000','-i',input);
    }
    args.push('-map','0:v:0','-map','1:a:0');
    if (/^(avc1|h264)/i.test(resolved.video.codec)) args.push('-c:v','copy');
    else args.push('-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-g','60');
    args.push('-c:a',/^(mp4a|aac)/i.test(resolved.audio.codec)?'copy':'aac',
      '-movflags','+frag_keyframe+empty_moov+default_base_moof','-frag_duration','1000000','-f','mp4','pipe:1');
    const child = spawn(mediaToolPath('ffmpeg',this.settings()),args,{shell:false,windowsHide:true,stdio:['ignore','pipe','ignore']});
    const finished = new Promise(resolve=>{
      child.once('error',()=>resolve(false));
      child.once('close',code=>resolve(code===0));
    });
    const stop = ()=>{if(child.exitCode===null && !child.killed)child.kill('SIGKILL');};
    signal.addEventListener('abort',stop,{once:true});
    try {
      if(signal.aborted)stop();
      for await (const bytes of child.stdout) {
        if(signal.aborted) throw new AppError('Remote source cancelled.');
        if(!res.headersSent)res.writeHead(200,headers);
        if(!res.write(bytes))await once(res,'drain',{signal});
      }
      if(!await finished || !res.headersSent)throw new AppError(unreadableTracks,502);
      res.end();
    } finally {
      signal.removeEventListener('abort',stop);
      stop();
      await finished;
    }
  }
  async serve(req,res,entry,role,formatId) {
    if(this.closed)throw new AppError('Remote sources are shutting down.',503);
    if(!['GET','HEAD'].includes(req.method))throw new AppError('Method not allowed.',405);
    if(this.requests.size>=32)throw new AppError('Too many active remote reads. Try again shortly.',429);
    const range=req.headers.range,requested=requestedRange(range);
    const controller=new AbortController();let finish;controller.done=new Promise(resolve=>{finish=resolve;});this.requests.add(controller);
    const abort=()=>{if(!res.writableFinished)controller.abort();};res.once('close',abort);
    if(res.destroyed)controller.abort();
    let upstream,rejectedSource,track;
    try{
      for(let attempt=0;attempt<2;attempt++){
        if(controller.signal.aborted)throw new AppError('Remote source cancelled.');
        const resolved=await abortable(this.resolve(entry,rejectedSource),controller.signal);
        if(controller.signal.aborted)throw new AppError('Remote source cancelled.');
        if (!role && resolved.audio) {
          if (this.muxing>=4) throw new AppError('Too many active remote reads. Try again shortly.',429);
          this.muxing++;
          try{return await this.serveMuxed(req,res,entry,resolved,controller.signal);}
          finally{this.muxing--;}
        }
        track = role==='video'||role==='audio' ? resolved[role] : resolved;
        if (!track?.url || formatId && track.formatId!==formatId) throw new AppError(unreadableTracks,409);
        try {
          upstream=await abortable(this.open(track.url,{range,signal:controller.signal,headers:track.headers}),controller.signal,response=>response?.destroy());
        } catch (error) {
          if (/timed out/i.test(error.message) || ['ENOTFOUND','EAI_AGAIN','ECONNREFUSED','ECONNRESET','ETIMEDOUT','ENETUNREACH','EHOSTUNREACH'].includes(error.code)) throw new AppError(probeErrors.network,504);
          throw error;
        }
        if(![401,403,410].includes(upstream.statusCode)||entry.source!=='youtube'||attempt)break;
        rejectedSource=resolved;upstream.destroy();
      }
      if(![200,206,416].includes(upstream.statusCode)){
        const status=upstream.statusCode;
        if([401,403].includes(status))throw new AppError(probeErrors.access,403);
        if([404,410].includes(status))throw new AppError(probeErrors.gone,410);
        if(status===429)throw new AppError(probeErrors.limited,429);
        if([503,504].includes(status))throw new AppError(probeErrors.network,status);
        throw new AppError('Remote source unavailable. Check the link and your Internet connection.',502);
      }
      const expectedBytes=validatePartial(upstream,requested);
      const type=String(upstream.headers['content-type']||'').split(';')[0].toLowerCase();
      const encoding=String(upstream.headers['content-encoding']||'identity').trim().toLowerCase();
      if(upstream.statusCode!==416&&encoding!=='identity')throw new AppError('The video source must return uncompressed MP4 bytes.',415);
      const mime=track.mime||'video/mp4';
      const allowedTypes=mime.endsWith('/webm')?['audio/webm','video/webm']:['video/mp4','application/mp4',...(role==='audio'?['audio/mp4','audio/x-m4a']:[])];
      if(upstream.statusCode!==416&&![...allowedTypes,'application/octet-stream','binary/octet-stream'].includes(type))throw new AppError(entry.source==='youtube'?unreadableTracks:'The link must return an MP4 video, not a webpage or playlist.',415);
      const headers={'Content-Type':mime,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
      for(const key of ['content-length','content-range','accept-ranges'])if(upstream.headers[key])headers[key]=upstream.headers[key];
      res.writeHead(upstream.statusCode,headers);
      if(req.method==='HEAD'){upstream.destroy();res.end();}else if(expectedBytes!==null)await pipeline(upstream,exactRangeBytes(expectedBytes),res,{signal:controller.signal});else await pipeline(upstream,res,{signal:controller.signal});
    }finally{upstream?.destroy();res.removeListener('close',abort);this.requests.delete(controller);finish();}
  }
  async handle(req,res) {
    const url=new URL(req.url,this.base);
    const match=/^\/source\/([a-f0-9]{64})(?:\/(video|audio|muxed))?$/.exec(url.pathname);
    const entry=match&&this.entriesByToken.get(match[1]);
    if(!entry)throw new AppError('Source not found.',404);
    return this.serve(req,res,entry,match[2],url.searchParams.get('format'));
  }
  // The title and duration can be available even when the CDN rejects the media.
  // Never expose or store a track URL, a request header or a stream token.
  youtubeDetails(path) {
    const source = this.entries.get(path)?.resolved;
    return source?.title && source.duration > 0 ? {title:source.title, duration:source.duration} : null;
  }
  async probe(media) {
    if(this.probes>=2)throw new AppError('Wait for the current remote video checks to finish.',429);
    this.probes++;
    try{return await this.probeSource(media);}finally{this.probes--;}
  }
  async probeSource(media) {
    const entry=this.entry(media);
    let resolved=await this.resolve(entry);
    const youtube=entry.source==='youtube';
    const fallback=youtube?unreadableTracks:probeErrors.mp4;
    let command;
    try {command=mediaToolPath('ffprobe',this.settings());}
    catch {throw new AppError(probeErrors.tool);}
    const inspect=async input=>{
      try {
        const {stdout}=await this.execute(command,['-v','warning','-protocol_whitelist','http,tcp','-format_whitelist',youtube?probeFormats:'mov','-rw_timeout','15000000','-show_format','-show_streams','-of','json',input],{timeout:45000,signal:this.controller.signal,classifyError:stderr=>remoteReadFailure(stderr,fallback)});
        return JSON.parse(stdout);
      } catch(error) {
        if(error.code==='ENOENT'||/^Não foi possível executar /.test(error.message))throw new AppError(probeErrors.tool);
        if(error.message==='Operação cancelada.'||error.message==='A operação excedeu o tempo disponível.'||Object.values(probeErrors).includes(error.message))throw new AppError(error.message);
        throw new AppError(fallback);
      }
    };
    for(let attempt=0;;attempt++){
      const inputs=this.trackInputs(entry,resolved);
      const results=await Promise.allSettled(inputs.map(inspect));
      // Finish both reads before deciding whether a CDN refresh invalidated this
      // selection. Never combine the previous video probe with the new audio.
      if(this.inputsChanged(entry,inputs)){
        if(attempt)throw new AppError(fallback);
        resolved=entry.resolved;
        continue;
      }
      const failure=results.find(result=>result.status==='rejected');
      if(failure)throw failure.reason;
      const [info,sound]=results.map(result=>result.value);
      const v=info?.streams?.find?.(s=>s?.codec_type==='video'),a=(sound||info)?.streams?.find?.(s=>s?.codec_type==='audio');
      if(youtube&&(!v||!a))throw new AppError(probeErrors.tracks);
      const duration=[info?.format?.duration,v?.duration,resolved.duration].map(Number).find(value=>Number.isFinite(value)&&value>0);
      if(!v||!duration||!Number.isFinite(v.width)||v.width<=0||!Number.isFinite(v.height)||v.height<=0)throw new AppError(fallback);
      const [num,den]=String(v.avg_frame_rate||'0/1').split('/').map(Number);
      let name=new URL(entry.path).pathname.split('/').pop();try{name=decodeURIComponent(name);}catch{}
      return {source:entry.source,path:entry.path,title:resolved.title||name.slice(0,200),duration,width:v.width,height:v.height,fps:den?num/den:0,codec:v.codec_name,pixelFormat:v.pix_fmt,timeBase:v.time_base,audio:a?{codec:a.codec_name,rate:a.sample_rate,channels:a.channels,layout:a.channel_layout}:null,size:0,thumbnail:false};
    }
  }
  async shutdown() {this.closed=true;this.controller.abort();const reads=[...this.requests];for(const c of reads)c.abort();await Promise.allSettled([...this.entries.values()].map(e=>e.pending).filter(Boolean).concat(reads.map(c=>c.done)));this.entries.clear();this.entriesByToken.clear();}
}
