import {Matrix4,Quaternion,Vector3,Euler} from 'three';
import {portsForPart,syncParametricParts,type ConnectionPort} from './connection-catalog';
import {isValidParametricSpec,normalizeParametricSpec} from './parametric-pods/types';
import type {Part} from './types';
import {shaftLength,shaftEngagement} from './shaft';
import {validateDrivetrainConfig,type DrivetrainConfig} from './drivetrain-config';
export type Vec3=[number,number,number];
export type PartInstance={id:string;partId:string;position:Vec3;rotation:Vec3;color:string;visible:boolean;bodyScale?:Vec3};
export type Endpoint={instanceId:string;portId:string};
export type Mate={id:string;name?:string;slide?:number;a:Endpoint;b:Endpoint};
export type GroupPivot={instanceId:string;portId?:string};
export type FixedGroup={id:string;name:string;memberIds:string[];pivot?:GroupPivot};
export type AssemblyDocument={format:'toycreator-assembly';version:2;id:string;name:string;instances:PartInstance[];connections:Mate[];customParts:Part[];grid:boolean;gridSize:number;groups?:FixedGroup[];drivetrain?:DrivetrainConfig};
export type ProjectRecord={kind:'assembly-project';id:string;createdAt:number;updatedAt:number;draft:AssemblyDocument;saved?:AssemblyDocument;savedAt?:number;thumbnail?:string;validation?:{checkedAt:number;issues:import('./save-validation').ValidationIssue[]};savedValidation?:{checkedAt:number;issues:import('./save-validation').ValidationIssue[]};deletedAt?:number};
export function connectionCode(mate:Mate){return 'C-'+(mate.id.startsWith('mate-')?mate.id.slice(5).padStart(3,'0'):mate.id.slice(0,8))}
export function connectionName(mate:Mate,instances:PartInstance[],catalog:Part[]){
  const endpoint=(ep:Endpoint)=>{const index=instances.findIndex(i=>i.id===ep.instanceId),instance=instances[index];return `${catalog.find(p=>p.id===instance?.partId)?.name??instance?.partId??'零件'} #${index+1} · ${portsForPart(instance?.partId??'').find(p=>p.id===ep.portId)?.label??ep.portId}`};
  return mate.name?.trim()||`${endpoint(mate.a)} ↔ ${endpoint(mate.b)}`;
}
export function createDocument(name='未命名摩托车'):AssemblyDocument{return{format:'toycreator-assembly',version:2,id:crypto.randomUUID(),name,instances:[],connections:[],customParts:[],grid:true,gridSize:8}}
export function assemblyConnectivity(instances:PartInstance[],connections:Mate[]){
  const neighbors=new Map(instances.map(i=>[i.id,new Set<string>()]));
  for(const m of connections)if(neighbors.has(m.a.instanceId)&&neighbors.has(m.b.instanceId)){neighbors.get(m.a.instanceId)!.add(m.b.instanceId);neighbors.get(m.b.instanceId)!.add(m.a.instanceId)}
  const seen=new Set<string>(),groups:string[][]=[];
  for(const i of instances){if(seen.has(i.id))continue;const group=[i.id];seen.add(i.id);for(let n=0;n<group.length;n++)for(const id of neighbors.get(group[n])!){if(!seen.has(id)){seen.add(id);group.push(id)}}groups.push(group)}
  return{groups:groups.sort((a,b)=>b.length-a.length),isolated:instances.filter(i=>!neighbors.get(i.id)!.size).map(i=>i.id)};
}
export function quaternion(rotation:Vec3){return new Quaternion().setFromEuler(new Euler(...rotation.map(v=>v*Math.PI/180) as Vec3,'XYZ'))}
export function portWorld(port:ConnectionPort,instance:PartInstance){const q=quaternion(instance.rotation);return{position:new Vector3(...port.position).applyQuaternion(q).add(new Vector3(...instance.position)),normal:new Vector3(...port.normal).applyQuaternion(q),up:new Vector3(...(port.up??(Math.abs(port.normal[1])>.9?[0,0,1]:[0,1,0]) as Vec3)).applyQuaternion(q)}}
export function compatible(a:ConnectionPort,b:ConnectionPort){if((a.maxSocketDepth!==undefined&&(b.depth??8)>a.maxSocketDepth+.02)||(b.maxSocketDepth!==undefined&&(a.depth??8)>b.maxSocketDepth+.02))return false;if(a.family||b.family){if(a.family!==b.family)return false;return (a.kind==='bar'&&['clip','bar-hole'].includes(b.kind))||(b.kind==='bar'&&['clip','bar-hole'].includes(a.kind))||(a.kind==='ball'&&b.kind==='ball-socket')||(b.kind==='ball'&&a.kind==='ball-socket')||(a.kind==='hinge-plug'&&b.kind==='hinge-socket')||(b.kind==='hinge-plug'&&a.kind==='hinge-socket')||(a.kind==='profile-plug'&&b.kind==='profile-socket')||(b.kind==='profile-plug'&&a.kind==='profile-socket')||(a.kind==='rim'&&b.kind==='tire')||(b.kind==='rim'&&a.kind==='tire')||(a.kind==='engine-piston'&&b.kind==='engine-cylinder')||(b.kind==='engine-piston'&&a.kind==='engine-cylinder')||(a.kind==='engine-ball'&&b.kind==='engine-socket')||(b.kind==='engine-ball'&&a.kind==='engine-socket')||(a.kind==='chain-pin'&&b.kind==='chain-clip')||(b.kind==='chain-pin'&&a.kind==='chain-clip')}return (a.kind==='pin'&&b.kind==='pin-hole')||(b.kind==='pin'&&a.kind==='pin-hole')||(a.kind==='axle'&&(b.kind==='axle-hole'||b.kind==='pin-hole'))||(b.kind==='axle'&&(a.kind==='axle-hole'||a.kind==='pin-hole'))||(a.kind==='stud'&&b.kind==='stud-hole')||(b.kind==='stud'&&a.kind==='stud-hole')}
// Match the entry face to the male zone's shoulder, including thin sockets.
// The rear of these F1-R sockets is enclosed by bodywork. Both face IDs
// remain readable for saved documents and for inspection of the geometry.
const enclosedPinFace:Record<string,string>={
 'ap1-f1-sidepod-l':'-b','ap1-f1-sidepod-r':'-a',
 'ap1-f1-bargeboard-l':'-b','ap1-f1-bargeboard-r':'-a','ap1-f1-rear-wing':'-a',
};
// Adjacent coaxial bores can share an internal face. Keep those endpoints
// for saved documents but do not offer the seam as a pin insertion face.
export function pinApproach(hole:ConnectionPort,ports:readonly ConnectionPort[],partId:string):'open'|'buried'|'recessed'{
 if(hole.kind!=='pin-hole')return 'open';
 const closed=enclosedPinFace[partId.replace(/^mirror-x:/,'')];
 if(closed&&hole.id.endsWith(closed))return 'buried';
 let recessed=false;
 for(const other of ports){
  if(other.kind!=='pin-hole'||other===hole)continue;
  const gap=(hole.depth??8)/2+(other.depth??8)/2;
  if(!hole.normal.every((n,i)=>Math.abs(n+other.normal[i])<.001))continue;
  const facesAt=(distance:number)=>hole.normal.every((n,i)=>
   Math.abs(hole.position[i]+n*distance-other.position[i])<.02);
  if(facesAt(gap))return 'buried';
  // With a second wall one stud away, seat the collar here so the
  // opposite end of a 2L pin stops before reaching the second wall.
  if(hole.depth===4&&other.depth===4&&facesAt(gap+8))recessed=true;
 }
 return recessed?'recessed':'open';
}
export function pinFitPenalty(a:ConnectionPort,b:ConnectionPort,side:ReturnType<typeof pinApproach>){
 const pin=a.kind==='pin'?a:b,hole=pin===a?b:a;
 if(pin.kind!=='pin'||hole.kind!=='pin-hole')return 0;
 if(side==='buried')return Infinity;
 if((hole.depth??8)>4.02)return 0;
 if((pin.depth??8)>4.02)return 2;
 return side==='recessed'&&Math.abs(pin.position[0])>2.02?1:0;
}
export function preferredSource(sources:readonly ConnectionPort[],target:ConnectionPort,siblings:readonly ConnectionPort[],sourceId:string,targetId:string){
 const side=pinApproach(target,siblings,targetId);
 let best:ConnectionPort|undefined,score=Infinity;
 for(const source of sources){
  if(!compatible(source,target))continue;
  const penalty=pinFitPenalty(source,target,source.kind==='pin-hole'?pinApproach(source,sources,sourceId):side);
  if(!penalty)return source;
  if(penalty<score){best=source;score=penalty}
 }
 return best;
}
// A shaft port represents a whole segment. A blind socket must stop the
// physical tip at the bottom, not insert a full segment through the wall.
export function blindSlide(source:ConnectionPort,target:ConnectionPort,sourceId:string,targetId:string){
 const moving=source.kind==='axle',shaft=moving?source:target,socket=moving?target:source;
 if(shaft.kind!=='axle'||socket.kind!=='axle-hole'||!socket.blind)return;
 const length=shaftLength(moving?sourceId:targetId);
 if(!length)return;
 const depth=socket.depth??8,segment=shaft.depth??8;
 const tip=shaft.position[0]*shaft.normal[0]+segment/2;
 if(Math.abs(tip-length/2)>.02||depth>=segment)return;
 return segment-depth;
}
export function solveSnap(source:ConnectionPort,target:ConnectionPort,instance:PartInstance,sourceId:string,rotation?:Vec3){
 const pose=rotation?solveMatePreservingRotation(source,target,instance,rotation):solveMate(source,target,instance);
 const slide=blindSlide(source,target,sourceId,instance.partId);
 if(slide!==undefined){
  pose.position=new Vector3(...pose.position).addScaledVector(portWorld(target,instance).normal,slide).toArray();
 }
 return pose;
}
export function matingAnchor(port:ConnectionPort){const sign=port.kind==='pin-hole'||port.kind==='axle-hole'?1:port.kind==='pin'||port.kind==='axle'?-1:0;return new Vector3(...port.position).addScaledVector(new Vector3(...port.normal),sign*(port.depth??8)/2)}
export function matingWorld(port:ConnectionPort,instance:PartInstance){return matingAnchor(port).applyQuaternion(quaternion(instance.rotation)).add(new Vector3(...instance.position))}
export function occupied(instanceId:string,port:ConnectionPort,instances:PartInstance[],connections:Mate[]){
  const instance=instances.find(i=>i.id===instanceId),candidate:Occupancy={instanceId,group:port.group,bar:barSegment(port),range:shaftEngagement(instance?.partId??'',port)};
  return connections.some(m=>mateOccupancy(m,instances).some(o=>occupancyOverlaps(o,candidate)));
}
export type Occupancy={instanceId:string;group:string;range?:[number,number];bar?:ConnectionPort};
function barSegment(p?:ConnectionPort){
  return p?.kind==='bar'&&p.family==='bar-3.2'?p:undefined;
}
export function occupancyOverlaps(a:Occupancy,b:Occupancy){
  if(a.instanceId!==b.instanceId)return false;
  if(a.range&&b.range)return Math.min(a.range[1],b.range[1])-Math.max(a.range[0],b.range[0])>.02;
  if(a.group===b.group)return true;
  if(!a.bar||!b.bar)return false;
  const axis=new Vector3(...a.bar.normal);
  if(Math.abs(axis.dot(new Vector3(...b.bar.normal)))<.999)return false;
  const d=new Vector3(...b.bar.position).sub(new Vector3(...a.bar.position));
  const along=d.dot(axis);
  return d.addScaledVector(axis,-along).lengthSq()<.02**2&&
    Math.abs(along)<((a.bar.depth??3.2)+(b.bar.depth??3.2))/2-.02;
}
export function mateOccupancy(m:Mate,instances:PartInstance[]):Occupancy[]{return[m.a,m.b].map((ep,index)=>{const i=instances.find(i=>i.id===ep.instanceId),p=portsForPart(i?.partId??'').find(p=>p.id===ep.portId),other=index===0?m.b:m.a,oi=instances.find(i=>i.id===other.instanceId),op=portsForPart(oi?.partId??'').find(p=>p.id===other.portId);return{instanceId:ep.instanceId,group:p?.group??ep.portId,bar:barSegment(p),range:p?shaftEngagement(i?.partId??'',p,op?.depth??8,m.slide??0):undefined}})}
export function freePorts(instance:PartInstance,instances:PartInstance[],connections:Mate[]){return portsForPart(instance.partId).filter(p=>!occupied(instance.id,p,instances,connections))}
export function compatibleParts(selected:PartInstance|undefined,instances:PartInstance[],connections:Mate[],catalog:Part[],portId?:string){
  if(!selected)return catalog;
  const targets=freePorts(selected,instances,connections).filter(p=>!portId||p.id===portId);
  return catalog.filter(part=>portsForPart(part.id).some(source=>targets.some(target=>compatible(source,target))));
}
function frame(normal:Vector3,up:Vector3){const z=normal.clone().normalize(),y=up.clone().addScaledVector(z,-up.dot(z)).normalize(),x=new Vector3().crossVectors(y,z).normalize();return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x,y,z))}
export function solveMate(source:ConnectionPort,target:ConnectionPort,targetInstance:PartInstance,twistDegrees=0):{position:Vec3;rotation:Vec3}{
  if(!compatible(source,target))throw Error('这两个接口类型不兼容');
  if((([source.kind,target.kind].includes('axle-hole')&&[source.kind,target.kind].includes('axle'))||([source.kind,target.kind].includes('profile-plug')&&[source.kind,target.kind].includes('profile-socket')))&&Math.abs(twistDegrees/90-Math.round(twistDegrees/90))>1e-8)throw Error('十字轴只能按 90° 截面相位对齐');
  const world=portWorld(target,targetInstance);
  const targetFrame=frame(world.normal.clone().negate(),world.up),sourceFrame=frame(new Vector3(...source.normal),new Vector3(...(source.up??(Math.abs(source.normal[1])>.9?[0,0,1]:[0,1,0]) as Vec3)));
  const result=targetFrame.multiply(sourceFrame.invert());
  if(twistDegrees)result.premultiply(new Quaternion().setFromAxisAngle(world.normal,twistDegrees*Math.PI/180));
  const position=matingWorld(target,targetInstance).sub(matingAnchor(source).applyQuaternion(result));
  const euler=new Euler().setFromQuaternion(result,'XYZ');
  const clean=(v:number)=>Math.abs(v)<1e-10?0:Math.round(v*1e9)/1e9;
  return{position:position.toArray().map(clean) as Vec3,rotation:[euler.x,euler.y,euler.z].map(v=>clean(v*180/Math.PI)) as Vec3};
}
export function mateError(mate:Mate,instances:PartInstance[]){
  const a=instances.find(i=>i.id===mate.a.instanceId),b=instances.find(i=>i.id===mate.b.instanceId);
  if(!a||!b)throw Error('连接引用了不存在的实例');
  const pa=portsForPart(a.partId).find(p=>p.id===mate.a.portId),pb=portsForPart(b.partId).find(p=>p.id===mate.b.portId);
  if(!pa||!pb||!compatible(pa,pb))throw Error('连接点不存在或类型不兼容');
  const wa=portWorld(pa,a),wb=portWorld(pb,b);
  const keyed=([pa.kind,pb.kind].includes('axle-hole')&&[pa.kind,pb.kind].includes('axle'))||([pa.kind,pb.kind].includes('profile-plug')&&[pa.kind,pb.kind].includes('profile-socket')),phase=Math.abs(wa.up.dot(wb.up));
  const ap=matingWorld(pa,a),bp=matingWorld(pb,b);
  if(mate.slide!==undefined){if(!Number.isFinite(mate.slide))throw Error('轴向偏移无效');const male=pa.kind==='axle'?{p:pa,i:a,n:wa.normal,anchor:ap,depth:pb.depth??8}:pb.kind==='axle'?{p:pb,i:b,n:wb.normal,anchor:bp,depth:pa.depth??8}:undefined;if(!male||!shaftLength(male.i.partId))throw Error('仅普通十字轴支持轴向调整');const range=shaftEngagement(male.i.partId,male.p,male.depth,mate.slide)!,half=shaftLength(male.i.partId)!/2;if(range[0]<-half-.02||range[1]>half+.02)throw Error('插接位置超出轴的有效长度');male.anchor.addScaledVector(male.n,mate.slide)}
  return{distance:ap.distanceTo(bp),axisDot:wa.normal.dot(wb.normal),phaseError:keyed?Math.min(phase,Math.abs(1-phase)):0};
}
export function solveMatePreservingRotation(source:ConnectionPort,target:ConnectionPort,targetInstance:PartInstance,rotation:Vec3){
  const base=solveMate(source,target,targetInstance),delta=quaternion(rotation).multiply(quaternion(base.rotation).invert()),axis=portWorld(target,targetInstance).normal;
  let twist=2*Math.atan2(new Vector3(delta.x,delta.y,delta.z).dot(axis),delta.w)*180/Math.PI;
  if(([source.kind,target.kind].includes('axle')&&[source.kind,target.kind].includes('axle-hole'))||([source.kind,target.kind].includes('profile-plug')&&[source.kind,target.kind].includes('profile-socket')))twist=Math.round(twist/90)*90;
  return solveMate(source,target,targetInstance,twist);
}
export function relocateInstance(doc:AssemblyDocument,instance:PartInstance,connection?:Mate):AssemblyDocument{
  if(!doc.instances.some(i=>i.id===instance.id))return doc;
  return{...doc,instances:doc.instances.map(i=>i.id===instance.id?instance:i),connections:[...doc.connections.filter(m=>m.a.instanceId!==instance.id&&m.b.instanceId!==instance.id),...(connection?[connection]:[])]};
}
function vector(value:unknown):value is Vec3{return Array.isArray(value)&&value.length===3&&value.every(n=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<=10000)}
export function validateAssembly(value:unknown,options:{allowInvalidConnections?:boolean}={}):AssemblyDocument{
  if(!value||typeof value!=='object')throw Error('项目文件无效');const doc=value as AssemblyDocument;
  if(doc.format!=='toycreator-assembly'||doc.version!==2||typeof doc.id!=='string'||typeof doc.name!=='string'||!Array.isArray(doc.instances)||doc.instances.length>400||!Array.isArray(doc.connections)||doc.connections.length>1500||!Array.isArray(doc.customParts)||doc.customParts.length>30)throw Error('请选择有效的 ToyCreator 装配项目');
  const ids=new Set<string>();for(const i of doc.instances){if(typeof i.id!=='string'||ids.has(i.id)||typeof i.partId!=='string'||!vector(i.position)||!vector(i.rotation)||!/^#[\da-f]{6}$/i.test(i.color)||typeof i.visible!=='boolean')throw Error('零件实例数据无效');if(i.bodyScale!==undefined&&(!vector(i.bodyScale)||i.bodyScale.some(v=>v<.5||v>2)))throw Error('外壳缩放须为 50%–200%');ids.add(i.id)}
  if(doc.groups!==undefined){if(!Array.isArray(doc.groups)||doc.groups.length>125)throw Error('固定组合数据无效');const grouped=new Set<string>(),groupIds=new Set<string>();for(const g of doc.groups){if(!g||typeof g.id!=='string'||groupIds.has(g.id)||typeof g.name!=='string'||!g.name.trim()||g.name.length>60||!Array.isArray(g.memberIds)||g.memberIds.length<2||g.memberIds.some(id=>typeof id!=='string'||!ids.has(id)||grouped.has(id)))throw Error('组合成员缺失、重复或被多个组合占用');groupIds.add(g.id);for(const id of g.memberIds){if(grouped.has(id))throw Error('组合成员重复');grouped.add(id)}if(g.pivot&&(!g.memberIds.includes(g.pivot.instanceId)||(g.pivot.portId!==undefined&&!portsForPart(doc.instances.find(i=>i.id===g.pivot!.instanceId)!.partId).some(p=>p.id===g.pivot!.portId))))throw Error('组合旋转中心无效')}}
  for(const p of doc.customParts){
    if(p.format==='parametric'){
      if(p.sourceType!=='custom'||!isValidParametricSpec(p.parametric))throw Error('参数化自定义零件数据无效');
      p.parametric=normalizeParametricSpec(p.parametric);
      continue;
    }
    if(p.sourceType!=='custom'||typeof p.data!=='string'||!p.data.startsWith('data:')||!['glb','stl','dat','ldr','mpd'].includes(p.format??''))throw Error('自定义零件数据无效');
  }
  syncParametricParts(doc.customParts);
  const used:Occupancy[]=[],mateIds=new Set<string>();
  for(const m of doc.connections){
    if(m.name!==undefined&&(typeof m.name!=='string'||m.name.length>120))throw Error('连接名称最多 120 个字符');
    if(typeof m.id!=='string'||mateIds.has(m.id)||!m.a||!m.b||typeof m.a.instanceId!=='string'||typeof m.b.instanceId!=='string'||typeof m.a.portId!=='string'||typeof m.b.portId!=='string')throw Error('连接数据无效');mateIds.add(m.id);
    if(m.slide!==undefined&&(typeof m.slide!=='number'||!Number.isFinite(m.slide)))throw Error('轴向偏移数据无效');
    if(options.allowInvalidConnections)continue;
    if(m.a.instanceId===m.b.instanceId)throw Error('连接数据无效');
    const err=mateError(m,doc.instances);if(err.distance>.02||err.axisDot>-.999||err.phaseError>.001)throw Error('连接点位置、朝向或十字截面相位不一致，请修正后导入');
    for(const o of mateOccupancy(m,doc.instances)){if(used.some(p=>occupancyOverlaps(p,o)))throw Error('一个连接位置被重复占用');used.push(o)}
  }
  if(doc.drivetrain!==undefined)validateDrivetrainConfig(doc.drivetrain);
  return structuredClone({...doc,name:doc.name.slice(0,60),grid:!!doc.grid,gridSize:[4,5,8,10,20].includes(doc.gridSize)?doc.gridSize:8});
}
