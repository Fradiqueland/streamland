const clamp=(value,min,max)=>Math.max(min,Math.min(max,Number.isFinite(Number(value))?Number(value):min));
export function cropRect(value={}){
 const width=clamp(value.width??1,.05,1),height=clamp(value.height??1,.05,1);
 return {x:clamp(value.x??0,0,1-width),y:clamp(value.y??0,0,1-height),width,height};
}
export function cameraPosition(value={}){
 return {x:clamp(value.x??.96,0,1),y:clamp(value.y??.96,0,1),size:clamp(value.size??.28,.1,.65)};
}
export function cameraRect(value={},width,height){
 const position=cameraPosition(value),side=position.size*Math.min(width,height);
 return {x:position.x*(width-side),y:position.y*(height-side),width:side,height:side};
}
export function resizedCameraPosition(value,width,height,dx,dy){
 const start=cameraRect(value,width,height),short=Math.min(width,height),delta=Math.abs(dx)>=Math.abs(dy)?dx:dy;
 const side=clamp(start.width+delta,short*.1,Math.min(short*.65,width-start.x,height-start.y));
 return {x:start.x/(width-side),y:start.y/(height-side),size:side/short};
}
export const recordingAspects=Object.freeze(['original','16:9','9:16','1:1','4:3','3:4']);
export function frameSize(width,height,crop={},quality=1080,aspect='original'){
 if(aspect!=='original'&&recordingAspects.includes(aspect)){
  const [x,y]=aspect.split(':').map(Number),short=Math.min(x,y),long=Math.max(x,y),limit=Number(quality)||1080;
  const multiple=Math.max(2,Math.floor(Math.min(limit/short,limit*16/9/long)/2)*2);
  return {width:x*multiple,height:y*multiple};
 }
 const r=cropRect(crop),w=Math.max(2,width*r.width),h=Math.max(2,height*r.height),ratio=Math.min(1,quality/h,quality*16/9/w);
 return {width:Math.max(2,Math.floor(w*ratio/2)*2),height:Math.max(2,Math.floor(h*ratio/2)*2)};
}
export function containedRect(box,width,height){
 const ratio=Math.min(box.width/width,box.height/height),w=width*ratio,h=height*ratio;
 return {left:box.left+(box.width-w)/2,top:box.top+(box.height-h)/2,width:w,height:h};
}
export function selectionRect(start,end){
 return cropRect({x:Math.min(start.x,end.x),y:Math.min(start.y,end.y),width:Math.abs(end.x-start.x),height:Math.abs(end.y-start.y)});
}

function relativeAspect(width,height,aspect){
 if(aspect==='original'||!recordingAspects.includes(aspect)||!(Number.isFinite(width)&&Number.isFinite(height)&&width>0&&height>0))return null;
 const [x,y]=aspect.split(':').map(Number);return x*height/(y*width);
}
export function aspectCrop(width,height,aspect,value={}){
 const ratio=relativeAspect(width,height,aspect);if(!ratio)return cropRect(value);
 const w=Math.min(1,ratio),h=Math.min(1,1/ratio),r=cropRect(value);
 return {x:clamp(r.x+r.width/2-w/2,0,1-w),y:clamp(r.y+r.height/2-h/2,0,1-h),width:w,height:h};
}
export function refittedCrop(width,height,aspect,value){
 const ratio=relativeAspect(width,height,aspect);if(!ratio)return {...value};
 const h=Math.min(1,1/ratio,Math.max(Number.EPSILON,value.height)),w=h*ratio;
 return {x:clamp(value.x+value.width/2-w/2,0,1-w),y:clamp(value.y+value.height/2-h/2,0,1-h),width:w,height:h};
}
export function movedCrop(value,dx,dy){
 return {...value,x:clamp(value.x+dx,0,1-value.width),y:clamp(value.y+dy,0,1-value.height)};
}
export function resizedCrop(value,handle,dx,dy,width,height,aspect='original'){
 if(!/^(?:n|ne|e|se|s|sw|w|nw)$/.test(handle))return {...value};
 const hx=handle.includes('w')?-1:handle.includes('e')?1:0,hy=handle.includes('n')?-1:handle.includes('s')?1:0;
 const ratio=relativeAspect(width,height,aspect),r=value;
 if(!ratio){
  const left=hx<0?clamp(r.x+dx,0,r.x+r.width-.05):r.x,right=hx>0?clamp(r.x+r.width+dx,r.x+.05,1):r.x+r.width;
  const top=hy<0?clamp(r.y+dy,0,r.y+r.height-.05):r.y,bottom=hy>0?clamp(r.y+r.height+dy,r.y+.05,1):r.y+r.height;
  return {x:left,y:top,width:right-left,height:bottom-top};
 }
 const ax=hx<0?r.x+r.width:hx>0?r.x:r.x+r.width/2,ay=hy<0?r.y+r.height:hy>0?r.y:r.y+r.height/2;
 const horizontal=hx*dx/ratio,vertical=hy*dy,delta=!hx?vertical:!hy?horizontal:Math.abs(horizontal)>=Math.abs(vertical)?horizontal:vertical;
 const maxWidth=hx<0?ax:hx>0?1-ax:2*Math.min(ax,1-ax),maxHeight=hy<0?ay:hy>0?1-ay:2*Math.min(ay,1-ay);
 const maximum=Math.min(maxHeight,maxWidth/ratio),minimum=Math.min(maximum,Math.max(.05,.05/ratio));
 const h=clamp(r.height+delta,minimum,maximum),w=h*ratio;
 return {x:clamp(hx<0?ax-w:hx>0?ax:ax-w/2,0,1-w),y:clamp(hy<0?ay-h:hy>0?ay:ay-h/2,0,1-h),width:w,height:h};
}
export function editedCrop(value,name,number,width,height,aspect='original'){
 const ratio=relativeAspect(width,height,aspect);
 if(!ratio)return cropRect({...value,[name]:number});
 if(name==='x'||name==='y')return movedCrop(value,name==='x'?number-value.x:0,name==='y'?number-value.y:0);
 if(name!=='width'&&name!=='height')return {...value};
 const maximum=Math.min(1-value.y,(1-value.x)/ratio),minimum=Math.min(maximum,Math.max(.05,.05/ratio));
 const h=clamp(name==='width'?number/ratio:number,minimum,maximum);
 return {...value,width:h*ratio,height:h};
}
