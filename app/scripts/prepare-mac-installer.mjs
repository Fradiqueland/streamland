// Build-machine tooling only. No additional installer is needed by application users.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {downloadVendorFile,verifyVendorFile} from './vendor-ytdlp.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const pin=JSON.parse(fs.readFileSync(new URL('./mac-installer-toolchain.json',import.meta.url)));
const entry=pin.assets.find(a=>a.platform===process.platform&&a.arch===process.arch);
if(!entry)throw Error('Unsupported package-builder host');
const directory=path.join(root,'.tmp','mac-installer-tool');fs.mkdirSync(directory,{recursive:true});
const archive=path.join(directory,entry.file);
if(!verifyVendorFile(archive,entry))await downloadVendorFile(entry,archive);
const script=`import pathlib,sys,tarfile,zipfile\np=pathlib.Path(sys.argv[1]);d=pathlib.Path(sys.argv[2]);n='macospkg.exe' if p.suffix=='.zip' else 'macospkg'\nif p.suffix=='.zip':\n with zipfile.ZipFile(p) as z:\n  selected=[i for i in z.infolist() if i.filename==n and not i.is_dir()]\n  if len(selected)!=1:raise ValueError('Invalid installer builder archive')\n  data=z.read(selected[0])\nelse:\n with tarfile.open(p) as t:\n  selected=[i for i in t.getmembers() if i.name==n and i.isfile()]\n  if len(selected)!=1:raise ValueError('Invalid installer builder archive')\n  data=t.extractfile(selected[0]).read()\n(d/n).write_bytes(data);(d/n).chmod(0o755)\n`;
const result=spawnSync(process.platform==='win32'?'python':'python3',['-c',script,archive,directory],{stdio:'inherit',windowsHide:true});
if(result.error||result.status!==0)throw Error('Cannot prepare verified Mac installer builder');
console.log(path.join(directory,process.platform==='win32'?'macospkg.exe':'macospkg'));
