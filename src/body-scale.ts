import {Box3,BufferGeometry,Float32BufferAttribute,LineSegments,Mesh,Vector3,type Group} from 'three';
import {portsForPart} from './connection-catalog';
import type {Vec3} from './assembly';
import type {Part} from './types';
// Derived mounting envelopes, including features not exposed as snap ports.
// CC BY-SA 4.0; source and history: /licenses/motorcycle-shadow/.
import protectedMounts from './motorcycle-mounts.json';
import windscreenMounts from './motorcycle-windscreen-mounts.json';

export function bodyScaleBlockReason(part:Part){return part.id.replace(/^mirror-x:/,'')==='67144p01c01'&&!windscreenMounts['67144p01c01'].length?'成型风挡的安装部位尚无可核验的定义，暂不开放外壳缩放。':''}
export function isScalableTire(part:Part){return part.category==='车轮'&&!part.referenceModel&&portsForPart(part.id).some(p=>p.kind==='tire')}
export function canScaleBody(part:Part){return (part.category==='外观'||isScalableTire(part))&&!part.referenceModel&&!part.parametric&&!bodyScaleBlockReason(part)}
export type ProtectedMount={position:number[];normal:number[];half:number;radius:number;band?:number};
export function protectedBodyMounts(part:Part):ProtectedMount[]{
 const mirrored=part.id.startsWith('mirror-x:'),id=part.id.replace(/^mirror-x:/,''),extra=[...((protectedMounts as Record<string,{position:number[];normal:number[];half:number;radius:number}[]>)[id]??[]),...((windscreenMounts as Record<string,{position:number[];normal:number[];half:number;radius:number}[]>)[id]??[])];
 return [...portsForPart(part.id).map(p=>({position:p.position,normal:p.normal,half:(p.depth??(p.kind.includes('stud')?4:8))/2+2,radius:p.kind.includes('stud')?4:4.5})),...extra.map(m=>({...m,position:m.position.map((v,i)=>mirrored&&i===0?-v:v),normal:m.normal.map((v,i)=>mirrored&&i===0?-v:v)}))];
}
function measureTireMounts(root:Group,part:Part):ProtectedMount[]{
 const base=protectedBodyMounts(part),ports=portsForPart(part.id);
 return ports.map((port,index)=>{
  if(port.kind!=='tire')return base[index];
  const center=new Vector3(...port.position),normal=new Vector3(...port.normal).normalize(),point=new Vector3();
  let innerR=Infinity,outerR=0,halfW=0;
  root.traverse(object=>{
   if(!(object instanceof Mesh))return;
   const attr=object.geometry.getAttribute('position');if(!attr)return;
   for(let i=0;i<attr.count;i++){
    point.fromBufferAttribute(attr,i).applyMatrix4(object.matrixWorld).sub(center);
    const along=point.dot(normal),rad=point.addScaledVector(normal,-along).length();
    if(rad>.5){if(rad<innerR)innerR=rad;if(rad>outerR)outerR=rad}
    if(Math.abs(along)>halfW)halfW=Math.abs(along);
   }
  });
  if(!Number.isFinite(innerR)||outerR<=innerR+.5)return base[index];
  const wall=outerR-innerR;
  return {position:port.position,normal:port.normal,half:halfW+2,radius:innerR+Math.min(.65,wall*.12),band:Math.max(2,Math.min(5.5,wall*.5))};
 }).concat(base.slice(ports.length));
}
export function bodyScaleKey(scale?:Vec3){return (scale??[1,1,1]).join(',')}
export function activeBodyScale(scale?:Vec3){return !!scale?.some(v=>v!==1)}
export function measureBodySize(root:Group):Vec3{
 root.updateMatrixWorld(true);
 const size=new Box3().setFromObject(root).getSize(new Vector3());
 return [Math.round(size.x*10)/10,Math.round(size.y*10)/10,Math.round(size.z*10)/10];
}
export function scaleForTargetSize(baseSize:Vec3,targetSize:Vec3):Vec3{
 return baseSize.map((base,i)=>{
  if(!(base>0.1)||!Number.isFinite(targetSize[i]))return 1;
  return Math.round(Math.min(2,Math.max(.5,targetSize[i]/base))*1000)/1000;
 }) as Vec3;
}
export function protectedMountCount(part:Part):number{
 const portGroups=new Set(portsForPart(part.id).map(p=>p.group));
 const id=part.id.replace(/^mirror-x:/,'');
 const extraCount=((protectedMounts as Record<string,unknown[]>)[id]?.length??0)+((windscreenMounts as Record<string,unknown[]>)[id]?.length??0);
 return portGroups.size+extraCount;
}

