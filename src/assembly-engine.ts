import {measurePart} from './tutorial-video/guide'
import {batchCopies} from './scene-batches';
import {assetKey} from './content-key';
import * as THREE from 'three';
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {WorkshopEngine,isObjectVisible,tint} from './engine';
import {portsForPart} from './connection-catalog';
import {preferredSource,connectionCode,freePorts,matingWorld,portWorld,quaternion,solveSnap,blindSlide,type AssemblyDocument,type PartInstance,type Mate,type Vec3} from './assembly';
import {isMeshTintable,type Part} from './types';
import type {ValidationIssue} from './save-validation';
import {problemLocations} from './problem-markers';
import {loadInstanceAsset,disposeInstanceAsset} from './instance-asset';
import {bodyScaleKey} from './body-scale';
import {groupMembers,rigidInstances} from './fixed-groups';
import {prepareDragSnap,type SnapTarget} from './drag-snap';
import type {FixedGroup} from './assembly';
import type {ViewName} from './types';
import type {DriveRotor} from './drivetrain';
type Target=SnapTarget;
export class AssemblyEngine extends WorkshopEngine{
  instances:PartInstance[]=[];connections:Mate[]=[];catalog:Part[]=[];selectedId:string|null=null;activePortId:string|null=null;
  onSelection:(id:string|null,portId:string|null,ids?:string[])=>void=()=>{};
  groups:FixedGroup[]=[];selectedIds:string[]=[];private editingGroupId:string|null=null;private selectionClickPointer:number|null=null;private selectionOutlines=new THREE.Group();
  onEditGroup:(id:string)=>void=()=>{};
  onMove:(instance:PartInstance,connection?:Mate,memberIds?:string[])=>void=()=>{};
  onHoverTarget:(label:string|null)=>void=()=>{};
  private nodes=new Map<string,THREE.Group>();private markers=new THREE.Group();private pending=0;private presentation='build';private ghost:THREE.Group|null=null;private ghostPart:string|null=null;private ghostRevision=0;private root=new THREE.Group();
  private glowTexture:THREE.CanvasTexture;private dropTarget:Target|null=null;
  private editTool='select';private moveGrid=8;private moveSnap=true;private useGrid=true;
  private moving:{pointer:number;start:[number,number];instance:PartInstance;members:PartInstance[];plane:THREE.Plane;point:THREE.Vector3;position:Vec3;rotation:Vec3;target:Target|null;changed:boolean;snapAt?:ReturnType<typeof prepareDragSnap>}|null=null;
  private moveFrame=0;
  private pendingPointer:PointerEvent|null=null;
  private inspection=new THREE.Group();private inspectionId:string|null=null;private showAllConnections=false;private explodeDistance=40;
  private problemMarkers=new THREE.Group();private problemIssues:ValidationIssue[]=[];private problemTexture:THREE.CanvasTexture;
  private finishEnvironment:THREE.WebGLRenderTarget|null=null;
  private carbonVehicle=false;
  private drivePlayback?: {
    started: number;
    rotors: Array<{rotor: DriveRotor; members: Array<{node: THREE.Group; position: THREE.Vector3; rotation: THREE.Quaternion}>}>;
  };
  private driveRotation=new THREE.Quaternion();
  constructor(host:HTMLDivElement){
    super(host);this.root.name='ToyCreator Assembly';this.content=this.root;this.object=this.root;this.scene.add(this.root,this.markers,this.inspection,this.problemMarkers,this.selectionOutlines);this.ground.visible=false;
    const canvas=document.createElement('canvas');canvas.width=canvas.height=64;const ctx=canvas.getContext('2d')!;const gradient=ctx.createRadialGradient(32,32,2,32,32,32);gradient.addColorStop(0,'rgba(80,230,255,1)');gradient.addColorStop(.25,'rgba(30,211,245,.65)');gradient.addColorStop(1,'rgba(20,180,255,0)');ctx.fillStyle=gradient;ctx.fillRect(0,0,64,64);this.glowTexture=new THREE.CanvasTexture(canvas);
    const alertCanvas=document.createElement('canvas');alertCanvas.width=alertCanvas.height=64;const alertCtx=alertCanvas.getContext('2d')!,alertGradient=alertCtx.createRadialGradient(32,32,1,32,32,32);alertGradient.addColorStop(0,'rgba(255,255,255,1)');alertGradient.addColorStop(.3,'rgba(255,255,255,.8)');alertGradient.addColorStop(1,'rgba(255,255,255,0)');alertCtx.fillStyle=alertGradient;alertCtx.fillRect(0,0,64,64);this.problemTexture=new THREE.CanvasTexture(alertCanvas);
    for(const mesh of [this.arrow.line,this.arrow.cone]){
      mesh.renderOrder=1100;
      for(const mat of Array.isArray(mesh.material)?mesh.material:[mesh.material]){
        mat.depthTest=false;mat.depthWrite=false;mat.transparent=true;
      }
    }
    this.camera.position.set(-150,150,210);this.controls.target.set(0,0,0);this.controls.update();
    this.onSelect=uuid=>{const node=[...this.nodes.values()].find(n=>n.uuid===uuid);if(node)this.selectInstance(node.userData.instanceId)};
    this.renderer.domElement.addEventListener('pointerup',this.markerClick);
    this.renderer.domElement.addEventListener('dblclick',this.editGroupDoubleClick);
    this.renderer.domElement.addEventListener('pointerdown',this.moveStart,true);this.renderer.domElement.addEventListener('pointermove',this.movePointer,true);this.renderer.domElement.addEventListener('pointerup',this.moveEnd,true);this.renderer.domElement.addEventListener('pointercancel',this.moveCancel,true);this.renderer.domElement.addEventListener('lostpointercapture',this.moveCancel,true);window.addEventListener('keydown',this.cancelMoveKey);
    const scratchPos=new THREE.Vector3();
    this.scene.onBeforeRender=()=>{
      if(this.selectionOutlines.children.length)this.selectionOutlines.children.forEach(o=>{if(o instanceof THREE.BoxHelper)o.update()});
      const now=performance.now();
      if(this.problemMarkers.children.length){const alertPulse=.18+.82*(Math.sin(now/160)+1)/2;this.problemMarkers.traverse(o=>{if(o instanceof THREE.Sprite){o.material.opacity=alertPulse;o.scale.setScalar(12+alertPulse*9)}else if(o instanceof THREE.LineSegments)(o.material as THREE.LineBasicMaterial).opacity=.15+.7*alertPulse})}
      if(this.markers.children.length){const wave=.45+.2*Math.sin(now/300);this.markers.traverse(o=>{if(o instanceof THREE.Sprite)o.material.opacity=wave})}
      if(this.inspection.children.length){const scaleFactor=2*Math.tan(THREE.MathUtils.degToRad(this.camera.fov)/2)/Math.max(1,this.renderer.domElement.clientHeight);this.inspection.traverse(o=>{if(o instanceof THREE.Sprite){const depth=-scratchPos.copy(o.position).applyMatrix4(this.camera.matrixWorldInverse).z;o.visible=depth>0;const unit=Math.max(depth,.1)*scaleFactor;o.scale.set((o.userData.labelWidth??80)*unit,24*unit,1)}})}
    };
  }
  setMoveOptions(grid:boolean,size:number,snap:boolean){this.useGrid=grid;this.moveGrid=size;this.moveSnap=snap}
  startDrivetrain(rotors:DriveRotor[]){
    this.stopDrivetrain();
    if(this.presentation!=='drive')return false;
    const playback=rotors.map(rotor=>({
      rotor,
      members:rotor.members.flatMap(member=>{
        const node=this.nodes.get(member.id);
        return node?[{node,position:new THREE.Vector3(...member.position),rotation:quaternion(member.rotation)}]:[];
      }),
    }));
    if(playback.some(({rotor,members})=>rotor.members.length!==members.length))return false;
    this.invalidate();this.drivePlayback={started:performance.now(),rotors:playback};
    return true;
  }
  stopDrivetrain(){
    if(!this.drivePlayback)return;
    this.restoreDrivePose();
    this.invalidate();this.drivePlayback=undefined;
  }
  private restoreDrivePose(){
    if(!this.drivePlayback)return;
    for(const {members} of this.drivePlayback.rotors){
      for(const {node,position,rotation} of members){
        node.position.copy(position);
        node.quaternion.copy(rotation);
      }
    }
  }
  private applyDrivePose(seconds:number){
    if(!this.drivePlayback)return;
    for(const {rotor,members} of this.drivePlayback.rotors){
      this.driveRotation.setFromAxisAngle(rotor.axis,((seconds*rotor.rpm/60)%1)*Math.PI*2);
      for(const {node,position,rotation} of members){
        node.position.copy(position).sub(rotor.pivot).applyQuaternion(this.driveRotation).add(rotor.pivot);
        node.quaternion.copy(rotation).premultiply(this.driveRotation);
      }
    }
  }
  protected override beforeFrame(time:number){
    if(this.drivePlayback)this.invalidate();
    if(this.drivePlayback)this.applyDrivePose(Math.max(0,time-this.drivePlayback.started)/1000);
  }
  override async projectThumbnail(){
    if(!this.drivePlayback)return super.projectThumbnail();
    this.restoreDrivePose();
    const thumbnail=super.projectThumbnail();
    this.beforeFrame(performance.now());
    return thumbnail;
  }
  protected isDriving(){return !!this.drivePlayback}
  protected allowBatching(){return true}
  protected refreshBatches(){
    this.clearBatches?.();this.clearBatches=undefined;
    if(this.allowBatching()&&(this.presentation==='view'||this.presentation==='preview'||this.presentation==='explode'))this.clearBatches=batchCopies(this.scene,this.nodes);
  }
  private clearBatches?:()=>void;
  regionPicking=false;
  selectRegion(ids:string[]){
    this.selectedIds=[...new Set(ids)];
    this.selectInstance(this.selectedIds[0]??null,null,false,true);
  }
  private marquee?:{id:number;x:number;y:number;rect:HTMLDivElement};
  private finishBox(e?:PointerEvent){
    const box=this.marquee;
    if(!box)return;
    this.marquee=undefined;
    box.rect.remove();
    this.controls.enabled=true;
    const canvas=this.renderer.domElement;
    if(canvas.hasPointerCapture(box.id))canvas.releasePointerCapture(box.id);
    if(!e)return;
    if(this.presentation==='view'&&Math.hypot(box.x-e.clientX,box.y-e.clientY)<=4){
      const hit=this.pointerRay(e).intersectObject(this.root,true).find(h=>h.object instanceof THREE.Mesh&&isObjectVisible(h.object));
      let node=hit?.object;
      while(node?.parent&&node.parent!==this.root)node=node.parent;
      if(node?.visible&&node.userData.instanceId)this.selectInstance(node.userData.instanceId,null,true);
      return;
    }
    const bounds=canvas.getBoundingClientRect(),ids=new Set<string>();
    for(const [id,node] of this.nodes){
      if(!node.visible)continue;
      const center=new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3()).project(this.camera);
      const x=bounds.left+(1+center.x)*bounds.width/2,y=bounds.top+(1-center.y)*bounds.height/2;
      if(Math.abs(center.z)<=1&&(x-box.x)*(x-e.clientX)<=0&&(y-box.y)*(y-e.clientY)<=0)
        for(const member of groupMembers({groups:this.groups},id,this.editingGroupId))ids.add(member);
    }
    this.selectRegion([...ids]);
  }
  private arrow=new THREE.ArrowHelper(new THREE.Vector3(0,1,0),new THREE.Vector3(),16,0xff7919,4,2);
  private choice=0;
  private lastPointer?:PointerEvent;
  private previewDirection(target:Target|null){
    this.invalidate();
    if(!target){this.arrow.removeFromParent();return}
    const {normal,position}=portWorld(target.port,target.instance);
    this.arrow.position.copy(position).addScaledVector(normal,16);
    this.arrow.setDirection(normal.clone().negate());
    if(!this.arrow.parent)this.scene.add(this.arrow);
  }
  setSection(axis:number,percent:number){
    this.renderer.clippingPlanes=[];
    if(axis>=0){
      const box=new THREE.Box3().setFromObject(this.root);
      if(!box.isEmpty()){
        const p=THREE.MathUtils.lerp(box.min.getComponent(axis),box.max.getComponent(axis),percent/100);
        this.renderer.clippingPlanes=[new THREE.Plane(new THREE.Vector3().setComponent(axis,-1),p)];
      }
    }
    this.invalidate();
  }
  private placementBusy=false;
  setPlacementBusy(busy:boolean){this.placementBusy=busy}
  override setTool(tool:string){this.editTool=tool;super.setTool(tool)}
  private pointerRay(e:PointerEvent){const r=this.renderer.domElement.getBoundingClientRect(),ray=new THREE.Raycaster();ray.layers.enable(1);ray.setFromCamera(new THREE.Vector2((e.clientX-r.left)/r.width*2-1,-(e.clientY-r.top)/r.height*2+1),this.camera);return ray}
  private moveStart=(e:PointerEvent)=>{
    const region=this.selectionEnabled&&this.presentation==='view'&&(this.regionPicking||e.shiftKey);
    if(this.placementBusy||e.button!==0||this.marquee||this.moving||(!region&&(this.presentation!=='build'||this.editTool==='rotate')))return;
    if(region||e.shiftKey){
      e.preventDefault();e.stopImmediatePropagation();
      const rect=document.createElement('div');rect.className='select-rect';document.body.append(rect);
      this.marquee={id:e.pointerId,x:e.clientX,y:e.clientY,rect};
      this.controls.enabled=false;this.renderer.domElement.setPointerCapture(e.pointerId);return;
    }
    this.choice=0;
    const ray=this.pointerRay(e);if(ray.intersectObject(this.markers,true).some(h=>h.object.userData.portId))return;
    const hit=ray.intersectObject(this.root,true).find(h=>{if(!(h.object instanceof THREE.Mesh))return false;let o:THREE.Object3D=h.object;while(o.parent&&o.parent!==this.root)o=o.parent;return this.instances.some(i=>i.id===o.userData.instanceId&&i.visible)});if(!hit)return;
    let node:THREE.Object3D=hit.object;while(node.parent&&node.parent!==this.root)node=node.parent;
    const instance=this.instances.find(i=>i.id===node.userData.instanceId);if(!instance?.visible)return;
    e.preventDefault();e.stopImmediatePropagation();if(e.ctrlKey||e.metaKey){this.selectionClickPointer=e.pointerId;this.selectInstance(instance.id,null,true);return}this.controls.enabled=false;this.selectInstance(instance.id,null,false,true);
    const memberIds=new Set(groupMembers({groups:this.groups},instance.id,this.editingGroupId));
    this.moving={pointer:e.pointerId,start:[e.clientX,e.clientY],instance:structuredClone(instance),members:structuredClone(this.instances.filter(i=>memberIds.has(i.id))),plane:new THREE.Plane().setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new THREE.Vector3()),hit.point),point:hit.point.clone(),position:[...instance.position],rotation:[...instance.rotation],target:null,changed:false};this.renderer.domElement.setPointerCapture(e.pointerId);this.renderer.domElement.style.cursor='grabbing';
  };
  private movePointer=(e:PointerEvent)=>{
    const box=this.marquee;
    if(box?.id===e.pointerId){
      e.stopImmediatePropagation();
      Object.assign(box.rect.style,{left:Math.min(box.x,e.clientX)+'px',top:Math.min(box.y,e.clientY)+'px',
        width:Math.abs(e.clientX-box.x)+'px',height:Math.abs(e.clientY-box.y)+'px'});return;
    }
    if(this.moving?.pointer!==e.pointerId)return;
    e.preventDefault();e.stopImmediatePropagation();
    this.pendingPointer=e;
    if(!this.moveFrame)this.moveFrame=requestAnimationFrame(()=>{
      const pointer=this.pendingPointer;
      this.moveFrame=0;
      this.pendingPointer=null;
      if(pointer)this.updateMove(pointer);
    });
  };
  private clearPendingMove(){
    if(this.moveFrame)cancelAnimationFrame(this.moveFrame);
    this.moveFrame=0;
    this.pendingPointer=null;
  }
  private updateMove(e:PointerEvent){
    const state=this.moving;if(!state)return;
    if(!state.changed&&Math.hypot(e.clientX-state.start[0],e.clientY-state.start[1])<4)return;
    const hit=this.pointerRay(e).ray.intersectPlane(state.plane,new THREE.Vector3());if(!hit)return;
    if(!state.changed)this.clearMarkers();
    state.changed=true;
    const delta=hit.sub(state.point);if(this.useGrid)delta.toArray().forEach((v,i)=>delta.setComponent(i,Math.round(v/this.moveGrid)*this.moveGrid));
    const proposed:PartInstance={...state.instance,position:new THREE.Vector3(...state.instance.position).add(delta).toArray() as Vec3};
    this.lastPointer=e;
    const candidates=this.moveSnap?(state.snapAt??=prepareDragSnap(
      state.instance,new Set(state.members.map(i=>i.id)),this.instances,this.connections
    )).candidates(proposed.position):[];
    const nearest=candidates[this.choice%candidates.length]??null;
    this.previewDirection(nearest);

    if(nearest){const solved=solveSnap(nearest.source,nearest.port,nearest.instance,state.instance.partId,state.instance.rotation);state.position=solved.position;state.rotation=solved.rotation;state.target=nearest }else{state.position=proposed.position;state.rotation=state.instance.rotation;state.target=null}
    const label=state.target?.port.label??null;
    this.onHoverTarget(nearest&&candidates.length>1?label+' · '+nearest.source.label+' · Tab 切换 '+(this.choice%candidates.length+1)+'/'+candidates.length:label);
    for(const pose of rigidInstances(state.members,state.instance,{...state.instance,position:state.position,rotation:state.rotation})){const node=this.nodes.get(pose.id);if(node){node.position.fromArray(pose.position);node.quaternion.copy(quaternion(pose.rotation));node.updateMatrixWorld(true)}}
  };
  private moveEnd=(e:PointerEvent)=>{if(this.marquee?.id===e.pointerId){e.stopImmediatePropagation();this.finishBox(e);return}if(this.selectionClickPointer===e.pointerId){this.selectionClickPointer=null;e.preventDefault();e.stopImmediatePropagation();return}const state=this.moving;if(!state||e.pointerId!==state.pointer)return;e.preventDefault();e.stopImmediatePropagation();const hadPendingMove=!!this.pendingPointer;this.clearPendingMove();if(state.changed||hadPendingMove)this.updateMove(e);this.moving=null;this.lastPointer=undefined;this.previewDirection(null);this.controls.enabled=true;if(this.renderer.domElement.hasPointerCapture(e.pointerId))this.renderer.domElement.releasePointerCapture(e.pointerId);this.renderer.domElement.style.cursor='default';this.onHoverTarget(null);
    if(state.changed){const connection:Mate|undefined=state.target?{id:crypto.randomUUID(),slide:blindSlide(state.target.source,state.target.port,state.instance.partId,state.target.instance.partId),a:{instanceId:state.target.instance.id,portId:state.target.port.id},b:{instanceId:state.instance.id,portId:state.target.source.id}}:undefined;this.onMove({...state.instance,position:state.position,rotation:state.rotation},connection,state.members.map(i=>i.id))}else this.updateMarkers();
  };
  private moveCancel=(e:PointerEvent)=>{if(this.marquee?.id===e.pointerId)this.finishBox();if(this.moving?.pointer===e.pointerId){e.stopImmediatePropagation();this.cancelMove()}};
  private cancelMoveKey=(e:KeyboardEvent)=>{if(e.key==='Tab'&&this.moving?.target&&this.lastPointer){e.preventDefault();this.choice++;this.updateMove(this.lastPointer)}
    if(e.key==='Escape')this.cancelMove()};
  private cancelMove(){this.finishBox();this.clearPendingMove();const state=this.moving;if(!state)return;this.moving=null;this.lastPointer=undefined;this.previewDirection(null);for(const pose of state.members){const node=this.nodes.get(pose.id);node?.position.fromArray(pose.position);node?.quaternion.copy(quaternion(pose.rotation))}this.controls.enabled=true;if(this.renderer.domElement.hasPointerCapture(state.pointer))this.renderer.domElement.releasePointerCapture(state.pointer);this.renderer.domElement.style.cursor='default';this.onHoverTarget(null);this.updateMarkers()}
  focusInstances(ids:string[]){const box=new THREE.Box3();for(const id of ids){const node=this.nodes.get(id);if(node)box.expandByObject(node)}if(box.isEmpty())return;this.selectInstance(ids[0]);const center=box.getCenter(new THREE.Vector3()),distance=Math.max(70,box.getSize(new THREE.Vector3()).length()*2),direction=this.camera.position.clone().sub(this.controls.target).normalize();this.controls.target.copy(center);this.camera.position.copy(center).addScaledVector(direction,distance);this.controls.update()}
  private markerClick=(e:PointerEvent)=>{
    if(this.presentation!=='build')return;
    const rect=this.renderer.domElement.getBoundingClientRect(),ray=new THREE.Raycaster();ray.setFromCamera(new THREE.Vector2((e.clientX-rect.left)/rect.width*2-1,-(e.clientY-rect.top)/rect.height*2+1),this.camera);
    const hit=ray.intersectObject(this.markers,true).find(h=>h.object.userData.portId);
    if(hit){this.activePortId=String(hit.object.userData.portId);this.updateMarkers();this.onSelection(this.selectedId,this.activePortId,this.selectedIds)}
  };
  private asset(part:Part,scale?:Vec3){return loadInstanceAsset(part,scale)}
  protected override viewDirection(view:ViewName){
    if(!this.carbonVehicle||view==='top')return super.viewDirection(view);
    if(view==='front')return new THREE.Vector3(1,.035,0);
    if(view==='right')return new THREE.Vector3(0,.035,1);
    return new THREE.Vector3(1.55,.61,1);
  }
  private updateFinishLighting(document:AssemblyDocument){
    this.carbonVehicle=document.instances.some(instance=>instance.partId.startsWith('r01c-'));
    if(this.carbonVehicle&&!this.finishEnvironment){
      const room=new RoomEnvironment();
      const generator=new THREE.PMREMGenerator(this.renderer);
      try{this.finishEnvironment=generator.fromScene(room,.05)}
      finally{generator.dispose();room.dispose()}
    }
    this.scene.environment=this.carbonVehicle?this.finishEnvironment?.texture??null:null;
    this.scene.environmentIntensity=this.carbonVehicle ? .46 : 1;
  }
  async sync(document:AssemblyDocument,catalog:Part[]){this.clearBatches?.();this.clearBatches=undefined;
    this.stopDrivetrain();this.cancelMove();const revision=++this.pending;this.catalog=catalog;this.connections=document.connections;this.instances=document.instances;this.groups=document.groups??[];this.selectedIds=this.selectedIds.filter(id=>this.instances.some(i=>i.id===id));
    for(const [id,node]of this.nodes)if(!document.instances.some(i=>i.id===id)){node.removeFromParent();this.disposeMaterials(node);this.nodes.delete(id)}
    const byId=new Map(catalog.map(p=>[p.id,p]));
    try{await Promise.all(document.instances.map(async instance=>{
      let node=this.nodes.get(instance.id);
      const source=byId.get(instance.partId);
      if(node&&(!source||node.userData.source!==assetKey(source)||node.userData.partId!==instance.partId||node.userData.bodyScaleKey!==bodyScaleKey(instance.bodyScale))){node.removeFromParent();this.disposeMaterials(node);this.nodes.delete(instance.id);node=undefined}
      if(!node){const part=source;if(!part)throw Error('找不到零件 '+instance.partId);node=await this.asset(part,instance.bodyScale);if(revision!==this.pending){this.disposeMaterials(node);return}node.name=part.name;node.userData={source:assetKey(part),instanceId:instance.id,partId:part.id,bodyScaleKey:bodyScaleKey(instance.bodyScale)};this.nodes.set(instance.id,node);this.root.add(node)}
      if(revision!==this.pending)return;
      node.position.fromArray(instance.position);node.quaternion.copy(quaternion(instance.rotation));node.visible=instance.visible;
      const part=source;
      if(!part?.referenceModel&&node.userData.appliedColor!==instance.color){
        tint(node,instance.color,isMeshTintable(part));node.userData.appliedColor=instance.color;
      }
    }))}catch(e){if(revision===this.pending)this.pending++;throw e}
    if(revision!==this.pending)return false;
    this.updateFinishLighting(document);
    this.root.updateMatrixWorld(true);
    if(this.selectedId&&!this.nodes.has(this.selectedId))this.selectInstance(null);
    this.applyPresentation();this.updateMarkers();this.updateSelectionOutlines();return true;
  }
  setProblemIssues(issues:ValidationIssue[]){this.invalidate();this.problemIssues=issues;this.updateProblemMarkers()}
  private clearProblemMarkers(){this.problemMarkers.traverse(o=>{if(o instanceof THREE.Sprite)o.material.dispose();else if(o instanceof THREE.LineSegments){o.geometry.dispose();for(const m of Array.isArray(o.material)?o.material:[o.material])m.dispose()}});this.problemMarkers.clear()}
  private updateProblemMarkers(){this.clearProblemMarkers();const outlined=new Set<string>();for(const issue of this.problemIssues){const points=problemLocations({instances:this.instances,connections:this.connections},issue,id=>this.instanceCenter(id)).map(p=>new THREE.Vector3(...p));for(const id of issue.instanceIds){const node=this.nodes.get(id);if(!node)continue;node.updateWorldMatrix(true,true);const box=new THREE.Box3().setFromObject(node);if(box.isEmpty())continue;if(!outlined.has(id)){outlined.add(id);const outline=new THREE.Box3Helper(box,0xff243e),material=outline.material as THREE.LineBasicMaterial;material.depthTest=false;material.transparent=true;outline.renderOrder=1200;this.problemMarkers.add(outline)}}for(const point of points){const glow=new THREE.Sprite(new THREE.SpriteMaterial({map:this.problemTexture,color:0xff102b,depthTest:false,depthWrite:false,transparent:true,opacity:.8,toneMapped:false}));glow.position.copy(point);glow.scale.setScalar(15);glow.renderOrder=1250;this.problemMarkers.add(glow)}}}
  setGroupEditing(id:string|null){this.editingGroupId=id;this.selectInstance(this.selectedId)}
  private editGroupDoubleClick=(e:MouseEvent)=>{if(this.presentation!=='build'||this.placementBusy)return;const r=this.renderer.domElement.getBoundingClientRect(),ray=new THREE.Raycaster();ray.layers.enable(1);ray.setFromCamera(new THREE.Vector2((e.clientX-r.left)/r.width*2-1,-(e.clientY-r.top)/r.height*2+1),this.camera);const hit=ray.intersectObject(this.root,true).find(h=>h.object instanceof THREE.Mesh&&isObjectVisible(h.object));if(!hit)return;let node:THREE.Object3D=hit.object;while(node.parent&&node.parent!==this.root)node=node.parent;const group=this.groups.find(g=>g.memberIds.includes(node.userData.instanceId));if(group)this.onEditGroup(group.id)};
  private updateSelectionOutlines(){this.selectionOutlines.children.forEach(o=>{if(o instanceof THREE.BoxHelper)o.dispose()});this.selectionOutlines.clear();if(this.presentation==='view')return;for(const id of this.selectedIds){if(id===this.selectedId)continue;const node=this.nodes.get(id);if(!node?.visible)continue;const helper=new THREE.BoxHelper(node,0xff7919);helper.material.depthTest=false;helper.renderOrder=1100;this.selectionOutlines.add(helper)}}
  selectInstance(id:string|null,portId:string|null=null,additive=false,preserve=false){
    const expanded=id?groupMembers({groups:this.groups},id,this.editingGroupId):[];
    if(additive){const selected=new Set(this.selectedIds),remove=expanded.every(i=>selected.has(i));for(const i of expanded)remove?selected.delete(i):selected.add(i);this.selectedIds=[...selected];id=id&&selected.has(id)?id:this.selectedIds.at(-1)??null}
    else if(!preserve||!id||!this.selectedIds.includes(id))this.selectedIds=expanded;
    this.selectedId=id;this.activePortId=portId;
    const node=id?this.nodes.get(id):undefined;
    super.select(this.presentation==='view'&&this.selectedIds.length>1?'':node?.uuid??'');this.updateSelectionOutlines();this.updateMarkers();this.onSelection(id,portId,[...this.selectedIds]);
  }
  membersCenter(ids:string[]):Vec3|undefined{const box=new THREE.Box3();for(const id of ids){const node=this.nodes.get(id);if(node){node.updateWorldMatrix(true,true);box.union(new THREE.Box3().setFromObject(node))}}return box.isEmpty()?undefined:box.getCenter(new THREE.Vector3()).toArray() as Vec3}
  private clearMarkers(){for(const child of [...this.markers.children]){child.traverse(o=>{if(o instanceof THREE.Mesh){o.geometry.dispose();(o.material as THREE.Material).dispose()}if(o instanceof THREE.Sprite)o.material.dispose()});child.removeFromParent()}}
  private updateMarkers(){
    this.clearMarkers();if(this.presentation!=='build')return;
    const instance=this.instances.find(i=>i.id===this.selectedId);if(!instance||!instance.visible)return;
    for(const port of freePorts(instance,this.instances,this.connections)){
      const world=portWorld(port,instance),position=world.position.clone().addScaledVector(world.normal,port.displayOffset??0);
      const group=new THREE.Group();group.position.copy(position);
      const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:this.glowTexture,color:this.activePortId===port.id?0xffa139:0x67e4ff,blending:THREE.AdditiveBlending,transparent:true,depthTest:false}));sprite.scale.setScalar(12);sprite.renderOrder=1000;
      const ring=new THREE.Mesh(new THREE.TorusGeometry(2.5,.2,6,32),new THREE.MeshBasicMaterial({color:this.activePortId===port.id?0xff891f:0x1caac4,depthTest:false,transparent:true,opacity:.9}));ring.quaternion.setFromUnitVectors(new THREE.Vector3(0,0,1),world.normal);ring.renderOrder=1001;ring.userData.portId=port.id;
      const hit=new THREE.Mesh(new THREE.SphereGeometry(2.7,8,6),new THREE.MeshBasicMaterial({transparent:true,opacity:0,depthWrite:false}));hit.userData.portId=port.id;
      group.add(sprite,ring,hit);this.markers.add(group);
    }
  }
  freeSelectedPorts(){const selected=this.instances.find(i=>i.id===this.selectedId);return selected?freePorts(selected,this.instances,this.connections):[]}
  private nearest(part:Part,x:number,y:number):Target|null{
    const selected=this.instances.find(i=>i.id===this.selectedId);if(!selected)return null;
    const rect=this.renderer.domElement.getBoundingClientRect(),sources=portsForPart(part.id),siblings=portsForPart(selected.partId);let best:Target|null=null,bestDistance=75;
    for(const port of freePorts(selected,this.instances,this.connections)){
      if(this.activePortId&&port.id!==this.activePortId)continue;
      const source=preferredSource(sources,port,siblings,part.id,selected.partId);if(!source)continue;
      const world=portWorld(port,selected),projected=world.position.clone().addScaledVector(world.normal,port.displayOffset??0).project(this.camera);
      if(projected.z<-1||projected.z>1)continue;
      const px=(projected.x+1)/2*rect.width+rect.left,py=(1-projected.y)/2*rect.height+rect.top,distance=Math.hypot(px-x,py-y);
      if(distance<bestDistance){bestDistance=distance;best={instance:selected,port,source}}
    }
    return best;
  }
  private groundPosition(x:number,y:number,size:number){const rect=this.renderer.domElement.getBoundingClientRect(),ray=new THREE.Raycaster();ray.setFromCamera(new THREE.Vector2((x-rect.left)/rect.width*2-1,-(y-rect.top)/rect.height*2+1),this.camera);const hit=ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0,1,0),0),new THREE.Vector3())??this.controls.target.clone();return new THREE.Vector3(Math.round(hit.x/size)*size,0,Math.round(hit.z/size)*size)}
  async beginDrag(part:Part){
    const revision=++this.ghostRevision;this.endGhost();this.ghostPart=part.id;const node=await this.asset(part);if(revision!==this.ghostRevision){this.disposeMaterials(node);return}
    tint(node,part.color,isMeshTintable(part));node.traverse(o=>{if(o instanceof THREE.Mesh){const mats=Array.isArray(o.material)?o.material:[o.material];for(const m of mats){m.transparent=true;m.opacity=.45;m.depthWrite=false}}});this.ghost=node;node.visible=false;this.scene.add(node);
  }
  previewDrop(part:Part,x:number,y:number,gridSize:number,snap:boolean){
    if(this.presentation!=='build'||!this.ghost||this.ghostPart!==part.id)return;
    const target=snap?this.nearest(part,x,y):null;this.dropTarget=target;this.previewDirection(target);
    if(target){const placement=solveSnap(target.source,target.port,target.instance,part.id);this.ghost.position.fromArray(placement.position);this.ghost.quaternion.copy(quaternion(placement.rotation));this.onHoverTarget(target.port.label)}
    else{this.ghost.quaternion.identity();this.ghost.position.set(0,0,0);this.ghost.updateMatrixWorld(true);const box=new THREE.Box3().setFromObject(this.ghost),position=this.groundPosition(x,y,gridSize);position.y=-box.min.y+.05;this.ghost.position.copy(position);this.onHoverTarget(null)}
    this.ghost.visible=true;
  }
  async place(part:Part,x:number,y:number,gridSize:number,snap:boolean,explicitPort?:string){
    if(this.presentation!=='build')throw Error('请先切回搭建模式');
    let target=snap?this.nearest(part,x,y):null;
    if(explicitPort){const instance=this.instances.find(i=>i.id===this.selectedId),port=instance?freePorts(instance,this.instances,this.connections).find(p=>p.id===explicitPort):undefined,source=port&&instance?preferredSource(portsForPart(part.id),port,portsForPart(instance.partId),part.id,instance.partId):undefined;if(!instance||!port||!source)throw Error('该连接点已占用或不兼容');target={instance,port,source}}
    const node=await this.asset(part);const id=crypto.randomUUID();let position:Vec3,rotation:Vec3=[0,0,0];
    try{
      if(target){const current=this.instances.find(i=>i.id===target!.instance.id);if(!current||!freePorts(current,this.instances,this.connections).some(p=>p.group===target!.port.group))throw Error('目标接口已被占用');const solved=solveSnap(target.source,target.port,current,part.id);position=solved.position;rotation=solved.rotation}
      else{node.updateMatrixWorld(true);const box=new THREE.Box3().setFromObject(node),point=this.groundPosition(x,y,gridSize);point.y=-box.min.y+.05;position=point.toArray() as Vec3}
    }finally{this.disposeMaterials(node);this.endDrag()}
    const instance:PartInstance={id,partId:part.id,position,rotation,color:part.color,visible:true};
    const connection:Mate|undefined=target?{id:crypto.randomUUID(),slide:blindSlide(target.source,target.port,part.id,target.instance.partId),a:{instanceId:target.instance.id,portId:target.port.id},b:{instanceId:id,portId:target.source.id}}:undefined;
    return{instance,connection};
  }
  endDrag(){this.previewDirection(null);++this.ghostRevision;this.endGhost();this.onHoverTarget(null)}
  private endGhost(){if(this.ghost){this.ghost.removeFromParent();this.disposeMaterials(this.ghost);this.ghost=null}this.ghostPart=null;this.dropTarget=null}
  override setMode(mode:string){if(mode!==this.presentation){this.stopDrivetrain();this.cancelMove()}const changed=this.presentation!==mode;this.presentation=mode;this.controls.autoRotate=mode==='preview';this.controls.autoRotateSpeed=.35;if(!this.drivePlayback)this.applyPresentation();this.updateMarkers();if(changed&&(mode==='explode'||mode==='build')&&this.instances.length)this.fit()}
  private applyPresentation(){this.clearBatches?.();this.clearBatches=undefined;
    this.invalidate();
    for(const instance of this.instances)this.nodes.get(instance.id)?.position.fromArray(instance.position);
    this.root.updateMatrixWorld(true);
    const box=new THREE.Box3().setFromObject(this.root),center=box.isEmpty()?new THREE.Vector3():box.getCenter(new THREE.Vector3());
    for(const [index,instance] of this.instances.entries()){const node=this.nodes.get(instance.id);if(!node)continue;if(this.presentation==='explode'){const direction=new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3()).sub(center);if(direction.length()<.1)direction.set(0,1,0);direction.normalize();direction.add(new THREE.Vector3(Math.sin(index*2.4),Math.cos(index*2.4),Math.sin(index*1.7)).multiplyScalar(.24)).normalize();node.position.addScaledVector(direction,this.explodeDistance)}}
    this.root.updateMatrixWorld(true);
    this.refreshBatches();
    this.updateInspection();this.updateProblemMarkers();
  }
  setInspection(id:string|null,showAll:boolean,distance:number){this.inspectionId=id;this.showAllConnections=showAll;this.explodeDistance=distance;this.applyPresentation()}
  private inspectionPoint(instanceId:string,portId:string,slide=0){const instance=this.instances.find(i=>i.id===instanceId),node=this.nodes.get(instanceId);if(!instance||!node?.visible)return null;const port=portsForPart(instance.partId).find(p=>p.id===portId);return port?matingWorld(port,instance).addScaledVector(portWorld(port,instance).normal,port.kind==='axle'?slide:0).add(node.position.clone().sub(new THREE.Vector3(...instance.position))):null}
  focusConnection(id:string){const mate=this.connections.find(m=>m.id===id);if(!mate)return;const a=this.inspectionPoint(mate.a.instanceId,mate.a.portId,mate.slide),b=this.inspectionPoint(mate.b.instanceId,mate.b.portId,mate.slide);if(!a||!b)return;const center=a.clone().add(b).multiplyScalar(.5),direction=this.camera.position.clone().sub(this.controls.target).normalize();this.controls.target.copy(center);this.camera.position.copy(center).addScaledVector(direction,Math.max(160,a.distanceTo(b)*3));this.controls.update()}
  private clearInspection(){this.inspection.traverse(o=>{if(o instanceof THREE.Mesh||o instanceof THREE.Line||o instanceof THREE.Sprite){if('geometry'in o)o.geometry.dispose();for(const m of(Array.isArray(o.material)?o.material:[o.material])){if(m instanceof THREE.SpriteMaterial)m.map?.dispose();m.dispose()}}});this.inspection.clear()}
  private inspectionLabel(text:string,position:THREE.Vector3,selected:boolean){const canvas=document.createElement('canvas');canvas.width=text.length===1?80:320;canvas.height=80;const ctx=canvas.getContext('2d')!;ctx.fillStyle=selected?'#b64b08':'#263747';ctx.beginPath();ctx.roundRect(0,0,canvas.width,80,16);ctx.fill();ctx.font='bold 36px sans-serif';ctx.fillStyle='#ffffff';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(text,canvas.width/2,42,canvas.width-16);const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:new THREE.CanvasTexture(canvas),depthTest:false,depthWrite:false,toneMapped:false}));sprite.position.copy(position);sprite.userData.labelWidth=text.length===1?24:90;sprite.scale.set(34,5.4,1);sprite.renderOrder=1100;this.inspection.add(sprite)}
  private updateInspection(){
    this.clearInspection();if(this.presentation!=='explode')return;
    for(const mate of this.connections){const selected=mate.id===this.inspectionId;if(!selected&&!this.showAllConnections)continue;const a=this.inspectionPoint(mate.a.instanceId,mate.a.portId,mate.slide),b=this.inspectionPoint(mate.b.instanceId,mate.b.portId,mate.slide);if(!a||!b)continue;
      const line=new THREE.Line(new THREE.BufferGeometry().setFromPoints([a,b]),new THREE.LineDashedMaterial({color:selected?0xff7919:0x417994,dashSize:2,gapSize:1,transparent:true,opacity:selected?1:.4,depthTest:false,depthWrite:false}));line.computeLineDistances();line.renderOrder=1050;this.inspection.add(line);
      this.inspectionLabel(connectionCode(mate),a.clone().add(b).multiplyScalar(.5).add(new THREE.Vector3(0,4,0)),selected);
      for(const [i,point]of [a,b].entries()){const ball=new THREE.Mesh(new THREE.SphereGeometry(selected?1.6:.8,10,8),new THREE.MeshBasicMaterial({color:i===0?0x009bb3:0xff7919,depthTest:false,depthWrite:false}));ball.position.copy(point);ball.renderOrder=1060;this.inspection.add(ball);if(selected)this.inspectionLabel(i===0?'A':'B',point.clone().add(new THREE.Vector3(0,7,0)),true)}
    }
  }
  partDimensions(id:string){
    const node=this.nodes.get(id)
    return node?measurePart(node):''
  }
  selectedDimensions(){const node=this.selectedId?this.nodes.get(this.selectedId):undefined;return node?new THREE.Box3().setFromObject(node).getSize(new THREE.Vector3()).toArray():[]}
  instanceCenter(id:string):Vec3|undefined{const node=this.nodes.get(id);if(!node)return;node.updateWorldMatrix(true,true);const box=new THREE.Box3().setFromObject(node);return box.isEmpty()?undefined:box.getCenter(new THREE.Vector3()).toArray() as Vec3}
  override async exportGLB(){
    if(!this.instances.length)throw Error('请先在场景中添加零件');
    const root=new THREE.Group();root.name='ToyCreator Assembly';root.scale.setScalar(.001);root.userData={author:'ToyCreator user assembly',units:'metres',connections:this.connections,resources:[...new Set(this.instances.map(i=>i.partId))].map(id=>{const p=this.catalog.find(p=>p.id===id);return{id,source:p?.source,author:p?.author,license:p?.license}})};
    const clone=this.root.clone(true),lines:THREE.Object3D[]=[];
    if(this.drivePlayback||this.presentation==='explode')for(const node of clone.children){
      const instance=this.instances.find(item=>item.id===node.userData.instanceId);
      if(instance){node.position.fromArray(instance.position);node.quaternion.copy(quaternion(instance.rotation))}
    }
    clone.traverse(o=>{if(o instanceof THREE.LineSegments)lines.push(o)});for(const line of lines)line.removeFromParent();root.add(clone);return await new GLTFExporter().parseAsync(root,{binary:true,onlyVisible:true}) as ArrayBuffer;
  }
  private disposeMaterials(root:THREE.Object3D){disposeInstanceAsset(root as THREE.Group)}
  override dispose(){this.clearBatches?.();this.cancelMove();this.arrow.dispose();this.renderer.domElement.removeEventListener('pointerdown',this.moveStart,true);this.renderer.domElement.removeEventListener('pointermove',this.movePointer,true);this.renderer.domElement.removeEventListener('pointerup',this.moveEnd,true);this.renderer.domElement.removeEventListener('pointercancel',this.moveCancel,true);this.renderer.domElement.removeEventListener('lostpointercapture',this.moveCancel,true);window.removeEventListener('keydown',this.cancelMoveKey);this.pending++;this.finishEnvironment?.dispose();this.endDrag();this.clearInspection();this.clearMarkers();this.glowTexture.dispose();this.clearProblemMarkers();this.problemTexture.dispose();this.problemMarkers.removeFromParent();this.renderer.domElement.removeEventListener('pointerup',this.markerClick);this.renderer.domElement.removeEventListener('dblclick',this.editGroupDoubleClick);this.selectionOutlines.children.forEach(o=>{if(o instanceof THREE.BoxHelper)o.dispose()});this.selectionOutlines.clear();this.selectionOutlines.removeFromParent();this.scene.onBeforeRender=()=>{};this.disposeMaterials(this.root);super.dispose()}
}

