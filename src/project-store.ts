export type VersionInfo={time:number;name:string;count:number;manual:boolean};
import {sameDocument} from './content-key';
import {validateForSave} from './save-validation';
import {createDocument,validateAssembly,type AssemblyDocument,type ProjectRecord} from './assembly';
import {validateProject} from './storage';

async function openDB():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{const r=indexedDB.open('toycreator-user-projects',2);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('projects'))r.result.createObjectStore('projects');if(!r.result.objectStoreNames.contains('meta'))r.result.createObjectStore('meta')};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}
async function get<T>(store:string,key:IDBValidKey):Promise<T|undefined>{const db=await openDB();try{return await new Promise((resolve,reject)=>{const r=db.transaction(store).objectStore(store).get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}finally{db.close()}}
async function put(store:string,key:string,value:unknown){const db=await openDB();try{await new Promise<void>((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).put(value,key);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??Error('保存中止'))})}finally{db.close()}}
async function changeProjectRecord<T>(id:string,change:(latest:ProjectRecord|undefined)=>{result:T;record?:ProjectRecord}){
  const db=await openDB();
  try{
    return await new Promise<T>((resolve,reject)=>{
      const tx=db.transaction(['projects','meta'],'readwrite'),store=tx.objectStore('projects'),request=store.get(id);
      let result:T, failure:unknown;
      request.onsuccess=()=>{
        try{
          const next=change(request.result);
          result=next.result;
          if(next.record){
            const previous=request.result as ProjectRecord|undefined;
            if(previous&&next.record.updatedAt!==previous.updatedAt){
              const manual=next.record.savedAt!==previous.savedAt;
              const doc=manual&&previous.saved?previous.saved:previous.draft;
              if(!sameDocument(doc,next.record.draft)){
                const meta=tx.objectStore('meta'),key=['history',id];
                const read=meta.get(key);
                read.onsuccess=()=>{
                  const list:VersionInfo[]=read.result??[];
                  if(!manual&&next.record!.updatedAt-(list[0]?.time??previous.createdAt)<300000)return;
                  const item={time:next.record!.updatedAt,name:doc.name,count:doc.instances.length,manual};
                  meta.put(doc,['history',id,item.time]);
                  list.unshift(item);
                  for(const old of list.splice(5))meta.delete(['history',id,old.time]);
                  meta.put(list,key);
                };
              }
            }
            store.put(next.record,id);
          }
        }catch(error){failure=error;tx.abort()}
      };
      tx.oncomplete=()=>resolve(result);
      tx.onerror=()=>reject(tx.error);
      tx.onabort=()=>reject(failure??tx.error??Error('保存中止'));
    });
  }finally{db.close()}
}

let writing:Promise<unknown>=Promise.resolve();
export function persistDraft(doc:AssemblyDocument){
  const draft=validateAssembly(doc,{allowInvalidConnections:true});
  const operation=writing.then(()=>changeProjectRecord<ProjectRecord>(draft.id,previous=>{
    if(previous?.deletedAt)throw Error('项目已删除，请先恢复');
    if(previous&&sameDocument(previous.draft,draft))return {result:previous};
    const now=Math.max(Date.now(),(previous?.updatedAt??0)+1);
    const record:ProjectRecord={
      ...previous,kind:'assembly-project',id:draft.id,createdAt:previous?.createdAt??now,
      updatedAt:now,draft,validation:undefined,
    };
    return {result:record,record};
  }));
  writing=operation.catch(()=>undefined);
  return operation;
}

export async function updateDraftDetails(record:ProjectRecord,thumbnail?:string){
  const validation=record.validation??{checkedAt:0,issues:(await validateForSave(record.draft)).issues};
  if(record.validation&&!thumbnail)return;
  const operation=writing.then(()=>changeProjectRecord<ProjectRecord|undefined>(record.id,latest=>{
    if(!latest||latest.deletedAt||latest.updatedAt!==record.updatedAt)return {result:undefined};
    const updated={
      ...latest,validation:latest.validation??{...validation,checkedAt:Date.now()},
      ...(thumbnail?{thumbnail}:{}),
    };
    return {result:updated,record:updated};
  }));
  writing=operation.catch(()=>undefined);
  return operation;
}

export async function persistProject(doc:AssemblyDocument,manual=false,thumbnail?:string|Promise<string|undefined>){
  const unvalidated=structuredClone(doc);
  const [{document:snapshot,issues},image]=await Promise.all([
    validateForSave(unvalidated),
    Promise.resolve(thumbnail).catch(()=>undefined),
  ]);
  const operation=writing.then(()=>changeProjectRecord<ProjectRecord>(snapshot.id,previous=>{
    if(previous?.deletedAt)throw Error('项目已删除，请先恢复');
    const now=Math.max(Date.now(),(previous?.updatedAt??0)+1),validation={checkedAt:now,issues};
    const record:ProjectRecord={
      ...previous,validation,kind:'assembly-project',id:snapshot.id,createdAt:previous?.createdAt??now,
      updatedAt:now,draft:snapshot,
      ...(manual?{saved:structuredClone(snapshot),savedAt:now,savedValidation:validation}:{}),
      ...(image?{thumbnail:image}:{}),
    };
    return {result:record,record};
  }));
  writing=operation.catch(()=>undefined);
  return operation;
}
// Normalize only the legacy built-in F1-R titles on read, leaving user names intact.
function displayProject(record:ProjectRecord){
  for(const doc of [record.draft,record.saved]){
    if(doc&&/^TCX F1-R · (?:100% 自研商用版(?:（180 件）)?|默认参考)$/.test(doc.name)
      &&doc.instances.some(i=>i.partId==='ap1-f1-front-wing'))doc.name='TCX F1-R'
  }
  return record
}
export async function listProjects(){await writing;const db=await openDB();try{return await new Promise<ProjectRecord[]>((resolve,reject)=>{const r=db.transaction('projects').objectStore('projects').getAll();r.onsuccess=()=>resolve(r.result.filter((p:ProjectRecord)=>p.kind==='assembly-project'&&!p.deletedAt).map(displayProject).sort((a:ProjectRecord,b:ProjectRecord)=>b.updatedAt-a.updatedAt));r.onerror=()=>reject(r.error)})}finally{db.close()}}