// Long source faces need extra vertices so the fixed mounting boundary is
// represented by the actual triangles, not only by their original corners.
function refineSurface(source:BufferGeometry,matrix:import('three').Matrix4){
 const g=source.index?source.toNonIndexed():source.clone(),names=Object.keys(g.attributes).filter(n=>n!=='normal'),sizes=names.map(n=>g.getAttribute(n).itemSize),arrays=names.map(()=>[] as number[]),offsets=sizes.map((_,i)=>sizes.slice(0,i).reduce((a,b)=>a+b,0)),positionOffset=offsets[names.indexOf('position')],result=new BufferGeometry();let outputCount=0;
 const point=(v:number[])=>new Vector3(...v.slice(positionOffset,positionOffset+3) as Vec3).applyMatrix4(matrix);
 const split=(a:number[],b:number[],c:number[],depth=0)=>{const points=[point(a),point(b),point(c)],lengths=[points[0].distanceToSquared(points[1]),points[1].distanceToSquared(points[2]),points[2].distanceToSquared(points[0])],edge=lengths.indexOf(Math.max(...lengths));if(lengths[edge]>9&&depth<16){const vertices=[a,b,c],u=vertices[edge],v=vertices[(edge+1)%3],w=vertices[(edge+2)%3],mid=u.map((n,i)=>(n+v[i])/2);split(u,mid,w,depth+1);split(mid,v,w,depth+1)}else{for(const v of [a,b,c])names.forEach((_,i)=>arrays[i].push(...v.slice(offsets[i],offsets[i]+sizes[i])));outputCount+=3;if(outputCount>1500000)throw Error('外壳网格过大，暂不支持保留接口缩放')}};
 const positions=g.getAttribute('position'),groups=g.groups.length?g.groups:[{start:0,count:positions.count,materialIndex:0}];
 for(const group of groups){const start=outputCount;for(let i=group.start;i+2<Math.min(group.start+group.count,positions.count);i+=3){const vertices=[0,1,2].map(k=>names.flatMap(n=>{const attr=g.getAttribute(n);return Array.from({length:attr.itemSize},(_,j)=>attr.getComponent(i+k,j))}));split(vertices[0],vertices[1],vertices[2])}result.addGroup(start,outputCount-start,group.materialIndex)}
 names.forEach((name,i)=>result.setAttribute(name,new Float32BufferAttribute(arrays[i],sizes[i])));g.dispose();return result;
}

/** Millimetre-space protected mounting capsules. All ports, including unused ports,
 * keep both their original geometry and nominal frames. Never scale Object3D. */
export function bodyScaleField(part:Part,scale:Vec3,center:Vector3,customMounts?:ProtectedMount[]){
 if(!canScaleBody(part)||scale.some(v=>!Number.isFinite(v)||v<.5||v>2))throw Error('仅外观件与轮胎支持 50%–200% 保留接口缩放');
 const mounts=(customMounts??protectedBodyMounts(part)).map(m=>({...m,band:m.band??8,center:new Vector3(...m.position),normal:new Vector3(...m.normal).normalize()}));
 const log=new Vector3(...scale.map(Math.log) as Vec3);
 function weight(point:Vector3){let factor=1;for(const m of mounts){const d=point.clone().sub(m.center),along=Math.max(-m.half,Math.min(m.half,d.dot(m.normal)));const distance=d.addScaledVector(m.normal,-along).length()-m.radius;const t=Math.min(1,Math.max(0,distance/m.band));const w=t*t*(3-2*t);if(w<factor)factor=w}return factor}
 const velocity=(p:Vector3)=>p.clone().sub(center).multiply(log).multiplyScalar(weight(p));
 // Integrate a stationary smooth field: fixed mount zones stay exactly fixed;
 // surrounding material flows smoothly rather than a discontinuous vertex mask.
 function deform(point:Vector3){const out=point.clone();if(weight(out)===0)return out;const h=1/24;for(let n=0;n<24;n++){const a=velocity(out),b=velocity(out.clone().addScaledVector(a,h/2)),c=velocity(out.clone().addScaledVector(b,h/2)),d=velocity(out.clone().addScaledVector(c,h));out.addScaledVector(a,h/6).addScaledVector(b,h/3).addScaledVector(c,h/3).addScaledVector(d,h/6)}return out}
 return{deform,weight};
}

