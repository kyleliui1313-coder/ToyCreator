import {inspectLocally} from './validation-core';
import type {AssemblyDocument} from './assembly';
import type {Part} from './types';

type Request={doc:AssemblyDocument;keys:string[];id:number;catalog?:Part[];changed?:Set<string>};
let payloads=new Map<string,string>();
self.onmessage=async({data:{doc,keys,catalog,changed,id}}:MessageEvent<Request>)=>{
  try{
    const next=new Map<string,string>();
    doc.customParts.forEach((p,i)=>{
      if(p.format==='parametric')return;
      p.data??=payloads.get(keys[i]);
      if(!p.data)throw Error('缺少零件资源');
      next.set(keys[i],p.data);
    });
    payloads=next;
    self.postMessage({id,issues:await inspectLocally(doc,catalog,changed)});
  }catch{self.postMessage({id})}
};
