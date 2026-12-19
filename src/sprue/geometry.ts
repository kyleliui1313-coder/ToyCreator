import {type Manifold,type ManifoldToplevel,type Vec3} from 'manifold-3d';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {sprueFields,type SprueBoard,type SprueOptions,type SprueRequest,type SprueSource} from './types';

const railWidth=3, railHeight=1.8, gap=4;
const verifiedArchive='/sprue-stock.zip',tireArchive=verifiedArchive,f1rArchive=verifiedArchive;
const f1rRepairedIds=new Set(['10928','15100','32062','32523','3648b','43857']);
const minVolume=1e-4;
type Bounds=ReturnType<Manifold['boundingBox']>;
type Blank={solid:Manifold; tabs:Manifold[]; extent:Vec3; quantity:number};
type Placed={part:Blank; x:number; railY:number};
type Layout={width:number; depth:number; rails:number[]; pieces:Placed[]};

function readStl(bytes:Uint8Array){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const count=view.getUint32(80,true), triangles=new Float32Array(count*9);
  for(let face=0;face<count;face++){
    for(let i=0;i<9;i++)triangles[face*9+i]=view.getFloat32(96+face*50+i*4,true);
  }
  return triangles;
}

function solidFromMeshes(api:ManifoldToplevel,meshes:Float32Array[]){
  const makeSolid=(groups:Float32Array[])=>{
    const pointCount=groups.reduce((sum,group)=>sum+group.length,0)/3;
    const vertices=new Float32Array(pointCount*3), indices=new Uint32Array(pointCount);
    let offset=0;
    for(const group of groups){vertices.set(group,offset);offset+=group.length}
    for(let i=0;i<indices.length;i++)indices[i]=i;
    const mesh=new api.Mesh({numProp:3,vertProperties:vertices,triVerts:indices});
    mesh.merge();
    try{
      const solid=api.Manifold.ofMesh(mesh);
      if(solid.status()==='NoError'&&!solid.isEmpty()&&solid.volume()>minVolume)return solid;
      solid.delete();
    }catch(error){
      if((error as {code?:string}).code!=='NotManifold')throw error;
    }
  };
  const merged=makeSolid(meshes);
  if(merged||meshes.length<2)return merged;
  const solids:Manifold[]=[];
  try{
    for(const group of meshes){
      const solid=makeSolid([group]);
      if(!solid)return;
      solids.push(solid);
    }
    const result=api.Manifold.union(solids);
    if(result.status()==='NoError'&&!result.isEmpty())return result;
    result.delete();
  }finally{solids.forEach(solid=>solid.delete())}
}

function size({min,max}:Bounds):Vec3{
  return [max[0]-min[0],max[1]-min[1],max[2]-min[2]];
}

function makeBlank(api:ManifoldToplevel,source:SprueSource,options:SprueOptions,files?:Record<string,Uint8Array>):Blank{
  const stock=source.repairedId?files?.[`repaired-stl/${source.repairedId}.stl`]:undefined;
  const meshes=stock?[readStl(stock)]:source.meshes;
  const solid=meshes?.length?solidFromMeshes(api,meshes):undefined;
  if(!solid)throw Error(`${source.label} 的网格无法转为封闭实体，请修复后重新导入。`);
  const [x,y,z]=size(solid.boundingBox()),bases=[
    {x:0,y:0,height:z}, {x:180,y:0,height:z},
    {x:90,y:0,height:y}, {x:-90,y:0,height:y},
    {x:0,y:90,height:x}, {x:0,y:-90,height:x},
  ];
  if(!stock)bases.sort((a,b)=>a.height-b.height);
  let fits=false;
  try{
    for(const base of bases){
      for(const turn of [0,90,180,270]){
        const rotated=solid.rotate(base.x,base.y,turn);
        const bounds=rotated.boundingBox(),extent=size(bounds);
        if(extent[0]>options.width-2*(railWidth+gap)+1e-6||extent[1]>options.depth-2*(railWidth+gap)+1e-6){
          rotated.delete();continue;
        }
        fits=true;
        const [minX,minY,minZ]=bounds.min;
        const grounded=rotated.translate(-minX,railWidth+gap-minY,-minZ);
        rotated.delete();
        try{
          const tabs=gate(api,grounded,options.neckWidth,options.neckHeight);
          if(tabs)return {solid:grounded,tabs,extent,quantity:source.quantity};
        }catch(error){grounded.delete();throw error}
        grounded.delete();
      }
    }
  }finally{solid.delete()}
  if(!fits)throw Error(`${source.label} 超出板面，请增大板宽或板深。`);
  throw Error(`${source.label} 的底面找不到可连接的剪口位置，请调整剪口尺寸或零件模型。`);
}

