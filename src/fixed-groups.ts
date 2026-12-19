import {Euler,Quaternion,Vector3} from 'three';
import {quaternion,matingWorld,mateError,type AssemblyDocument,type FixedGroup,type Mate,type PartInstance,type Vec3} from './assembly';
import {portsForPart} from './connection-catalog';

export function groupFor(doc:Pick<AssemblyDocument,'groups'>,id:string){return doc.groups?.find(g=>g.memberIds.includes(id))}
export function groupMembers(doc:Pick<AssemblyDocument,'groups'>,id:string,editingId?:string|null){const g=groupFor(doc,id);return g&&g.id!==editingId?[...g.memberIds]:[id]}
export function createFixedGroup(doc:AssemblyDocument,ids:string[],name:string){
 const members=new Set(ids);for(const id of ids)for(const member of groupMembers(doc,id))members.add(member);
 if(members.size<2||[...members].some(id=>!doc.instances.some(i=>i.id===id)))throw Error('请至少选择两个场景零件');
 const group:FixedGroup={id:crypto.randomUUID(),name:name.trim().slice(0,60)||'固定组合',memberIds:[...members]};
 return{document:{...doc,groups:[...(doc.groups??[]).filter(g=>!g.memberIds.some(id=>members.has(id))),group]},group};
}
export function removeGroupMembers(doc:AssemblyDocument,removedIds:string[]){const removed=new Set(removedIds);return{...doc,instances:doc.instances.filter(i=>!removed.has(i.id)),connections:doc.connections.filter(m=>!removed.has(m.a.instanceId)&&!removed.has(m.b.instanceId)),groups:(doc.groups??[]).map(g=>({...g,memberIds:g.memberIds.filter(id=>!removed.has(id)),pivot:g.pivot&&removed.has(g.pivot.instanceId)?undefined:g.pivot})).filter(g=>g.memberIds.length>=2)}}
export function rigidInstances(instances:PartInstance[],anchor:PartInstance,target:PartInstance){
 const delta=quaternion(target.rotation).multiply(quaternion(anchor.rotation).invert()),origin=new Vector3(...anchor.position),position=new Vector3(...target.position);
 return instances.map(i=>{if(i.id===anchor.id)return{...target};const euler=new Euler().setFromQuaternion(delta.clone().multiply(quaternion(i.rotation)),'XYZ');return{...i,position:new Vector3(...i.position).sub(origin).applyQuaternion(delta).add(position).toArray() as Vec3,rotation:[euler.x,euler.y,euler.z].map(n=>n*180/Math.PI) as Vec3}});
}
/** Preserve all internal mates; detach only the moving/static boundary. */
export function relocateRigid(doc:AssemblyDocument,target:PartInstance,memberIds:string[],connection?:Mate){
 const anchor=doc.instances.find(i=>i.id===target.id);if(!anchor)throw Error('选中零件不存在');const members=new Set(memberIds);if(!members.has(anchor.id))throw Error('移动组不包含选中零件');
 const changed=rigidInstances(doc.instances.filter(i=>members.has(i.id)),anchor,target),map=new Map(changed.map(i=>[i.id,i]));
 return{...doc,instances:doc.instances.map(i=>map.get(i.id)??i),connections:[...doc.connections.filter(m=>members.has(m.a.instanceId)===members.has(m.b.instanceId)),...(connection?[connection]:[])]};
}
export function rotateRigid(doc:AssemblyDocument,id:string,memberIds:string[],axis:number,value:number,pivot:Vec3){
 const anchor=doc.instances.find(i=>i.id===id);if(!anchor||![0,1,2].includes(axis)||!Number.isFinite(value))throw Error('旋转参数无效');const rotation=anchor.rotation.map((n,i)=>i===axis?value:n) as Vec3,delta=new Quaternion().copy(quaternion(rotation)).multiply(quaternion(anchor.rotation).invert()),center=new Vector3(...pivot),position=new Vector3(...anchor.position).sub(center).applyQuaternion(delta).add(center).toArray() as Vec3;
 return relocateRigid(doc,{...anchor,position,rotation},memberIds);
}

/** A connected part pivots about its recorded joint, never its arbitrary asset origin. */
export function rotateConnectedPart(doc:AssemblyDocument,id:string,axis:number,value:number){
 const instance=doc.instances.find(i=>i.id===id);if(!instance)throw Error('选中零件不存在');
 const mates=doc.connections.filter(m=>m.a.instanceId===id||m.b.instanceId===id);
 if(!mates.length)return rotateRigid(doc,id,[id],axis,value,instance.position);
 const endpoint=mates[0].a.instanceId===id?mates[0].a:mates[0].b;
 const port=portsForPart(instance.partId).find(p=>p.id===endpoint.portId);if(!port)throw Error('连接接口不存在，请先修正连接');
 const candidate=rotateRigid(doc,id,[id],axis,value,matingWorld(port,instance).toArray() as Vec3);
 for(const mate of mates){const error=mateError(mate,candidate.instances);if(error.distance>.02||error.axisDot>-.999||error.phaseError>.001)throw Error('此方向旋转会破坏已有连接，请沿连接轴旋转，或先断开连接');}
 return{...candidate,connections:doc.connections};
}
