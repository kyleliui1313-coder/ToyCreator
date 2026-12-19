import type {Part} from './types';
import type {AssemblyDocument} from './assembly';

// Intern by exact payload. Large data URLs never enter a JSON cache key.
const sources=new Map<string,number>();
let serial=0, retained=0;
function sourceId(data:string){
  let id=sources.get(data);
  if(id!==undefined)return id;
  id=++serial;
  sources.set(data,id);
  retained+=data.length;
  while(sources.size>1&&(sources.size>256||retained>128*1024*1024)){
    const first=sources.keys().next().value!;
    sources.delete(first);
    retained-=first.length;
  }
  return id;
}
export function assetKey(p:Part){
  return JSON.stringify([p.id,p.model,p.format,p.sourceType,p.mirrorX,p.color,p.parametric??null,p.data?sourceId(p.data):null]);
}
export function sameDocument(a:AssemblyDocument,b:AssemblyDocument){
  if(a===b)return true;
  const {customParts:left,...x}=a,{customParts:right,...y}=b;
  return left.length===right.length&&left.every((p,i)=>{
    if(p===right[i])return true;
    const {data,...meta}=p,{data:other,...rest}=right[i];
    return data===other&&JSON.stringify(meta)===JSON.stringify(rest);
  })&&JSON.stringify(x)===JSON.stringify(y);
}
