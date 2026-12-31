import {Vector3,Box3} from 'three';
import {mateError,portWorld,quaternion,type Mate,type PartInstance,type Vec3} from './assembly';
import {portsForPart} from './connection-catalog';
// Permit nominal interference only at a valid, occupied mechanical interface.
// No connected pair is exempted as a whole; body collisions remain errors.
export type ContactZone=
 | {kind:'sphere';center:Vec3;radius:number}
 | {kind:'cylinder'|'rim';center:Vec3;axis:Vec3;radius:number;half:number;inner?:number};

export function contactZones(a:PartInstance,b:PartInstance,mates:Mate[],boundsA:Box3,boundsB:Box3):ContactZone[]{
 const volumes:ContactZone[]=[];
 for(const mate of mates){if(![mate.a.instanceId,mate.b.instanceId].includes(a.id)||![mate.a.instanceId,mate.b.instanceId].includes(b.id))continue;
  try{const e=mateError(mate,[a,b]);if(e.distance>.02||e.axisDot>-.999||e.phaseError>.001)continue}catch{continue}
  const ea=mate.a.instanceId===a.id?mate.a:mate.b,eb=mate.a.instanceId===a.id?mate.b:mate.a,pa=portsForPart(a.partId).find(p=>p.id===ea.portId)!,pb=portsForPart(b.partId).find(p=>p.id===eb.portId)!;
  if(pa.kind==='ball-socket'||pb.kind==='ball-socket'){
   const socket=pa.kind==='ball-socket'?{port:pa,instance:a}:{port:pb,instance:b},center=portWorld(socket.port,socket.instance).position;
   volumes.push({kind:'sphere',center:center.toArray(),radius:3.4});continue;
  }
  if(pa.kind==='rim'||pb.kind==='rim'){
   const rim=pa.kind==='rim'?a:b,bounds=pa.kind==='rim'?boundsA:boundsB,radius=Math.max(Math.abs(bounds.min.x),Math.abs(bounds.max.x),Math.abs(bounds.min.y),Math.abs(bounds.max.y)),half=Math.max(Math.abs(bounds.min.z),Math.abs(bounds.max.z));
   volumes.push({kind:'rim',center:rim.position,axis:new Vector3(0,0,1).applyQuaternion(quaternion(rim.rotation)).toArray(),radius,half:half+.6});continue;
  }
  const socketIndex=[pa,pb].findIndex(p=>['pin-hole','axle-hole','stud-hole','engine-cylinder','engine-socket','chain-clip','clip','bar-hole','hinge-socket','profile-socket'].includes(p.kind));if(socketIndex<0)continue;
  const port=socketIndex===0?pa:pb,instance=socketIndex===0?a:b,frame=portWorld(port,instance),kind=port.kind;
  const radius=kind==='engine-cylinder'?6.5:kind==='engine-socket'?2.5:kind==='chain-clip'?2.3:kind==='clip'?(port.family==='universal-3l'?2.65:1.9):kind==='bar-hole'||kind==='hinge-socket'?1.9:kind==='profile-socket'?4.2:2.9,half=kind==='engine-cylinder'?8:kind==='engine-socket'?3:kind==='stud-hole'?2.4:kind==='chain-clip'?3:(port.depth??8)/2+.25;
  volumes.push({kind:'cylinder',center:frame.position.toArray(),axis:frame.normal.toArray(),radius,half});
  // Only the raised collar at the mating face may touch the counterbore.
  // 2L pins have a central collar, 3L pins have one at local x = -4 mm.
  const plug=socketIndex===0?pb:pa;
  if(kind==='pin-hole'&&plug.kind==='pin'&&(port.depth??8)>4){
   const pinId=(socketIndex===0?b:a).partId,pin=pinId.replace(/^mirror-x:/,'');
   const collar=pin==='2780'?0:pin==='32556a'||pin==='6558'?-4:undefined;
   const anchor=plug.position[0]-plug.normal[0]*(plug.depth??8)/2;
   const localX=pinId.startsWith('mirror-x:')?-anchor:anchor;
   if(collar!==undefined&&Math.abs(localX-collar)<.02){
    const center=frame.position.clone().addScaledVector(frame.normal,(port.depth??8)/2);
    volumes.push({kind:'rim',center:center.toArray(),axis:frame.normal.toArray(),inner:2.85,radius:3.22,half:.81});
   }
  }
 }
 return volumes;
}

export function contactAllowance(a:PartInstance,b:PartInstance,mates:Mate[],boundsA:Box3,boundsB:Box3):(p:Vector3)=>boolean{
 const volumes=contactZones(a,b,mates,boundsA,boundsB).map(zone=>{
  const center=new Vector3(...zone.center);
  if(zone.kind==='sphere')return (point:Vector3)=>point.distanceToSquared(center)<=zone.radius**2;
  const axis=new Vector3(...zone.axis);
  return (point:Vector3)=>{
   const delta=point.clone().sub(center),axial=delta.dot(axis);
   if(Math.abs(axial)>zone.half)return false;
   const radial=delta.addScaledVector(axis,-axial).length();
   if(zone.inner!==undefined)return radial>=zone.inner&&radial<=zone.radius;
   return zone.kind==='rim'?radial>=zone.radius-1.2&&radial<=zone.radius+.6:radial<=zone.radius;
  };
 });
 return point=>volumes.some(inside=>inside(point));
}