function pack(blanks:Blank[],width:number,depth:number){
  const plates:Layout[]=[];
  let pieces:Placed[]=[], rails=[0], x=railWidth+gap, railY=0, rowDepth=0, usedWidth=0;
  function startPlate(){
    if(pieces.length)plates.push({pieces,rails,width:usedWidth+gap+railWidth,
      depth:railY+2*railWidth+2*gap+rowDepth});
    pieces=[];rails=[0];x=railWidth+gap;railY=0;rowDepth=0;usedWidth=0;
  }
  for(const part of [...blanks].sort((a,b)=>b.extent[1]-a.extent[1])){
    const [w,d]=part.extent;
    for(let n=0;n<part.quantity;n++){
      if(x+w+gap+railWidth>width+1e-6){
        const nextRail=railY+railWidth+2*gap+rowDepth;
        if(nextRail+2*railWidth+2*gap+d>depth+1e-6)startPlate();
        else{railY=nextRail;x=railWidth+gap;rowDepth=0;rails.push(railY)}
      }
      pieces.push({part,x,railY});
      rowDepth=Math.max(rowDepth,d);usedWidth=Math.max(usedWidth,x+w);
      x+=w+gap;
    }
  }
  startPlate();
  return plates;
}

function box(api:ManifoldToplevel,x:number,y:number,width:number,depth:number,height:number){
  const cube=api.Manifold.cube([width,depth,height]);
  try{return cube.translate(x,y,0)}finally{cube.delete()}
}

function overlap(api:ManifoldToplevel,a:Manifold,b:Manifold){
  const intersection=api.Manifold.intersection(a,b);
  try{return intersection.volume()}finally{intersection.delete()}
}

function gate(api:ManifoldToplevel,part:Manifold,width:number,height:number){
  const bounds=part.boundingBox(),section=part.slice(Math.min(height/2,bounds.max[2]*0.5));
  let polygons:ReturnType<typeof section.toPolygons>;
  try{polygons=section.toPolygons()}finally{section.delete()}
  const positions=new Array<number>();
  const [partWidth]=size(bounds),middle=(bounds.min[0]+bounds.max[0])/2;
  // Probe the section along the accessible edge, starting at the middle of the part.
  for(let offset=0;offset<=partWidth/2;offset+=Math.max(0.18,partWidth/100)){
    positions.push(middle+offset);
    if(offset)positions.push(middle-offset);
  }
  const start=railWidth-0.35;
  for(const x of positions){
    if(x-width/2<bounds.min[0]||x+width/2>bounds.max[0])continue;
    let edge=Infinity;
    for(const loop of polygons){
      for(let i=0;i<loop.length;i++){
        const a=loop[i],b=loop[(i+1)%loop.length];
        if((a[0]>x)===(b[0]>x))continue;
        edge=Math.min(edge,a[1]+(b[1]-a[1])*(x-a[0])/(b[0]-a[0]));
      }
    }
    if(!Number.isFinite(edge)||edge-start>32)continue;
    const shoulder=edge-1.15;
    const branch=box(api,x-1.1,start,2.2,shoulder-start,height);
    const neck=box(api,x-width/2,shoulder-0.32,width,1.15+0.32+0.38,height);
    if(overlap(api,part,branch)<minVolume&&overlap(api,part,neck)>width*height*0.08)return [branch,neck];
    branch.delete();neck.delete();
  }
}

