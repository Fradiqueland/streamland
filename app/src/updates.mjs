import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {AppError} from './errors.mjs';
import {APP_VERSION} from './version.mjs';
const fail=message=>{throw new AppError(message);};
async function discardResponse(response){try{await response?.body?.cancel?.();}catch{}}
async function cachedPackageMatches(target, release, signal) {
 try {
  const before = await fs.promises.lstat(target);
  if (!before.isFile() || before.size !== release.bytes) return false;
  const digest = crypto.createHash('sha256');
  let bytes = 0;
  for await (const chunk of fs.createReadStream(target, {signal})) {
   bytes += chunk.length;
   if (bytes > release.bytes) return false;
   digest.update(chunk);
  }
  if (bytes !== release.bytes || digest.digest('hex') !== release.sha256) return false;
  const after = await fs.promises.lstat(target);
  return after.isFile() && after.size === bytes && after.dev === before.dev &&
    after.ino === before.ino && after.mtimeMs === before.mtimeMs;
 } catch (error) {
  if (signal.aborted) throw error;
  // A missing or unreadable cache entry may be replaced by a verified download.
  return false;
 }
}
export function httpsUrl(value){let url;try{url=new URL(value);}catch{fail('Indique um endereço HTTPS válido.');}if(url.protocol!=='https:'||url.username||url.password||url.hash)fail('O endereço de atualizações deve usar HTTPS, sem credenciais.');return url.href;}
export function newer(a,b){const parse=v=>{if(typeof v!=='string'||!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v))fail('Versão de atualização inválida.');return v.split('.').map(Number);};const x=parse(a),y=parse(b);for(let i=0;i<3;i++){if(x[i]!==y[i])return x[i]>y[i];}return false;}
export function releaseFormat(payload,platform){
 const extension=new URL(httpsUrl(payload.url)).pathname.match(/\.(msi|dmg|exe|pkg)$/i)?.[1].toLowerCase();
 const inferred=extension==='exe'?'nsis':extension||'zip';
 const format=payload.format??inferred;
 if(!(platform==='win32'?['zip','msi','nsis']:platform==='darwin'?['zip','dmg','pkg']:[]).includes(format))fail('Formato de atualização inválido.');
 return format;
}
export function verifyRelease(envelope,key,current,platform=process.platform){
 if(!envelope||typeof envelope.payload!=='string'||typeof envelope.signature!=='string'||envelope.payload.length>24000)fail('Manifesto de atualização inválido.');
 let publicKey,payload;try{publicKey=crypto.createPublicKey(key);if(publicKey.asymmetricKeyType!=='ed25519')throw Error();if(!crypto.verify(null,Buffer.from(envelope.payload,'base64'),publicKey,Buffer.from(envelope.signature,'base64')))throw Error();payload=JSON.parse(Buffer.from(envelope.payload,'base64').toString('utf8'));}catch{fail('A assinatura da atualização não corresponde à chave do editor.');}
 // Previously configured feeds may still publish the original signed product ID.
 if(!['streamland','go-streams'].includes(payload.product)||!['win32','darwin'].includes(payload.platform)||payload.platform!==platform||!Number.isSafeInteger(payload.bytes)||payload.bytes<1||payload.bytes>500*1024*1024||!/^[a-f0-9]{64}$/.test(payload.sha256))fail('Pacote de atualização inválido.');
 return {version:payload.version,url:httpsUrl(payload.url),format:releaseFormat(payload,platform),bytes:payload.bytes,sha256:payload.sha256,notes:String(payload.notes||'').slice(0,4000),available:newer(payload.version,current)};
}
export function validateUpdates(input){const feed=String(input.feed||'').trim(),publicKey=String(input.publicKey||'').trim();if(feed){httpsUrl(feed);try{if(crypto.createPublicKey(publicKey).asymmetricKeyType!=='ed25519')throw Error();}catch{fail('Indique a chave pública Ed25519 fornecida pelo editor.');}}else if(input.autoCheck)fail('Configure o canal de atualizações antes de ativar a verificação automática.');return {feed,publicKey,autoCheck:input.autoCheck===true};}
export class Updates {
 constructor(store,{version=APP_VERSION,platform=process.platform,fetcher=fetch}={}){this.platform=platform;this.store=store;this.version=version;this.fetcher=fetcher;this.timer=null;this.operation=null;this.controller=null;this.closing=false;this.status={state:'idle'};this.release=null;}
 save(input){if(this.operation)fail('Aguarde a operação de atualização terminar.');const {feed,publicKey}=validateUpdates(input);this.store.update(s=>{s.updates={feed,publicKey,autoCheck:input.autoCheck===true};});this.release=null;this.status={state:'idle'};this.startTimer();return this.state();}
 state(){return {...this.status,configured:Boolean(this.store.data.updates?.feed),current:this.version,release:this.release?{version:this.release.version,notes:this.release.notes,format:this.release.format,bytes:this.release.bytes,available:this.release.available}:null};}
 startTimer(){clearInterval(this.timer);this.timer=null;if(this.store.data.updates?.autoCheck&&!this.closing){this.timer=setInterval(()=>this.check().catch(()=>{}),24*60*60*1000);this.timer.unref?.();this.check().catch(()=>{});}}
 async check(){if(this.closing)fail('A aplicação está a encerrar.');if(this.operation)fail('Já existe uma verificação ou download em curso.');const config=this.store.data.updates;if(!config?.feed)fail('O projeto ainda não tem um canal de atualizações configurado.');this.status={state:'checking'};this.release=null;this.controller=new AbortController();const timeout=setTimeout(()=>this.controller?.abort(),15000);
 const work=(async()=>{let response;try{response=await this.fetcher(httpsUrl(config.feed),{signal:this.controller.signal,redirect:'error'});if(this.controller.signal.aborted||this.closing)throw Error();if(!response.ok)throw Error();const chunks=[];let bytes=0;for await(const chunk of response.body){if(this.controller.signal.aborted||this.closing)throw Error();bytes+=chunk.length;if(bytes>32768)throw Error();chunks.push(Buffer.from(chunk));}if(this.controller.signal.aborted||this.closing)throw Error();this.release=verifyRelease(JSON.parse(Buffer.concat(chunks).toString('utf8')),config.publicKey,this.version,this.platform);this.status={state:this.release.available?'available':'current',checked:new Date().toISOString()};return this.state();}catch(error){this.status={state:'error',error:error instanceof AppError?error.message:'Não foi possível verificar o canal de atualizações.'};throw new AppError(this.status.error);}finally{clearTimeout(timeout);await discardResponse(response);this.controller=null;}})();this.operation=work;try{return await work;}finally{this.operation=null;}}
 async download({reuseCached = false} = {}){if(this.closing)fail('A aplicação está a encerrar.');if(this.operation)fail('Já existe uma operação de atualização em curso.');if(!this.release?.available)fail('Verifique primeiro uma versão mais recente com assinatura válida.');const release={...this.release};const folder=path.join(this.store.directory,'updates');try{fs.mkdirSync(folder,{recursive:true});}catch{this.status={state:'error',error:'Não foi possível criar a pasta da atualização. Verifique o espaço e as permissões da pasta de dados.'};throw new AppError(this.status.error);}const target=path.join(folder,'Streamland-'+release.version+'.'+(release.format==='nsis'?'exe':release.format)),partial=path.join(folder,crypto.randomUUID()+'.part');this.status={state:'downloading',progress:0};this.controller=new AbortController();const timeout=setTimeout(()=>this.controller?.abort(),15*60*1000);
 const downloaded=()=>{this.status={state:'downloaded',version:release.version,format:release.format,package:target,progress:100};return this.state();};
 const work=(async()=>{let fd,response;try{
  const cached=reuseCached && await cachedPackageMatches(target,release,this.controller.signal);
  this.controller.signal.throwIfAborted();
  if(cached)return downloaded();
  response=await this.fetcher(release.url,{signal:this.controller.signal,redirect:'error'});if(this.controller.signal.aborted||this.closing)throw Error();if(!response.ok)throw Error();fd=fs.openSync(partial,'wx');const hash=crypto.createHash('sha256');let bytes=0;for await(const chunk of response.body){if(this.controller.signal.aborted||this.closing)throw Error();bytes+=chunk.length;if(bytes>release.bytes)throw Error();hash.update(chunk);let offset=0;const data=Buffer.from(chunk);while(offset<data.length){const written=fs.writeSync(fd,data,offset,data.length-offset);if(written<=0)throw Error('Update write made no progress.');offset+=written;}this.status.progress=Math.floor(bytes/release.bytes*100);}if(this.controller.signal.aborted||this.closing)throw Error();fs.fsyncSync(fd);fs.closeSync(fd);fd=null;if(bytes!==release.bytes||hash.digest('hex')!==release.sha256)fail('O pacote recebido não corresponde à assinatura verificada.');fs.renameSync(partial,target);return downloaded();}catch(error){this.status={state:'error',error:error instanceof AppError?error.message:'Não foi possível descarregar a atualização.'};throw new AppError(this.status.error);}finally{if(fd!==undefined&&fd!==null){try{fs.closeSync(fd);}catch{}}try{fs.unlinkSync(partial);}catch{}clearTimeout(timeout);await discardResponse(response);this.controller=null;}})();this.operation=work;try{return await work;}finally{this.operation=null;}}
 async shutdown(){this.closing=true;clearInterval(this.timer);this.controller?.abort();await this.operation?.catch(()=>{});}
}