// Compute area-weighted smooth vertex normals across coincident vertices within a crease angle,
// so non-indexed deformed meshes (like scaled tires & bodywork) stay silky-smooth on curves
// while preserving crisp edges on grooves and sharp corners.
function computeSmoothCreaseNormals(geometry:BufferGeometry,creaseDeg=42){
 const pos=geometry.getAttribute('position');
 if(!pos||pos.count<3){geometry.computeVertexNormals();return}
 const index=geometry.index,triCount=Math.floor((index?index.count:pos.count)/3);
 const a=new Vector3(),b=new Vector3(),c=new Vector3(),ab=new Vector3(),ac=new Vector3();
 const faceNormals=new Float32Array(triCount*3);
 const faceUnits=new Float32Array(triCount*3);
 const buckets=new Map<string,number[]>();
 const q=(v:number)=>Math.round(v*1e4);
 const vertOf=(t:number,k:number)=>index?index.getX(t*3+k):t*3+k;
 for(let t=0;t<triCount;t++){
  const i0=vertOf(t,0),i1=vertOf(t,1),i2=vertOf(t,2);
  a.fromBufferAttribute(pos,i0);b.fromBufferAttribute(pos,i1);c.fromBufferAttribute(pos,i2);
  ab.subVectors(b,a);ac.subVectors(c,a).crossVectors(ab,ac);
  const len=ac.length();
  faceNormals[t*3]=ac.x;faceNormals[t*3+1]=ac.y;faceNormals[t*3+2]=ac.z;
  if(len>1e-12){faceUnits[t*3]=ac.x/len;faceUnits[t*3+1]=ac.y/len;faceUnits[t*3+2]=ac.z/len}
  for(const vi of [i0,i1,i2]){
   const key=`${q(pos.getX(vi))},${q(pos.getY(vi))},${q(pos.getZ(vi))}`;
   let list=buckets.get(key);if(!list){list=[];buckets.set(key,list)}
   list.push(t);
  }
 }
 const cosLimit=Math.cos(creaseDeg*Math.PI/180);
 const out=new Float32Array(pos.count*3);
 for(let t=0;t<triCount;t++){
  const ux=faceUnits[t*3],uy=faceUnits[t*3+1],uz=faceUnits[t*3+2];
  for(let k=0;k<3;k++){
   const vi=vertOf(t,k);
   const key=`${q(pos.getX(vi))},${q(pos.getY(vi))},${q(pos.getZ(vi))}`;
   const list=buckets.get(key);
   let sx=0,sy=0,sz=0;
   if(list){
    for(const nt of list){
     const dot=ux*faceUnits[nt*3]+uy*faceUnits[nt*3+1]+uz*faceUnits[nt*3+2];
     if(dot>=cosLimit){sx+=faceNormals[nt*3];sy+=faceNormals[nt*3+1];sz+=faceNormals[nt*3+2]}
    }
   }
   const l=Math.hypot(sx,sy,sz);
   if(l>1e-12){out[vi*3]=sx/l;out[vi*3+1]=sy/l;out[vi*3+2]=sz/l}
   else{out[vi*3]=ux;out[vi*3+1]=uy;out[vi*3+2]=uz}
  }
 }
 geometry.setAttribute('normal',new Float32BufferAttribute(out,3));
}

export function deformBody(root:Group,part:Part,scale?:Vec3){
 if(!activeBodyScale(scale))return;
 root.updateMatrixWorld(true);
 const mounts=isScalableTire(part)?measureTireMounts(root,part):undefined;
 const field=bodyScaleField(part,scale!,new Box3().setFromObject(root).getCenter(new Vector3()),mounts);
 const result={movedVertices:0,maxDisplacementMm:0};
 root.traverse(object=>{
  if(!(object instanceof Mesh||object instanceof LineSegments))return;
  const matrix=object.matrixWorld.clone(),inverse=matrix.clone().invert(),geometry=object instanceof Mesh?refineSurface(object.geometry,matrix):object.geometry.clone(),original=geometry.getAttribute('position').clone();
  object.geometry=geometry;object.userData.bodyScaleGeometry=true;
  for(const name of ['position','control0','control1']){const attr=geometry.getAttribute(name);if(!attr)continue;for(let i=0;i<attr.count;i++){const start=new Vector3().fromBufferAttribute(attr,i).applyMatrix4(matrix),deformed=field.deform(start);if(name==='position'&&object instanceof Mesh){const displacement=start.distanceTo(deformed);if(displacement>1e-8)result.movedVertices++;result.maxDisplacementMm=Math.max(result.maxDisplacementMm,displacement)}const p=deformed.applyMatrix4(inverse);attr.setXYZ(i,p.x,p.y,p.z)}attr.needsUpdate=true}
  const positions=geometry.getAttribute('position');
  if(object instanceof Mesh){
   const index=geometry.index,count=index?.count??positions.count,normal=(attr:typeof positions,i:number)=>{const a=new Vector3().fromBufferAttribute(attr,index?index.getX(i):i),b=new Vector3().fromBufferAttribute(attr,index?index.getX(i+1):i+1),c=new Vector3().fromBufferAttribute(attr,index?index.getX(i+2):i+2);return b.sub(a).cross(c.sub(a))};
   for(let i=0;i+2<count;i+=3){const before=normal(original,i),after=normal(positions,i);if(before.lengthSq()>1e-12&&(after.lengthSq()<before.lengthSq()*1e-6||before.dot(after)<=0))throw Error('此比例使接口附近表面折叠，请减小缩放幅度或单独调整方向')}
   computeSmoothCreaseNormals(geometry,42);
  }else{
   const direction=geometry.getAttribute('direction');if(direction)for(let i=0;i<positions.count;i++){const start=new Vector3().fromBufferAttribute(original,i),end=start.clone().add(new Vector3().fromBufferAttribute(direction,i));const delta=field.deform(end.applyMatrix4(matrix)).applyMatrix4(inverse).sub(new Vector3().fromBufferAttribute(positions,i));direction.setXYZ(i,delta.x,delta.y,delta.z)}if(direction)direction.needsUpdate=true;
  }
  geometry.computeBoundingBox();geometry.computeBoundingSphere();
 });
 root.userData.bodyScaleResult=result;
}
