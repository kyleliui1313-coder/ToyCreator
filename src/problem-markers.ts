import {connectionCode,mateError,matingWorld,portWorld,type AssemblyDocument,type Vec3} from './assembly';
import {portsForPart} from './connection-catalog';
import type {ValidationIssue} from './save-validation';
export function problemLocations(doc:Pick<AssemblyDocument,'instances'|'connections'>,issue:ValidationIssue,center:(id:string)=>Vec3|undefined):Vec3[]{
 const valid=(p:number[]|undefined):p is Vec3=>!!p&&p.length===3&&p.every(Number.isFinite);
 if(valid(issue.point))return[issue.point];
 const points:Vec3[]=[];
 if(issue.kind==='interface')for(const mate of doc.connections){let invalid=false;try{const e=mateError(mate,doc.instances);invalid=e.distance>.02||e.axisDot>-.999||e.phaseError>.001}catch{invalid=true}
  if(!issue.message.includes(connectionCode(mate))&&!(invalid&&(!issue.instanceIds.length||issue.instanceIds.some(id=>id===mate.a.instanceId||id===mate.b.instanceId))))continue;
  for(const ep of[mate.a,mate.b]){const i=doc.instances.find(i=>i.id===ep.instanceId),p=portsForPart(i?.partId??'').find(p=>p.id===ep.portId);if(!i||!p)continue;points.push(matingWorld(p,i).addScaledVector(portWorld(p,i).normal,p.kind==='axle'?mate.slide??0:0).toArray() as Vec3)}
 }
 if(!points.length)for(const id of issue.instanceIds){const p=center(id);if(valid(p))points.push(p)}
 return points.filter((p,index)=>valid(p)&&!points.slice(0,index).some(q=>p.every((v,axis)=>Math.abs(v-q[axis])<.001)));
}
