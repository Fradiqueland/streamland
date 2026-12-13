import fs from 'node:fs';
import path from 'node:path';
import {AppError} from './errors.mjs';

const limit=2*1024*1024;
const pngHeader=Buffer.from([137,80,78,71,13,10,26,10]);
const invalid=()=>new AppError('Imagem PNG ou JPG até 2 MB.');
function mimeType(bytes){
 if(bytes.length<16||bytes.length>limit)throw invalid();
 if(bytes.subarray(0,8).equals(pngHeader))return 'image/png';
 if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'image/jpeg';
 throw invalid();
}
function legacyImage(value){
 const match=typeof value==='string'&&value.length<=2800000&&/^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
 if(!match)throw invalid();
 const bytes=Buffer.from(match[2],'base64');
 if(mimeType(bytes)!==match[1]||bytes.toString('base64')!==match[2])throw invalid();
 return {bytes,mime:match[1]};
}
// Version 1.4 drafts can contain an embedded image without a known original path.
export function thumbnailReference(value){
 if(typeof value==='string'&&value.startsWith('data:')){legacyImage(value);return value;}
 if(typeof value!=='string'||value.length>4096||/[\x00-\x1f\x7f]/.test(value)||!/\.(?:png|jpe?g)$/i.test(value)||
    !(/^\//.test(value)||/^[a-z]:[\\/]/i.test(value)||/^\\\\[^\\?\\.][^\\]*\\[^\\]+\\/.test(value))||
    /^(?:\\\\|\/\/)[?.][\\/]/.test(value)||value.slice(2).includes(':')&&/^(?:[a-z]:|\\\\)/i.test(value))
  throw new AppError('Indique o caminho completo da miniatura original.');
 return value;
}
export async function readThumbnail(value){
 if(typeof value==='string'&&value.startsWith('data:'))return legacyImage(value);
 const file=thumbnailReference(value);
 if(!path.isAbsolute(file))throw new AppError('Miniatura indisponível. Volte a selecionar o ficheiro original.',404);
 let handle;
 try{
  handle=await fs.promises.open(file,fs.constants.O_RDONLY|fs.constants.O_NONBLOCK);
  const stat=await handle.stat();
  if(!stat.isFile()||stat.size<16||stat.size>limit)throw invalid();
  const buffer=Buffer.alloc(stat.size+1);
  let offset=0;
  while(offset<buffer.length){
   const {bytesRead}=await handle.read(buffer,offset,buffer.length-offset,offset);
   if(!bytesRead)break;
   offset+=bytesRead;
  }
  if(offset!==stat.size)throw new AppError('A miniatura mudou durante a leitura. Volte a tentar.');
  const bytes=buffer.subarray(0,offset),mime=mimeType(bytes);
  if(mime!==(/\.png$/i.test(file)?'image/png':'image/jpeg'))throw invalid();
  return {bytes,mime};
 }catch(error){
  if(error instanceof AppError)throw error;
  throw new AppError('Miniatura indisponível. Volte a selecionar o ficheiro original.',404);
 }finally{await handle?.close();}
}
export async function thumbnailPreview(file){
 const {bytes,mime}=await readThumbnail(file);
 return 'data:'+mime+';base64,'+bytes.toString('base64');
}
