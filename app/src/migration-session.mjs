import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {AppError} from './errors.mjs';
import {readMigrationArchive,writeMigrationArchive} from './migration-archive.mjs';
import {collectMigration,migrationMedia} from './migration-content.mjs';

const lifetime = 60 * 60 * 1000;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
export function activeProfile(base) {
  const pointer=path.join(base,'active-profile.json');
  if (!fs.existsSync(pointer)) return base;
  let id;
  try { id=JSON.parse(fs.readFileSync(pointer,'utf8')).id; } catch {}
  if (!uuid.test(id) || !fs.existsSync(path.join(base,'profiles',id,'project.json'))) throw new AppError('O perfil de migração guardado não está disponível.',500);
  return path.join(base,'profiles',id);
}
export class MigrationSessions {
  entries=new Map();
  closed=false;
  async prepare(kind,build) {
    if (this.closed) throw new AppError('A aplicação está a encerrar.',503);
    if (this.entries.size>=8) throw new AppError('Feche a migração anterior e tente novamente.',409);
    const id=crypto.randomUUID();
    const stage=fs.mkdtempSync(path.join(os.tmpdir(),'streamland-migration-'));
    const {promise:done,resolve}=Promise.withResolvers();
    const entry={kind,stage,busy:true,readers:0,done,resolve};
    this.entries.set(id,entry);
    let complete=false;
    try {
      const details=await build(entry);
      if (this.closed || entry.discarded) throw new AppError('A aplicação está a encerrar.',503);
      entry.expires=Date.now()+lifetime;
      entry.timer=setTimeout(()=>this.discard(id),lifetime).unref();
      complete=true;
      return {id,expires:entry.expires,...details};
    } finally {
      entry.cancel=null;
      this.release(id,!complete);
    }
  }
  export(store,vault,input) {
    return this.prepare('export',async entry=>{
      const content=await collectMigration(store,vault,input.interface);
      entry.file=path.join(entry.stage,'migration.streamland');
      await writeMigrationArchive(entry.file,content,input.password);
    });
  }
  inspect(req,pass) {
    return this.prepare('import',async entry=>{
      entry.cancel=()=>req.destroy?.();
      const {manifest,staged}=await readMigrationArchive(req,entry.stage,pass);
      const media=migrationMedia(manifest);
      Object.assign(entry,{manifest,staged});
      return {media};
    });
  }
  get(id,kind) {
    const entry=this.entries.get(id);
    if (entry?.expires<=Date.now()) this.discard(id);
    if (!entry || entry.kind!==kind || entry.discarded) throw new AppError('A migração expirou. Volte a abrir o ficheiro.',410);
    if (entry.busy) throw new AppError('A migração está em curso.',409);
    return entry;
  }
  download(id) {
    const entry=this.get(id,'export');
    entry.readers++;
    let released=false;
    return {file:entry.file,release:()=>{
      if (released) return;
      released=true;
      entry.readers--;
      if (entry.discarded) this.discard(id);
    }};
  }
  release(id,discard=false) {
    const entry=this.entries.get(id);
    if (!entry) return;
    entry.busy=false;
    if (discard || entry.discarded || entry.expires<=Date.now()) this.discard(id);
  }
  discard(id) {
    const entry=this.entries.get(id);
    if (!entry) return;
    entry.discarded=true;
    clearTimeout(entry.timer);
    if (entry.busy || entry.readers || entry.removing) return;
    entry.removing=true;
    fs.promises.rm(entry.stage,{recursive:true,force:true,maxRetries:3,retryDelay:100}).then(()=>{
      this.entries.delete(id);
      entry.resolve();
    },error=>{
      entry.removing=false;
      if (this.closed) entry.resolve(error);
      else entry.timer=setTimeout(()=>this.discard(id),5000).unref();
    });
  }
  close() {
    this.closed=true;
    const entries=[...this.entries];
    for (const [id,entry] of entries) {
      entry.cancel?.();
      this.discard(id);
    }
    return Promise.all(entries.map(([,entry])=>entry.done)).then(results=>results.filter(Boolean));
  }
}