function exportStl(solid:Manifold){
  const {numProp,vertProperties,triVerts}=solid.getMesh();
  const count=triVerts.length/3,buffer=new ArrayBuffer(84+count*50),view=new DataView(buffer);
  view.setUint32(80,count,true);
  for(let face=0;face<count;face++){
    const offset=84+face*50;
    const a=triVerts[face*3]*numProp,b=triVerts[face*3+1]*numProp,c=triVerts[face*3+2]*numProp;
    const px=vertProperties[b]-vertProperties[a],py=vertProperties[b+1]-vertProperties[a+1],pz=vertProperties[b+2]-vertProperties[a+2];
    const qx=vertProperties[c]-vertProperties[a],qy=vertProperties[c+1]-vertProperties[a+1],qz=vertProperties[c+2]-vertProperties[a+2];
    const nx=py*qz-pz*qy,ny=pz*qx-px*qz,nz=px*qy-py*qx,length=Math.hypot(nx,ny,nz)||1;
    view.setFloat32(offset,nx/length,true);view.setFloat32(offset+4,ny/length,true);view.setFloat32(offset+8,nz/length,true);
    for(let vertex=0;vertex<3;vertex++){
      const source=triVerts[face*3+vertex]*numProp;
      for(let axis=0;axis<3;axis++)view.setFloat32(offset+12+vertex*12+axis*4,vertProperties[source+axis],true);
    }
  }
  return buffer;
}

export async function generateSprue(api:ManifoldToplevel,{sources,options}:SprueRequest,progress:(label:string)=>void){
  for(const {key,min,max,label} of sprueFields){
    if(!Number.isFinite(options[key])||options[key]<min||options[key]>max)throw Error(`${label}须为 ${min}–${max} mm。`);
  }
  if(!sources.length||sources.some(source=>!Number.isInteger(source.quantity)||source.quantity<1)
    ||sources.reduce((total,source)=>total+source.quantity,0)>250)throw Error('请选择 1–250 个零件。');
  const blanks:Blank[]=[];
  try{
    const files:Record<string,Uint8Array>={};
    const repaired=sources.flatMap(source=>source.repairedId?[source.repairedId]:[]);
    const archives=[
      {path:verifiedArchive,ids:repaired.filter(id=>id!=='55978'&&!f1rRepairedIds.has(id))},
      {path:tireArchive,ids:repaired.filter(id=>id==='55978')},
      {path:f1rArchive,ids:repaired.filter(id=>f1rRepairedIds.has(id))},
    ];
    for(const {path,ids} of archives){
      if(!ids.length)continue;
      const response=await fetch(path);
      if(!response.ok)throw Error('预修复零件库读取失败。');
      Object.assign(files,unzipSync(new Uint8Array(await response.arrayBuffer()),{filter:file=>
        ids.some(id=>file.name===`repaired-stl/${id}.stl`)}));
    }
    for(const source of sources){
      progress(source.label);
      blanks.push(makeBlank(api,source,options,files));
    }
    const plates=pack(blanks,options.width,options.depth),boards:SprueBoard[]=[];
    for(const [index,plate] of plates.entries()){
      progress(`第 ${index+1} / ${plates.length} 板`);
      const pieces:Manifold[]=[];
      try{
        pieces.push(box(api,0,0,railWidth,plate.depth,railHeight),
          box(api,plate.width-railWidth,0,railWidth,plate.depth,railHeight));
        for(const y of [...plate.rails,plate.depth-railWidth]){
          pieces.push(box(api,0,y,plate.width,railWidth,railHeight));
        }
        for(const {part,x,railY} of plate.pieces){
          pieces.push(part.solid.translate(x,railY,0));
          for(const tab of part.tabs)pieces.push(tab.translate(x,railY,0));
        }
        const joined=api.Manifold.union(pieces);
        try{
          if(joined.status()!=='NoError'||joined.isEmpty())throw Error('流道板无法合并为封闭实体。');
          const shells=joined.decompose();
          try{
            if(shells.filter(shell=>shell.volume()>minVolume).length!==1)throw Error('流道板存在未连接的零件。');
          }finally{shells.forEach(shell=>shell.delete())}
          const [width,depth,height]=size(joined.boundingBox());
          boards.push({stl:exportStl(joined),width,depth,height,quantity:plate.pieces.length});
        }finally{joined.delete()}
      }finally{pieces.forEach(piece=>piece.delete())}
    }
    return boards;
  }finally{
    for(const blank of blanks){blank.solid.delete();blank.tabs.forEach(tab=>tab.delete())}
  }
}
