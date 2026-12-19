import {Vector3} from 'three';
import {assemblyConnectivity,compatible,mateError,mateOccupancy,matingWorld,occupancyOverlaps,portWorld,quaternion,validateAssembly,type AssemblyDocument,type Mate,type PartInstance,type Vec3} from './assembly';
import type {Part} from './types';
import {portsForPart} from './connection-catalog';
import {shaftLength} from './shaft';
export function shaftMate(doc:AssemblyDocument,mate:Mate){for(const [rodEp,socketEp]of [[mate.a,mate.b],[mate.b,mate.a]]){const rod=doc.instances.find(i=>i.id===rodEp.instanceId),socket=doc.instances.find(i=>i.id===socketEp.instanceId),port=portsForPart(rod?.partId??'').find(p=>p.id===rodEp.portId),socketPort=portsForPart(socket?.partId??'').find(p=>p.id===socketEp.portId);if(rod&&socket&&shaftLength(rod.partId)&&port?.kind==='axle'&&socketPort&&['pin-hole','axle-hole'].includes(socketPort.kind))return{rod,socket,rodEp,socketEp,port,socketPort,mate}}}
export function shaftMates(doc:AssemblyDocument,id:string){return doc.connections.filter(m=>[m.a.instanceId,m.b.instanceId].includes(id)).map(m=>shaftMate(doc,m)).filter((m):m is NonNullable<typeof m>=>!!m)}
export function centeringReferences(doc:AssemblyDocument,mateId:string,movingId:string,parts:Part[],localAxis=0){
 const mate=doc.connections.find(m=>m.id===mateId),info=mate&&shaftMate(doc,mate),rod=info?.rod??doc.instances.find(i=>i.id===movingId);if(!rod)return[];
 const groups=assemblyConnectivity(doc.instances,doc.connections.filter(m=>!shaftMate(doc,m))).groups,moving=new Set(groups.find(g=>g.includes(movingId))),related=new Set<string>([rod.id]);
 for(const m of shaftMates(doc,rod.id))for(const id of groups.find(g=>g.includes(m.socket.id))??[])related.add(id);
 const axis=new Vector3().setComponent(info?0:localAxis,1).applyQuaternion(quaternion(rod.rotation));
 const score=(i:PartInstance)=>{const p=parts.find(p=>p.id===i.partId),ports=portsForPart(i.partId),wheel=p?.category==='车轮',delta=new Vector3(...i.position).sub(new Vector3(...rod.position)),distance=delta.length(),coaxial=wheel&&delta.addScaledVector(axis,-delta.dot(axis)).length()<.02&&ports.some(p=>Math.abs(portWorld(p,i).normal.dot(axis))>.999);return(coaxial?2000:0)+(related.has(i.id)?1000:0)+(wheel?(ports.some(p=>p.kind==='tire')?300:ports.some(p=>p.kind==='rim')?200:250):0)+(i.id===rod.id?100:0)-distance*.001};
 return doc.instances.filter(i=>!moving.has(i.id)).sort((a,b)=>score(b)-score(a));
}
export function defaultCenterAxis(partId:string):0|1|2{if(shaftLength(partId))return 0;const points=portsForPart(partId).map(p=>p.position),spans=[0,1,2].map(axis=>points.length?Math.max(...points.map(p=>p[axis]))-Math.min(...points.map(p=>p[axis])):0);return spans.indexOf(Math.max(...spans)) as 0|1|2}
export function centerUnmatedInstance(doc:AssemblyDocument,id:string,localAxis:0|1|2,movingCenter:Vec3,reference?:{instanceId:string;center:Vec3},distance?:number){
 const instance=doc.instances.find(i=>i.id===id);if(!instance)throw Error('请选择场景零件');
 const group=assemblyConnectivity(doc.instances,doc.connections.filter(m=>!shaftMate(doc,m))).groups.find(g=>g.includes(id))!,move=new Set(group),axis=new Vector3().setComponent(localAxis,1).applyQuaternion(quaternion(instance.rotation));
 if(distance===undefined&&(!reference||move.has(reference.instanceId)||!doc.instances.some(i=>i.id===reference.instanceId)))throw Error('请选择不会随杆件移动的居中参照对象');
 const delta=distance??new Vector3(...reference!.center).sub(new Vector3(...movingCenter)).dot(axis);if(!Number.isFinite(delta)||Math.abs(delta)>10000)throw Error('居中距离无效');
 let next=reattachShafts({...doc,instances:doc.instances.map(i=>move.has(i.id)?{...i,position:new Vector3(...i.position).addScaledVector(axis,delta).toArray() as Vec3}:i)});
 for(const movingId of move)next=connectCoincident(next,next.instances.find(i=>i.id===movingId)!);
 return{document:next,movedIds:[...move]};
}
function reattachShafts(doc:AssemblyDocument){const next=structuredClone(doc),used:ReturnType<typeof mateOccupancy>=[];
 // Reserve unaffected interfaces first so sliding cannot steal an occupied bore.
 for(const m of next.connections)if(!shaftMate(next,m))used.push(...mateOccupancy(m,next.instances));
 next.connections=next.connections.map(m=>{const info=shaftMate(next,m);if(!info)return m;let best:Mate|undefined,score=Infinity;
  for(const p of portsForPart(info.rod.partId).filter(p=>p.kind==='axle'))for(const q of portsForPart(info.socket.partId).filter(q=>q.group===info.socketPort.group)){
   const wp=portWorld(p,info.rod),delta=matingWorld(q,info.socket).sub(matingWorld(p,info.rod)),slide=delta.dot(wp.normal),candidate:Mate={...m,slide:Math.abs(slide)<1e-8?0:slide,a:m.a.instanceId===info.rod.id?{instanceId:info.rod.id,portId:p.id}:{instanceId:info.socket.id,portId:q.id},b:m.b.instanceId===info.rod.id?{instanceId:info.rod.id,portId:p.id}:{instanceId:info.socket.id,portId:q.id}};
   try{const e=mateError(candidate,next.instances),slots=mateOccupancy(candidate,next.instances);if(e.distance>.02||e.axisDot>-.999||e.phaseError>.001||slots.some(o=>used.some(u=>occupancyOverlaps(o,u))))continue;const cost=Math.abs(slide)+(p.id===info.port.id?0:.001);if(cost<score){score=cost;best=candidate}}catch{/* Not a full engagement inside the shaft. */}
  }
  if(!best)throw Error('调整后插接长度不足、孔轴未对齐或与其他接口占用冲突');used.push(...mateOccupancy(best,next.instances));return best;
 });validateAssembly(next);return next;
}
export function adjustAlongShaft(doc:AssemblyDocument,mateId:string,movingId:string,distance?:number,reference?:{instanceId:string;center:Vec3}){const m=doc.connections.find(m=>m.id===mateId),info=m&&shaftMate(doc,m);if(!info||![info.rod.id,info.socket.id].includes(movingId))throw Error('请选择已连接到普通十字轴的零件');
 const axis=new Vector3(1,0,0).applyQuaternion(quaternion(info.rod.rotation));
 // Centre the actual socket frame, not an asymmetric part's arbitrary origin.
 const movingCenter=movingId===info.rod.id?new Vector3(...info.rod.position):portWorld(info.socketPort,info.socket).position;
 const centered=distance??(reference?new Vector3(...reference.center).sub(movingCenter).dot(axis):movingId===info.rod.id?portWorld(info.socketPort,info.socket).position.sub(movingCenter).dot(axis):new Vector3(...info.rod.position).sub(movingCenter).dot(axis));
 if(!Number.isFinite(centered)||Math.abs(centered)>10000)throw Error('轴向距离无效');
 const rigid=doc.connections.filter(m=>!shaftMate(doc,m)),group=assemblyConnectivity(doc.instances,rigid).groups.find(g=>g.includes(movingId))!;
 const fixedId=movingId===info.rod.id?info.socket.id:info.rod.id;if(group.includes(fixedId))throw Error('其他固定连接形成闭环，无法单独沿轴调整，请先断开相关固定连接');
 if(reference&&distance===undefined){if(!doc.instances.some(i=>i.id===reference.instanceId)||!reference.center.every(Number.isFinite))throw Error('居中参照对象无效');if(group.includes(reference.instanceId))throw Error('参照对象会随选中零件一起移动，请选择固定的其他零件');}
 const move=new Set(group),next={...doc,instances:doc.instances.map(i=>move.has(i.id)?{...i,position:new Vector3(...i.position).addScaledVector(axis,centered).toArray() as [number,number,number]}:i)};
 return{document:reattachShafts(next),movedIds:[...move]};
}
export function connectCoincident(doc:AssemblyDocument,instance:PartInstance){const next={...doc,connections:[...doc.connections]},used=doc.connections.flatMap(m=>mateOccupancy(m,doc.instances));for(const other of next.instances){if(other.id===instance.id)continue;for(const p of portsForPart(other.partId))for(const q of portsForPart(instance.partId)){if(!compatible(p,q))continue;const m:Mate={id:crypto.randomUUID(),a:{instanceId:other.id,portId:p.id},b:{instanceId:instance.id,portId:q.id}};try{const e=mateError(m,next.instances),slots=mateOccupancy(m,next.instances);if(e.distance>.02||e.axisDot>-.999||e.phaseError>.001||slots.some(o=>used.some(u=>occupancyOverlaps(o,u))))continue;next.connections.push(m);used.push(...slots)}catch{/* Free placement remains available. */}}}return next}
