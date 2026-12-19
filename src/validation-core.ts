import {assetKey} from './content-key';
import {contactAllowance} from './contact-zones';
import {Matrix4,Mesh,Vector3} from 'three';
import {assemblyConnectivity,connectionCode,mateError,mateOccupancy,occupancyOverlaps,quaternion,validateAssembly,type AssemblyDocument,type Occupancy} from './assembly';
import {assemblyParts} from './mirror';
import {portsForPart} from './connection-catalog';

import {loadInstanceAsset,disposeInstanceAsset} from './instance-asset';
import type {Vec3} from './assembly';
import {bodyScaleKey} from './body-scale';
import {collisionShape,mergeCollisionGeometry,shapesPenetrate,type CollisionShape} from './collision';
import {loadPartCatalog} from './part-libraries';
import type {Part} from './types';
export type ValidationIssue={kind:'interface'|'disconnected'|'collision'|'geometry';message:string;instanceIds:string[];point?:number[]};
export class AssemblyValidationError extends Error{constructor(public issues:ValidationIssue[]){super('保存失败：'+issues[0]?.message);this.name='AssemblyValidationError'}}
export function inspectInterfaces(doc:AssemblyDocument):ValidationIssue[]{
 const issues:ValidationIssue[]=[];try{validateAssembly(doc)}catch(error){issues.push({kind:'interface',message:error instanceof Error?error.message:'装配数据无效',instanceIds:[]})}
 const occupied:Occupancy[]=[];for(const mate of doc.connections){try{const e=mateError(mate,doc.instances);if(e.distance>.02||e.axisDot>-.999||e.phaseError>.001)issues.push({kind:'interface',message:`${connectionCode(mate)} 接口未对齐：间隙 ${e.distance.toFixed(3)} mm，方向或轴截面相位需检查`,instanceIds:[mate.a.instanceId,mate.b.instanceId]});for(const ep of [mate.a,mate.b]){const i=doc.instances.find(i=>i.id===ep.instanceId),p=portsForPart(i?.partId??'').find(p=>p.id===ep.portId);if(!p)throw Error('接口不存在');const o=mateOccupancy(mate,doc.instances).find(o=>o.instanceId===ep.instanceId)!;if(occupied.some(u=>occupancyOverlaps(u,o)))issues.push({kind:'interface',message:`${connectionCode(mate)} 重复占用了接口 ${p.label}`,instanceIds:[ep.instanceId]});occupied.push(o)}}catch{issues.push({kind:'interface',message:`${connectionCode(mate)} 引用了不存在或不兼容的接口`,instanceIds:[mate.a?.instanceId,mate.b?.instanceId].filter(Boolean)})}}
 const graph=assemblyConnectivity(doc.instances,doc.connections);if(graph.groups.length>1)issues.push({kind:'disconnected',message:`装配分成 ${graph.groups.length} 个独立连接组，有 ${graph.isolated.length} 个孤立零件；请接入同一装配`,instanceIds:graph.groups.slice(1).flat()});return issues;
}
const shapes=new Map<string,Promise<CollisionShape>>();let catalogPromise:Promise<Part[]>|undefined;
async function shapeFor(part:Part,scale?:Vec3){const key=assetKey(part)+bodyScaleKey(scale);if(!shapes.has(key))shapes.set(key,(async()=>{const raw=await loadInstanceAsset(part,scale);raw.updateMatrixWorld(true);
 const meshes:{geometry:Mesh['geometry'];matrix:Matrix4}[]=[];raw.traverse(o=>{if(o instanceof Mesh)meshes.push({geometry:o.geometry,matrix:o.matrixWorld.clone()})});const geometry=mergeCollisionGeometry(meshes);if(!geometry.getAttribute('position').count)throw Error('零件无可校验网格');const shape=collisionShape(geometry);geometry.dispose();disposeInstanceAsset(raw);return shape})().catch(e=>{shapes.delete(key);throw e}));const result=shapes.get(key)!;if(shapes.size>64){const oldest=shapes.keys().next().value!;const evicted=shapes.get(oldest);shapes.delete(oldest);void evicted?.then(s=>s.geometry.dispose(),()=>{})}return result}
