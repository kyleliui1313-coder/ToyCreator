import type {SyntheticEvent} from 'react';

// Keep the CAD model inside its tile while removing the excess margin from
// legacy screenshots. Only sample a small copy of the image for framing.
function framePreview(event: SyntheticEvent<HTMLImageElement>) {
  const image=event.currentTarget;
  image.style.transform='';
  const {naturalWidth:width,naturalHeight:height}=image;
  if(!width||!height)return;
  const canvas=document.createElement('canvas');
  const sample=144/Math.max(width,height);
  canvas.width=Math.max(1,Math.round(width*sample));
  canvas.height=Math.max(1,Math.round(height*sample));
  const context=canvas.getContext('2d',{willReadFrequently:true});
  if(!context)return;
  context.drawImage(image,0,0,canvas.width,canvas.height);
  let pixels:Uint8ClampedArray;
  try{pixels=context.getImageData(0,0,canvas.width,canvas.height).data}
  catch{return}
  let transparent=0;
  for(let index=3;index<pixels.length;index+=4)if(pixels[index]<120)transparent++;
  const useAlpha=transparent>canvas.width*canvas.height*.15;
  let left=canvas.width,top=canvas.height,right=-1,bottom=-1,count=0;
  for(let y=0;y<canvas.height;y++)for(let x=0;x<canvas.width;x++){
    const index=(y*canvas.width+x)*4;
    const r=pixels[index],g=pixels[index+1],b=pixels[index+2],alpha=pixels[index+3];
    const foreground=useAlpha?alpha>=195:alpha>=195&&(Math.max(r,g,b)-Math.min(r,g,b)>25||(r+g+b)/3<153);
    if(!foreground)continue;
    left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);count++;
  }
  if(count<12)return;
  const imageAspect=width/height, tileAspect=1.92;
  const fitX=Math.min(1,imageAspect/tileAspect),fitY=Math.min(1,tileAspect/imageAspect);
  const modelX=(right-left+1)/canvas.width*fitX,modelY=(bottom-top+1)/canvas.height*fitY;
  const zoom=Math.max(1,Math.min(2.8,.82/modelX,.82/modelY));
  if(zoom===1)return;
  const x=(.5-(left+right+1)/(2*canvas.width))*fitX*zoom*100;
  const y=(.5-(top+bottom+1)/(2*canvas.height))*fitY*zoom*100;
  image.style.transform=`translate(${x}%, ${y}%) scale(${zoom})`;
}

export default function GalleryProjectImage({src}:{src:string}){
  return <img src={src} alt="" loading="lazy" decoding="async" onLoad={framePreview}/>;
}
