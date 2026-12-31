import {assetKey} from './content-key';
import {validateAssembly,type AssemblyDocument} from './assembly';
import type {Part} from './types';
import {inspectLocally,type ValidationIssue} from './validation-core';
export * from './validation-core';

let worker:Worker|undefined,serial=0,unavailable=false;
let sent=new Set<string>();
const requests=new Map<number,(issues?:ValidationIssue[])=>void>();
function stopWorker(){
  worker?.terminate();
  worker=undefined;
  unavailable=true;
  sent.clear();
  for(const resolve of requests.values())resolve();
  requests.clear();
}
export async function inspectAssembly(doc:AssemblyDocument,catalog?:Part[],changed?:ReadonlySet<string>):Promise<ValidationIssue[]>{
  if(typeof window!=='undefined'&&typeof Worker!=='undefined'&&!unavailable){
    try{
      if(!worker){
        worker=new Worker(new URL('./validation.worker.ts',import.meta.url),{type:'module'});
        worker.onerror=worker.onmessageerror=stopWorker;
        worker.onmessage=({data:{id,issues}})=>{requests.get(id)?.(issues);requests.delete(id)};
      }
      const id=++serial;
      const keys=doc.customParts.map(assetKey);
      const result=await new Promise<ValidationIssue[]|undefined>(resolve=>{
        // A worker receives messages in order. Reuse unchanged embedded
        // resources instead of cloning megabytes of base64 on every drag.
        const customParts=doc.customParts.map((p,i)=>p.format!=='parametric'&&sent.has(keys[i])?{...p,data:undefined}:p);
        const timeout=window.setTimeout(stopWorker,90000);
        requests.set(id,issues=>{window.clearTimeout(timeout);resolve(issues)});
        worker!.postMessage({doc:{...doc,customParts},keys,catalog,changed,id});
      });
      if(result)sent=new Set(keys.filter((_,i)=>doc.customParts[i]?.format!=='parametric'));
      else sent.clear();
      // Some loaders need DOM facilities on older WebViews.
      if(result&&!result.some(issue=>issue.kind==='geometry'))return result;
    }catch{stopWorker()}
  }
  return inspectLocally(doc,catalog,changed);
}
const reports=new Map<string,Promise<ValidationIssue[]>>();
export async function validateForSave(doc:AssemblyDocument){const document=validateAssembly(doc,{allowInvalidConnections:true});const key=JSON.stringify([doc.instances,doc.connections,doc.customParts.map(assetKey)]);let result=reports.get(key);if(!result){result=inspectAssembly(doc);reports.set(key,result);result.catch(()=>reports.delete(key));if(reports.size>3)reports.delete(reports.keys().next().value!)}let issues:ValidationIssue[];try{issues=await result}catch(error){issues=[{kind:'geometry',message:'未能完成校验：'+(error instanceof Error?error.message:'校验服务不可用'),instanceIds:[]}]}return{document,issues}}

export async function inspectPlacement(document:AssemblyDocument,catalog:Part[],changedIds:string[]){return inspectAssembly(document,catalog,new Set(changedIds))}
