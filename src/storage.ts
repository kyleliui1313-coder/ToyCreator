import type {SavedProject} from './types';
function openDB():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{const request=indexedDB.open('toycreator-workshop',1);request.onupgradeneeded=()=>request.result.createObjectStore('projects');request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)})}
export async function saveProject(project:SavedProject){const db=await openDB();try{await new Promise<void>((resolve,reject)=>{const tx=db.transaction('projects','readwrite');tx.objectStore('projects').put(project,'current');tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error)})}finally{db.close()}}
export async function readProject():Promise<SavedProject|undefined>{const db=await openDB();try{return await new Promise((resolve,reject)=>{const request=db.transaction('projects').objectStore('projects').get('current');request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)})}finally{db.close()}}
export function validateProject(value:unknown):SavedProject{
  if(!value||typeof value!=='object')throw Error('项目文件格式不正确');
  const p=value as SavedProject;
  if(p.format!=='toycreator-project'||p.version!==1||typeof p.name!=='string'||!Array.isArray(p.customParts)||p.customParts.length>30)throw Error('请选择 ToyCreator v1 项目文件');
  for(const part of p.customParts)if(part.sourceType!=='custom'||typeof part.id!=='string'||typeof part.name!=='string'||typeof part.data!=='string'||!/^data:/.test(part.data)||!['glb','stl','dat','ldr','mpd'].includes(part.format??''))throw Error('项目中的自定义零件数据无效');
  const vector=(v:unknown)=>Array.isArray(v)&&v.length===3&&v.every(n=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<=10000)?v:[0,0,0];
  return {...p,name:p.name.slice(0,60),mode:['build','preview','explode'].includes(p.mode)?p.mode:'build',grid:!!p.grid,gridSize:[5,10,20].includes(p.gridSize)?p.gridSize:10,color:/^#[\da-f]{6}$/i.test(p.color)?p.color:'#a7adb5',partId:typeof p.partId==='string'?p.partId:null,position:vector(p.position),rotation:vector(p.rotation)};
}