export async function collisionItems(doc:AssemblyDocument,providedCatalog?:Part[]){
 const issues:ValidationIssue[]=[];const catalog=providedCatalog??await(catalogPromise??=loadPartCatalog().catch(e=>{catalogPromise=undefined;throw e}));const parts=assemblyParts(catalog,doc);
 const byId=new Map(parts.map(p=>[p.id,p]));const items=[];for(const [index,instance] of doc.instances.entries()){const part=byId.get(instance.partId);try{if(!part)throw Error('零件库中不存在此型号');if(part.referenceModel)throw Error('整车参考是合并模型，无法逐零件验证内部穿插');const shape=await shapeFor(part,instance.bodyScale),matrix=new Matrix4().compose(new Vector3(...instance.position),quaternion(instance.rotation),new Vector3(1,1,1));items.push({instance,shape,matrix,bounds:shape.bounds.clone().applyMatrix4(matrix),name:`${part.name} #${index+1}`})}catch(e){issues.push({kind:'geometry',message:`零件 #${index+1} 校验失败：${e instanceof Error?e.message:'网格读取失败'}`,instanceIds:[instance.id]})}if(typeof window!=='undefined'&&index%16===15)await new Promise(r=>setTimeout(r,0))}
 return {items,issues};
}
// A change in either pose, geometry or joint invalidates the pair.
const checked=new Map<string,number[]|null>();
const identities=new WeakMap<CollisionShape,number>();
let shapeSerial=0;
function shapeId(shape:CollisionShape){
 if(!identities.has(shape))identities.set(shape,++shapeSerial);
 return identities.get(shape);
}
export async function inspectLocally(doc:AssemblyDocument,providedCatalog?:Part[],changed?:ReadonlySet<string>):Promise<ValidationIssue[]>{
 const issues=changed?[]:inspectInterfaces(doc);
 const {items,issues:geometryIssues}=await collisionItems(doc,providedCatalog);
 issues.push(...geometryIssues);
 const poses=items.map(({instance:i,shape})=>[shapeId(shape),i.id,i.partId,i.position,i.rotation]);
 const indices=items.map((_,i)=>i);
 const moving=changed?indices.filter(i=>changed.has(items[i].instance.id)):indices;
 let pairs=0;
 for(const i of moving)for(const j of indices){
    if(j===i||j<i&&(!changed||changed.has(items[j].instance.id)))continue;
    const lo=Math.min(i,j),hi=Math.max(i,j),a=items[lo],b=items[hi];
    if(!a.bounds.intersectsBox(b.bounds))continue;
    const mates=doc.connections.filter(m=>
       m.a.instanceId===a.instance.id&&m.b.instanceId===b.instance.id||
       m.b.instanceId===a.instance.id&&m.a.instanceId===b.instance.id);
    const key=JSON.stringify([poses[lo],poses[hi],mates]);
    let hit=checked.get(key);
    if(hit===undefined){
       const point=new Vector3();
       hit=shapesPenetrate(a.shape,a.matrix,b.shape,b.matrix,undefined,
           contactAllowance(a.instance,b.instance,mates,a.shape.bounds,b.shape.bounds),point)?point.toArray():null;
       checked.set(key,hit);
       if(checked.size>12000)checked.delete(checked.keys().next().value!);
       if(typeof window!=='undefined'&&++pairs%8===0)await new Promise(r=>setTimeout(r,0));
    }
    if(hit)issues.push({kind:'collision',point:[...hit],message:a.name+' 与 '+b.name+' 存在网格穿插（超过 0.05 mm 容差）',instanceIds:[a.instance.id,b.instance.id]});
 }
 return changed?issues.filter(issue=>issue.instanceIds.some(id=>changed.has(id))):issues;
}
