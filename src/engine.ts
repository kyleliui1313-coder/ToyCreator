import {assetKey} from './content-key';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { LDrawLoader } from 'three/addons/loaders/LDrawLoader.js';
import { LDrawConditionalLineMaterial } from 'three/addons/materials/LDrawConditionalLineMaterial.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { isLDrawPart, isMeshTintable, type Part, type TreeItem, type ViewName } from './types';

const cache=new Map<string,Promise<THREE.Group>>();
let materialPromise:Promise<string>|null=null;
async function makeLoader(){
  const loader=new LDrawLoader();
  loader.setConditionalLineMaterial(LDrawConditionalLineMaterial);
  loader.setPartsLibraryPath('/ldraw/');
  materialPromise??=fetch('/ldraw/LDConfig.ldr').then(r=>{if(!r.ok)throw Error('颜色库读取失败');return r.text()}).catch(e=>{materialPromise=null;throw e});
  const text=await materialPromise;
  await loader.preloadMaterials('data:text/plain;charset=utf-8,'+encodeURIComponent(text));
  return loader;
}
async function parseLDraw(text:string){
  const loader=await makeLoader();
  const fileMap:Record<string,string>={};
  for(const match of text.matchAll(/^0 FILE (.+)$/gmi)){
    const name=match[1].trim().replaceAll('\\','/');fileMap[name]=name;
  }
  // Packed MPD filenames already identify their embedded subfiles. Avoid the
  // loader's default s/ -> parts/s/ and 48/ -> p/48/ rewriting for these names.
  loader.setFileMap(fileMap);
  return await new Promise<THREE.Group>((resolve,reject)=>loader.parse(text,resolve,reject));
}
async function packCustomLDraw(text:string){
  text=text.replace(/^0 FILE (.+)$/gmi,(_,name:string)=>'0 FILE '+name.trim().replaceAll('\\','/'));
  const definitions=new Set([...text.matchAll(/^0 FILE (.+)$/gmi)].map(m=>m[1].trim().toLowerCase()));
  const known=await (await fetch('/ldraw/attribution.json')).json() as {file:string}[];
  const available=new Map(known.map(r=>[r.file.replace(/^ldraw\/(parts|p)\//,''),r.file]));
  const pending=[text];let packed=text;
  while(pending.length){
    const current=pending.pop()!;
    for(const match of current.matchAll(/^1\s+(?:\S+\s+){13}(.+)$/gm)){
      const name=match[1].trim().replaceAll('\\','/').toLowerCase();
      if(definitions.has(name))continue;
      const path=available.get(name);
      if(!path)throw Error('缺少依赖：'+name+'。请导入包含依赖的 MPD 文件。');
      definitions.add(name);const response=await fetch('/'+path);if(!response.ok)throw Error('依赖读取失败：'+name);
      const dependency=await response.text();packed+='\n0 FILE '+name+'\n'+dependency+'\n';pending.push(dependency);
    }
  }
  return packed;
}
export async function loadAsset(part:Part|null){
  const key=part?assetKey(part):'demo';
  if(!cache.has(key))cache.set(key,(async()=>{
    if(part?.format==='parametric'&&part.parametric){
      const {buildParametricPodGroup}=await import('./parametric-pods/geometry');
      return await buildParametricPodGroup(part.parametric,part.color);
    }
    const meshUrl=part?.data||part?.model;
    if(part&&!isLDrawPart(part)&&meshUrl){
      if(part.format==='glb'){
        const buffer=await (await fetch(meshUrl)).arrayBuffer();
        return (await new GLTFLoader().parseAsync(buffer,'')).scene;
      }
      if(part.format==='stl'){
        const buffer=await (await fetch(meshUrl)).arrayBuffer();
        const geometry=new STLLoader().parse(buffer);geometry.computeVertexNormals();
        const group=new THREE.Group();group.add(new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({color:part.color,roughness:.42})));return group;
      }
    }
    if(part?.sourceType==='custom'&&part.data){
      const text=await (await fetch(part.data)).text();
      return await parseLDraw(await packCustomLDraw(text));
    }
    const response=await fetch(part?.model??'/models/parts/32523.mpd');
    if(!response.ok)throw Error('几何资源读取失败');
    return await parseLDraw(await response.text());
  })().catch(e=>{cache.delete(key);throw e}));
  const pending=cache.get(key)!;
  if(cache.size>128)cache.delete(cache.keys().next().value!);
  const cloned=cloneObject(await pending);
  if(countMeshes(cloned)===0)throw Error('文件中没有可显示的三维几何');
  const box=new THREE.Box3().setFromObject(cloned);
  if(!Number.isFinite(box.min.x)||!Number.isFinite(box.max.x))throw Error('文件包含无效的几何坐标');
  if(part?.mirrorX){const wrapper=new THREE.Group();cloned.scale.x*=-1;wrapper.add(cloned);return wrapper}
  return cloned;
}
function cloneObject(source:THREE.Group){
  const group=source.clone(true);
  group.traverse(obj=>{if(obj instanceof THREE.Mesh||obj instanceof THREE.LineSegments){obj.material=Array.isArray(obj.material)?obj.material.map(m=>m.clone()):obj.material.clone();if(obj instanceof THREE.LineSegments){for(const m of (Array.isArray(obj.material)?obj.material:[obj.material])){m.transparent=true;m.opacity=.18}}}});
  return group;
}
function prepare(object:THREE.Group,part:Part|null){
  const container=new THREE.Group();
  if(isLDrawPart(part)){
    object.rotation.x=Math.PI;object.scale.setScalar(.4);
    if(!part)object.rotation.y=Math.PI/2;
  }else if(part?.format==='glb')object.scale.multiplyScalar(1000);
  container.add(object);container.updateMatrixWorld(true);
  const box=new THREE.Box3().setFromObject(container);const center=box.getCenter(new THREE.Vector3());
  object.position.sub(new THREE.Vector3(center.x,box.min.y,center.z));
  container.updateMatrixWorld(true);
  return container;
}
export function tint(object:THREE.Object3D,color:string,custom=false){
  object.traverse(child=>{
    if(child instanceof THREE.Mesh){
      const mats=Array.isArray(child.material)?child.material:[child.material];
      for(const mat of mats)if(mat instanceof THREE.MeshStandardMaterial&&(custom||String(mat.userData.code)==='16'))mat.color.set(color);
    }
  });
}
export function isObjectVisible(object:THREE.Object3D){
  for(let o:THREE.Object3D|null=object;o;o=o.parent)if(!o.visible)return false;
  return true;
}
function lights(scene:THREE.Scene){
  scene.add(new THREE.HemisphereLight(0xffffff,0xb5bac4,2.5));
  const key=new THREE.DirectionalLight(0xffffff,3.4);key.position.set(-200,400,300);scene.add(key);
  const fill=new THREE.DirectionalLight(0xffffff,1.6);fill.position.set(300,150,-200);scene.add(fill);
}
export class WorkshopEngine{
  renderer:THREE.WebGLRenderer;scene=new THREE.Scene();camera=new THREE.PerspectiveCamera(36,1,.1,12000);controls:OrbitControls;
  content:THREE.Group|null=null;object:THREE.Group|null=null;part:Part|null=null;
  grid:THREE.GridHelper;ground:THREE.Mesh;selection:THREE.BoxHelper|null=null;
  private resize:ResizeObserver;private frame=0;private revision=0;private destroyed=false;
  private exploded=new Map<THREE.Object3D,THREE.Vector3>();private extent=200;
  private currentMode='build';
  private currentView:ViewName='perspective';
  onTree:(items:TreeItem[])=>void=()=>{};onSelect:(id:string)=>void=()=>{};
  constructor(private host:HTMLDivElement){
    this.renderer=new THREE.WebGLRenderer({antialias:true,alpha:true,preserveDrawingBuffer:true});
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio,2));
    this.renderer.outputColorSpace=THREE.SRGBColorSpace;this.renderer.toneMapping=THREE.ACESFilmicToneMapping;this.renderer.toneMappingExposure=1.15;
    this.renderer.domElement.setAttribute('aria-label','三维模型视口，拖动零件移动，空白处旋转，滚轮缩放，右键平移');
    this.host.appendChild(this.renderer.domElement);lights(this.scene);
    this.ground=new THREE.Mesh(new THREE.PlaneGeometry(8000,8000),new THREE.MeshStandardMaterial({color:0xe5e7eb,roughness:1,transparent:true,opacity:.42}));
    this.ground.rotation.x=-Math.PI/2;this.ground.position.y=-.3;this.scene.add(this.ground);
    this.grid=new THREE.GridHelper(3000,300,0xb7bdc9,0xcdd2db);this.grid.position.y=-.15;
    (this.grid.material as THREE.Material).transparent=true;(this.grid.material as THREE.Material).opacity=.42;this.scene.add(this.grid);
    this.controls=new OrbitControls(this.camera,this.renderer.domElement);this.controls.enableDamping=true;this.controls.dampingFactor=.085;this.controls.maxPolarAngle=Math.PI;this.controls.minDistance=3;this.controls.maxDistance=4000;
    this.camera.position.set(400,230,500);this.controls.target.set(0,70,0);
    this.resize=new ResizeObserver(()=>this.size());this.resize.observe(host);this.size();
    this.renderer.domElement.addEventListener('pointerdown',this.pointerDown,{signal:this.events.signal});
    this.renderer.domElement.addEventListener('pointerup',this.pointerUp,{signal:this.events.signal});
    this.controls.addEventListener('change',this.invalidate);
    for(const event of ['pointerdown','pointermove','pointerup','wheel','dragover'])
      this.renderer.domElement.addEventListener(event,this.wake,{capture:true,passive:true,signal:this.events.signal});
    for(const event of ['keydown','input','click'])
      window.addEventListener(event,this.wake,{capture:true,passive:true,signal:this.events.signal});
    this.invalidate();
  }
  private pointerStart=[0,0];
  private pointerDown=(e:PointerEvent)=>{this.pointerStart=[e.clientX,e.clientY]};
  selectionEnabled=true;
  private pointerUp=(e:PointerEvent)=>{
    if(!this.selectionEnabled)return;
    if(e.button!==0||Math.hypot(e.clientX-this.pointerStart[0],e.clientY-this.pointerStart[1])>4||!this.object)return;
    const rect=this.renderer.domElement.getBoundingClientRect();const ray=new THREE.Raycaster();
    ray.layers.enable(1);
    ray.setFromCamera(new THREE.Vector2((e.clientX-rect.left)/rect.width*2-1,-(e.clientY-rect.top)/rect.height*2+1),this.camera);
    const hit=ray.intersectObject(this.object,true).find(h=>h.object instanceof THREE.Mesh&&isObjectVisible(h.object));
    if(hit){let obj=hit.object;while(obj.parent&&obj.parent!==this.object)obj=obj.parent;this.select(obj.uuid);this.onSelect(obj.uuid)}
  };
  private size(){this.invalidate();const w=this.host.clientWidth,h=this.host.clientHeight;if(!w||!h)return;this.renderer.setSize(w,h);this.camera.aspect=w/h;this.camera.updateProjectionMatrix();if(this.content)this.fit(this.currentView)}
  protected beforeFrame(_time:number){}
  private events=new AbortController();
  private tail=0;
  private wake=()=>{this.tail=2;this.invalidate()};
  invalidate=()=>{
    if(!this.destroyed&&!this.frame)this.frame=requestAnimationFrame(this.animate);
  };
  private animate=(time:number)=>{
    this.frame=0;
    if(this.destroyed)return;
    this.beforeFrame(time);
    this.controls.update();
    this.selection?.update();
    this.renderFrame();
    if(this.controls.autoRotate||this.tail>0){this.tail=Math.max(0,this.tail-1);this.invalidate()}
  };
  async load(part:Part|null){
    const rev=++this.revision;const raw=await loadAsset(part);
    if(rev!==this.revision||this.destroyed){raw.traverse(o=>{if(o instanceof THREE.Mesh||o instanceof THREE.LineSegments)for(const m of (Array.isArray(o.material)?o.material:[o.material]))m.dispose()});return null}
    this.clear();this.part=part;this.object=raw;this.content=prepare(raw,part);this.scene.add(this.content);
    if(part)tint(this.content,part.color,isMeshTintable(part));
    const box=new THREE.Box3().setFromObject(this.content),dimensions=box.getSize(new THREE.Vector3());this.extent=Math.max(dimensions.x,dimensions.y,dimensions.z);
    this.fit();this.tree();return {dimensions:dimensions.toArray(),meshes:countMeshes(raw)};
  }
  protected viewDirection(view:ViewName){
    return view==='front'?new THREE.Vector3(0,.03,1):view==='right'?new THREE.Vector3(1,.03,0):view==='top'?new THREE.Vector3(0,1,.001):view==='bottom'?new THREE.Vector3(0,-1,.001):new THREE.Vector3(-1,.65,1.5);
  }
  fit(view:ViewName='perspective'){this.invalidate();
    if(!this.content)return;
    this.currentView=view;
    const box=new THREE.Box3().setFromObject(this.content),center=box.getCenter(new THREE.Vector3()),size=box.getSize(new THREE.Vector3());
    const verticalFov=THREE.MathUtils.degToRad(this.camera.fov),tanV=Math.tan(verticalFov/2),tanH=tanV*this.camera.aspect;
    const direction=this.viewDirection(view).normalize();
    const right=new THREE.Vector3().crossVectors(this.camera.up,direction).normalize(),up=new THREE.Vector3().crossVectors(direction,right).normalize();
    let requiredDistance=0;
    for(const x of [-.5,.5])for(const y of [-.5,.5])for(const z of [-.5,.5]){
      const corner=new THREE.Vector3(size.x*x,size.y*y,size.z*z),depth=corner.dot(direction);
      requiredDistance=Math.max(requiredDistance,Math.abs(corner.dot(right))/tanH+depth,Math.abs(corner.dot(up))/tanV+depth);
    }
    const distance=Math.max(requiredDistance*1.18,8);
    this.controls.target.copy(center);this.camera.position.copy(center).addScaledVector(direction,distance);this.camera.near=Math.max(.01,distance/5000);this.camera.far=Math.max(10000,distance*20);this.camera.updateProjectionMatrix();this.controls.update();
  }
  setTool(tool:string){this.controls.mouseButtons.LEFT=tool==='move'?THREE.MOUSE.PAN:THREE.MOUSE.ROTATE;this.renderer.domElement.style.cursor=tool==='move'?'grab':'default'}
  setGrid(show:boolean,size:number){this.invalidate();this.grid.visible=show;this.grid.scale.setScalar(size/10)}
  setMode(mode:string){this.invalidate();const changed=this.currentMode!==mode;this.explode(mode==='explode');this.controls.autoRotate=mode==='preview';this.controls.autoRotateSpeed=.35;this.ground.visible=false;if(changed&&(mode==='explode'||this.currentMode==='explode'))this.fit();this.currentMode=mode}
  setColor(color:string){this.invalidate();if(this.content&&this.part)tint(this.content,color,isMeshTintable(this.part))}
  transform(axis:number,value:number,type:'position'|'rotation'){this.invalidate();
    if(!this.content||!this.part)return;
    if(type==='position')this.content.position.setComponent(axis,value);
    else this.content.rotation.setFromVector3(new THREE.Vector3(...this.content.rotation.toArray().slice(0,3) as [number,number,number]).setComponent(axis,THREE.MathUtils.degToRad(value)));
  }
  private explode(enabled:boolean){
    if(!this.object)return;
    if(!enabled){for(const [obj,pos]of this.exploded)obj.position.copy(pos);this.exploded.clear();return}
    if(this.exploded.size)return;
    const center=new THREE.Box3().setFromObject(this.object).getCenter(new THREE.Vector3());
    for(const child of this.object.children){
      this.exploded.set(child,child.position.clone());const c=new THREE.Box3().setFromObject(child).getCenter(new THREE.Vector3());
      const delta=c.sub(center);if(delta.length()<1)delta.set(0,1,0);
      // Convert world-space displacement into the parent local coordinate system.
      const local=delta.normalize().multiplyScalar(this.extent*.3);const inv=new THREE.Matrix4().copy(this.object.matrixWorld).invert();
      const origin=new THREE.Vector3().applyMatrix4(inv);local.applyMatrix4(inv).sub(origin);child.position.add(local);
    }
  }
  tree(){
    const items=(this.object?.children??[]).filter(c=>c.type==='Group').sort((a,b)=>Number(b.name.endsWith('.ldr'))-Number(a.name.endsWith('.ldr'))).map(c=>({id:c.uuid,name:treeName(c.name),visible:c.visible,count:countMeshes(c)}));
    this.onTree(items);return items;
  }
  select(id:string){this.invalidate();
    if(this.selection){this.scene.remove(this.selection);this.selection.dispose();this.selection=null}
    const obj=this.object?.getObjectByProperty('uuid',id);if(obj){this.selection=new THREE.BoxHelper(obj,0xff7b16);this.scene.add(this.selection)}
  }
  toggle(id:string){this.invalidate();const obj=this.object?.getObjectByProperty('uuid',id);if(obj)obj.visible=!obj.visible;this.tree()}
  async exportGLB(){
    if(!this.content)throw Error('没有可导出的模型');
    const root=new THREE.Group();root.name=this.part?.name??'Street Motorcycle';root.scale.setScalar(.001);
    root.userData={source:this.part?.source??'https://library.ldraw.org/omr/sets/47',author:this.part?.author??'Philippe Hurbain [Philo]',license:this.part?.license??'CC BY 2.0',attribution:'Original LDraw file headers and dependency attribution: /ldraw/attribution.json',units:'metres',changes:'LDraw geometry converted to GLB; current preview transforms and colors applied'};
    const content=this.content.clone(true);const lines:THREE.Object3D[]=[];content.traverse(o=>{if(o instanceof THREE.LineSegments)lines.push(o)});for(const line of lines)line.removeFromParent();root.add(content);
    return await new GLTFExporter().parseAsync(root,{binary:true,onlyVisible:true}) as ArrayBuffer;
  }
  protected renderFrame(){this.renderer.render(this.scene,this.camera)}
  screenshot(){this.renderFrame();return this.renderer.domElement.toDataURL('image/png')}
  async projectThumbnail(){
    if(this.destroyed)return;
    const source=this.renderer.domElement;
    if(!source.width||!source.height)return;
    const scale=Math.min(1,480/source.width,320/source.height);
    const preview=document.createElement('canvas');
    preview.width=Math.max(1,Math.round(source.width*scale));
    preview.height=Math.max(1,Math.round(source.height*scale));
    const context=preview.getContext('2d');
    if(!context)return;
    this.renderFrame();
    context.drawImage(source,0,0,preview.width,preview.height);
    const blob=await new Promise<Blob|null>(resolve=>preview.toBlob(resolve,'image/webp',.82));
    if(!blob)return;
    return new Promise<string>((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(String(reader.result));
      reader.onerror=()=>reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }
  private clear(){if(this.selection){this.scene.remove(this.selection);this.selection.dispose();this.selection=null}if(this.content){this.scene.remove(this.content);this.content.traverse(o=>{if(o instanceof THREE.Mesh||o instanceof THREE.LineSegments){for(const m of (Array.isArray(o.material)?o.material:[o.material]))m.dispose()}})}this.exploded.clear()}
  dispose(){this.events.abort();this.controls.removeEventListener('change',this.invalidate);this.destroyed=true;this.revision++;cancelAnimationFrame(this.frame);this.resize.disconnect();this.controls.dispose();this.clear();this.grid.dispose();this.ground.geometry.dispose();for(const m of Array.isArray(this.ground.material)?this.ground.material:[this.ground.material])m.dispose();this.renderer.dispose();this.renderer.domElement.remove()}
}
function countMeshes(object:THREE.Object3D){let count=0;object.traverse(o=>{if(o instanceof THREE.Mesh)count++});return count}
function treeName(name:string){const n=name.toLowerCase();if(n.includes('rearfork'))return'后摇臂';if(n.includes('frontfork'))return'前叉支撑';if(n.includes('fork2'))return'前叉组件';if(n.includes('seat'))return'坐垫组件';if(n.includes('transmission'))return'传动组件';if(n.includes('motorfix'))return'发动机支架';if(n.includes('motor'))return'发动机';if(n.includes('chain'))return'传动链条';if(n.includes('shock'))return'后减震器';return name.replace(/^42036\s*-\s*/,'').replace(/\.(ldr|dat)$/i,'')||'模型组件'}

let thumbRenderer:THREE.WebGLRenderer|undefined;
export async function thumbnail(part:Part){
  const raw=await loadAsset(part);const object=prepare(raw,part);tint(object,part.color,isMeshTintable(part));
  thumbRenderer??=new THREE.WebGLRenderer({antialias:true,alpha:true,preserveDrawingBuffer:true});
  thumbRenderer.setSize(280,190);thumbRenderer.setPixelRatio(1);thumbRenderer.setClearColor(0xffffff,0);thumbRenderer.toneMapping=THREE.ACESFilmicToneMapping;thumbRenderer.toneMappingExposure=1.25;
  const scene=new THREE.Scene();lights(scene);scene.add(object);
  const box=new THREE.Box3().setFromObject(object),size=box.getSize(new THREE.Vector3()),center=box.getCenter(new THREE.Vector3());
  const r=Math.max(size.length()*.53,1);const camera=new THREE.OrthographicCamera(-r*1.47,r*1.47,r,-r,.01,r*20);
  camera.position.copy(center).add(new THREE.Vector3(-r*2,r*2.7,r*2.6));camera.lookAt(center);camera.updateProjectionMatrix();thumbRenderer.render(scene,camera);
  const url=thumbRenderer.domElement.toDataURL('image/png');object.traverse(o=>{if(o instanceof THREE.Mesh||o instanceof THREE.LineSegments)for(const m of (Array.isArray(o.material)?o.material:[o.material]))m.dispose()});
  return url;
}
