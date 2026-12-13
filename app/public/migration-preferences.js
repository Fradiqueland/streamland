import {sceneValues} from './scene-values.js';

const sceneKeys=['go-streams-scenes','go-streams-recorder-scenes'];
const foldedKey='streamland-collapsed-channel-groups';
const studioKeys=[...sceneKeys,...sceneKeys.map(key=>key+'-bumpers')];
const languages=['en','es','fr','hi','ar','zh','bn','ru','id','pt-PT'];
const maxLength=6*1024*1024;
const dictionary=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
function invalid(){throw Error('Preferências da interface inválidas.');}

function validateScenes(value){
  if(!dictionary(value))invalid();
  const output={};
  for(const [name,scene] of Object.entries(value)){
    if(!['intro','main','presentation','outro'].includes(name))invalid();
    const normalized=sceneValues(scene);
    if(!normalized||Object.entries(scene).some(([field,v])=>!Object.hasOwn(normalized,field)||normalized[field]!==v))invalid();
    output[name]=normalized;
  }
  return output;
}

function validateBumpers(value){
  if(!dictionary(value))invalid();
  const output={};
  for(const [key,v] of Object.entries(value)){
    if(['intro','outro'].includes(key)){
      if(typeof v!=='string'||!/^[\w-]{0,100}$/.test(v)||Object.hasOwn(Object.prototype,v))invalid();
    }else if(!['recording','live'].includes(key)||typeof v!=='boolean')invalid();
    output[key]=v;
  }
  return output;
}

export function validateMigrationInterface(input){
  if(!dictionary(input)||!languages.includes(input.language)||!['list','grid'].includes(input.layout)||typeof input.compact!=='boolean')invalid();
  const source=input.studioStorage===undefined?{}:input.studioStorage,studioStorage={};
  if(!dictionary(source)||JSON.stringify(source).length>maxLength)invalid();
  for(const [key,value] of Object.entries(source)){
    if(!studioKeys.includes(key))invalid();
    studioStorage[key]=sceneKeys.includes(key)?validateScenes(value):validateBumpers(value);
  }
  const result={language:input.language,layout:input.layout,compact:input.compact,studioStorage};
  // Older archives omit this preference. Older readers ignore optional top-level fields.
  if(input.collapsedChannelGroups!==undefined){
    const ids=input.collapsedChannelGroups;
    if(!Array.isArray(ids)||JSON.stringify(ids).length>maxLength||ids.some(id=>typeof id!=='string'||!/^[-\w]{0,100}$/.test(id)||Object.hasOwn(Object.prototype,id)))invalid();
    result.collapsedChannelGroups=[...new Set(ids)];
  }
  return result;
}

export function collectMigrationInterface(base,storage){
  const studioStorage={},input={...base,studioStorage};
  for(const key of [...studioKeys,foldedKey]){
    const raw=storage.getItem(key);
    if(raw!=null){
      if(raw.length>maxLength)invalid();
      try{if(key===foldedKey)input.collapsedChannelGroups=JSON.parse(raw);else studioStorage[key]=JSON.parse(raw);}catch{invalid();}
    }
  }
  return validateMigrationInterface(input);
}

export function applyMigrationInterface(input,storage){
  const prefs=validateMigrationInterface(input);
  const values=new Map(Object.entries({
    'go-streams-language':prefs.language,'media-layout':prefs.layout,'nav-compact':prefs.compact?'1':'0',
    [foldedKey]:prefs.collapsedChannelGroups===undefined?null:JSON.stringify(prefs.collapsedChannelGroups),
    ...Object.fromEntries(studioKeys.map(key=>[key,Object.hasOwn(prefs.studioStorage,key)?JSON.stringify(prefs.studioStorage[key]):null]))
  }));
  const previous=new Map([...values.keys()].map(key=>[key,storage.getItem(key)]));
  function write(entries){
    // Release the destination's old scene images before storing replacements near its quota.
    for(const key of entries.keys())storage.removeItem(key);
    for(const [key,value] of entries)if(value!==null)storage.setItem(key,value);
  }
  try{write(values);}catch(error){write(previous);throw error;}
}
