import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {promisify} from 'node:util';
import {pipeline} from 'node:stream/promises';
import {AppError} from './errors.mjs';

const magic = Buffer.from('STREAMLAND-MIGRATION\x01');
const derive = promisify(crypto.scrypt);
const headerSize = magic.length + 16 + 12;
const tagSize = 16;
const manifestLimit = 64 * 1024 * 1024;
const maxAsset = 16 * 1024 * 1024;
const archiveLimit = 1024 * 1024 * 1024;
const invalid = () => new AppError('Palavra-passe incorreta ou ficheiro de migração inválido.');
function password(value) {
  if (typeof value !== 'string' || value.length < 10 || value.length > 1024) throw new AppError('Use uma palavra-passe com pelo menos 10 caracteres.');
  return value;
}
function catalogSize(rows) {
  if (!Array.isArray(rows) || rows.length > 100000) throw invalid();
  const names = new Set();
  let total = 0;
  for (const row of rows) {
    if (!row || typeof row.name !== 'string' || !/^blob-[1-9]\d{0,8}$/.test(row.name) || names.has(row.name) ||
        !Number.isSafeInteger(row.size) || row.size < 0 || row.size > maxAsset) throw invalid();
    names.add(row.name);
    total += row.size;
  }
  return total;
}
export async function writeMigrationArchive(file, {manifest, files}, pass) {
  password(pass);
  const rows = files.map(({name,path: source}) => ({name,size:fs.statSync(source).size}));
  const metadata = Buffer.from(JSON.stringify({manifest,files:rows}));
  const total = catalogSize(rows);
  if (metadata.length > manifestLimit || metadata.length + total + 4 + headerSize + tagSize > archiveLimit) throw new AppError('O ficheiro de migração excede o limite permitido.');
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const header = Buffer.concat([magic,salt,iv]);
  const key = await derive(pass,salt,32);
  try {
    const cipher = crypto.createCipheriv('aes-256-gcm',key,iv);
    cipher.setAAD(header);
    await fs.promises.writeFile(file,Buffer.concat([header,Buffer.alloc(tagSize)]),{flag:'wx',mode:0o600});
    async function* contents() {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(metadata.length);
      yield length;
      yield metadata;
      for (const [index, entry] of files.entries()) {
        let length = 0;
        for await (const chunk of fs.createReadStream(entry.path)) {
          length += chunk.length;
          if (length > rows[index].size) throw new AppError('Um ficheiro foi alterado durante a exportação.');
          yield chunk;
        }
        if (length !== rows[index].size) throw new AppError('Um ficheiro foi alterado durante a exportação.');
      }
    }
    await pipeline(contents(),cipher,fs.createWriteStream(file,{flags:'a'}));
    const handle = await fs.promises.open(file,'r+');
    try { await handle.write(cipher.getAuthTag(),0,tagSize,headerSize); await handle.sync(); }
    finally { await handle.close(); }
  } finally { key.fill(0); metadata.fill(0); }
}

// Bound each read regardless of how the HTTP body was fragmented. Unauthenticated
// cleartext stays in the private staging area. It can never select a filesystem path.
class ByteReader {
  constructor(input) { this.iterator=input[Symbol.asyncIterator](); this.chunk=Buffer.alloc(0); }
  async take(max) {
    while (!this.chunk.length) {
      const next = await this.iterator.next();
      if (next.done) return null;
      this.chunk=Buffer.from(next.value);
    }
    const bytes=this.chunk.subarray(0,max);
    this.chunk=this.chunk.subarray(bytes.length);
    return bytes;
  }
  async exact(size) {
    const bytes=Buffer.alloc(size);
    let offset=0;
    while (offset<size) {
      const chunk=await this.take(size-offset);
      if (!chunk) throw invalid();
      chunk.copy(bytes,offset);
      offset+=chunk.length;
    }
    return bytes;
  }
}
export async function readMigrationArchive(input,stage,pass) {
  password(pass);
  const source = new ByteReader(input);
  const header=await source.exact(headerSize), tag=await source.exact(tagSize);
  if (!header.subarray(0,magic.length).equals(magic)) throw invalid();
  const salt=header.subarray(magic.length,magic.length+16);
  const key=await derive(pass,salt,32);
  try {
    const decipher=crypto.createDecipheriv('aes-256-gcm',key,header.subarray(-12));
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    async function* decrypt() {
      let size=headerSize+tagSize;
      for (let chunk; (chunk=await source.take(128*1024)); ) {
        size+=chunk.length;
        if (size>archiveLimit) throw invalid();
        yield decipher.update(chunk);
      }
      try { yield decipher.final(); } catch { throw invalid(); }
    }
    const clear=new ByteReader(decrypt());
    const size=(await clear.exact(4)).readUInt32BE();
    if (!size || size>manifestLimit) throw invalid();
    const metadata=await clear.exact(size);
    let catalog;
    try { catalog=JSON.parse(metadata.toString('utf8')); } catch { throw invalid(); } finally { metadata.fill(0); }
    if (catalogSize(catalog?.files)+size+4+headerSize+tagSize>archiveLimit) throw invalid();
    const staged=new Map();
    for (const [index,row] of catalog.files.entries()) {
      const local=path.join(stage,String(index));
      const output=await fs.promises.open(local,'wx',0o600);
      try {
        let remaining=row.size;
        while (remaining) {
          const bytes=await clear.take(remaining);
          if (!bytes) throw invalid();
          await output.writeFile(bytes);
          remaining-=bytes.length;
        }
      } finally { await output.close(); }
      staged.set(row.name,local);
    }
    if (await clear.take(1)) throw invalid();
    return {manifest:catalog.manifest,staged};
  } finally { key.fill(0); }
}
