export const defaults={layout:'pip',background:'#111827',accent:'#e70952',name:'',title:'',banner:'',ticker:'',mirror:false,logo:'',backgroundImage:'',notes:'',micVolume:1,screenVolume:1};
export const volume=value=>Number.isFinite(value)?Math.max(0,Math.min(1.5,value)):1;
const boundedText=(value,limit)=>value.slice(0,limit).replace(/[\uD800-\uDBFF]$/,'');
export function sceneValues(input){
 if(!input||typeof input!=='object'||Array.isArray(input))return null;
 const scene={...defaults};
 if(['pip','split','camera','screen'].includes(input.layout))scene.layout=input.layout;
 for(const name of ['background','accent'])if(typeof input[name]==='string'&&/^#[\da-f]{6}$/i.test(input[name]))scene[name]=input[name];
 for(const [name,limit]of Object.entries({name:80,title:100,banner:160,ticker:500,notes:30000}))if(typeof input[name]==='string')scene[name]=boundedText(input[name],limit);
 if(typeof input.mirror==='boolean')scene.mirror=input.mirror;
 for(const name of ['logo','backgroundImage'])if(typeof input[name]==='string'&&/^data:image\/(png|jpeg|webp);base64,[\da-z+/]+=*$/i.test(input[name]))scene[name]=input[name];
 for(const name of ['micVolume','screenVolume'])scene[name]=volume(input[name]);
 return scene;
}
