import {shotSpan,guideRole,guideStyle,measurePart,blockedScore,stepAt,progressKey} from './guide'
import {flight,videoTiming,motions} from './motion'
import * as THREE from 'three';
import {portWorld,quaternion} from '../assembly';
import {portsForPart} from '../connection-catalog';
import {tint} from '../engine';
import {attachRoomEnvironment} from '../viewport-kit';
import {assemblyShots,shotCaption,type AssemblyShot} from './assembly-shots';
import {orderStepsByCollisionAsync} from '../hand-assembly/collision-plan';
import {planProjectAssembly,type ProjectAssemblyStep} from '../hand-assembly/project-plan';
import {disposeInstanceAsset,loadInstanceAsset} from '../instance-asset';
import type {AssemblyDocument} from '../assembly';
import {isMeshTintable,type Part} from '../types';
import {videoDimensions,videoPaces,videoThemes,type TutorialVideoSettings} from './config';

export type TutorialPlaybackState = {
  checking?:{done:number;total:number};
  phase:'loading'|'ready'|'error';
  playing:boolean;
  recording:boolean;
  recordProgress:number;
  currentTime:number;
  totalDuration:number;
  stepIndex:number;
  stepCount:number;
  verifiedCount:number;
  stepCollisionFree:boolean;
  labels?:string[];
  detail?:string;
  color?:string;
  partId?:string;
  partName:string;
  connector?:string;
  error?:string;
};

type LoadedStep = {
  step:ProjectAssemblyStep;
  partName:string;
  cacheKey:string;
  object:THREE.Group;
  finalPos:THREE.Vector3;
  finalQuat:THREE.Quaternion;
  center:THREE.Vector3;
  bounds:THREE.Box3;
  jointPoint:THREE.Vector3;
  size:number;
  approachDist:number;
  viaOffset?:THREE.Vector3;
  outerDir?:THREE.Vector3;
  outerDist?:number;
  collisionFree?:boolean;
  camPos:THREE.Vector3;
  camTarget:THREE.Vector3;
  entrySpan:number;
  finalSpan:number;
  runningBox:THREE.Box3;
};

function easeInOutCubic(t:number){
  return t<.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2;
}

function easeOutBack(t:number){
  const c1=1.4,c3=c1+1;
  return 1+c3*Math.pow(t-1,3)+c1*Math.pow(t-1,2);
}

function pickRecorderMime(){
  if(typeof MediaRecorder==='undefined')return null;
  const candidates=[
    {mime:'video/mp4;codecs=avc1.42E01E,mp4a.40.2',ext:'mp4'},
    {mime:'video/mp4',ext:'mp4'},
    {mime:'video/webm;codecs=vp9,opus',ext:'webm'},
    {mime:'video/webm;codecs=vp8,opus',ext:'webm'},
    {mime:'video/webm;codecs=vp9',ext:'webm'},
    {mime:'video/webm',ext:'webm'},
  ];
  for(const item of candidates){
    if(MediaRecorder.isTypeSupported(item.mime))return item;
  }
  return {mime:'',ext:'webm'};
}

export function mountTutorialVideoStage(
  canvas:HTMLCanvasElement,
  doc:AssemblyDocument,
  parts:Part[],
  initialSettings:TutorialVideoSettings,
  onState:(state:TutorialPlaybackState)=>void,
){
  let settings:TutorialVideoSettings={...initialSettings};
  const steps=planProjectAssembly(doc);
  const ctx2d=canvas.getContext('2d')!;

  const [initW,initH]=videoDimensions(settings.aspect,settings.resolution);
  canvas.width=initW;
  canvas.height=initH;

  const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true,alpha:false});
  renderer.setPixelRatio(1);
  renderer.setSize(initW,initH,false);
  renderer.shadowMap.enabled=true;
  renderer.shadowMap.type=THREE.PCFShadowMap;
  renderer.toneMapping=THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure=1.06;

  const scene=new THREE.Scene();
  const envTarget=attachRoomEnvironment(renderer,scene,.85,.04);

  const hemi=new THREE.HemisphereLight('#ffffff','#b5bcc4',1.25);
  scene.add(hemi);
  const keyLight=new THREE.DirectionalLight('#fff8ef',2.2);
  keyLight.castShadow=true;
  keyLight.shadow.mapSize.set(1024,1024);
  keyLight.shadow.normalBias=.2;
  scene.add(keyLight);
  const fillLight=new THREE.DirectionalLight('#d4e4f7',1.05);
  fillLight.position.set(140,80,-120);
  scene.add(fillLight);

  const shadowFloor=new THREE.Mesh(
    new THREE.PlaneGeometry(4000,4000),
    new THREE.ShadowMaterial({opacity:.18}),
  );
  shadowFloor.rotation.x=-Math.PI/2;
  shadowFloor.receiveShadow=true;
  scene.add(shadowFloor);

  // Dashed approach guide line (supports straight 2-point OR 2-stage L-path 3-point trajectory) + cone arrowhead
  const arrowGroup=new THREE.Group();
  const lineGeo=new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(),new THREE.Vector3(0,1,0),new THREE.Vector3(0,1,0)]);
  const lineMat=new THREE.LineDashedMaterial({color:'#e86a2c',dashSize:2.4,gapSize:1.5,transparent:true,opacity:.9,depthTest:false});
  const guideLine=new THREE.Line(lineGeo,lineMat);
  guideLine.renderOrder=4;
  arrowGroup.add(guideLine);

  const coneGeo=new THREE.ConeGeometry(1.5,4.2,14);
  const coneMat=new THREE.MeshBasicMaterial({color:'#e86a2c',transparent:true,opacity:.92,depthTest:false});
  const arrowCone=new THREE.Mesh(coneGeo,coneMat);
  arrowCone.renderOrder=4;
  arrowGroup.add(arrowCone);
  arrowGroup.visible=false;
  scene.add(arrowGroup);

  const camera=new THREE.PerspectiveCamera(36,initW/initH,.2,20000);
  const loaded:LoadedStep[]=[];
  let shots:AssemblyShot[]=[];
  const fullBox=new THREE.Box3();
  const fullCenter=new THREE.Vector3();
  let fullDiam=60;

  // Audio synthesis for crisp snap clicks (optionally routed into video recording!)
  let audioCtx:AudioContext|null=null;
  let audioDest:MediaStreamAudioDestinationNode|null=null;
  function ensureAudio(){
    if(typeof window==='undefined')return null;
    if(!audioCtx){
      const Ctor=window.AudioContext||(window as unknown as {webkitAudioContext?:typeof AudioContext}).webkitAudioContext;
      if(!Ctor)return null;
      audioCtx=new Ctor();
      audioDest=audioCtx.createMediaStreamDestination();
    }
    if(audioCtx.state==='suspended')void audioCtx.resume().catch(()=>{});
    return audioCtx;
  }
  function triggerSnapSound(){
    if(!settings.soundEffects)return;
    const ac=ensureAudio();
    if(!ac)return;
    const now=ac.currentTime;
    const osc=ac.createOscillator(),gain=ac.createGain();
    osc.type='triangle';
    osc.frequency.setValueAtTime(720,now);
    osc.frequency.exponentialRampToValueAtTime(210,now+.045);
    gain.gain.setValueAtTime(.14,now);
    gain.gain.exponentialRampToValueAtTime(.0001,now+.055);
    osc.connect(gain);
    gain.connect(ac.destination);
    if(audioDest)gain.connect(audioDest);
    osc.start(now);osc.stop(now+.06);
  }

  let phase:'loading'|'ready'|'error'='loading';
  let errorMsg:string|undefined;
  const styles:ReturnType<typeof guideStyle>[]=[];
  const labels:string[]=[],details:string[]=[];
  const saveKey=progressKey(doc);
  let savedId='';
  try{savedId=localStorage.getItem(saveKey)??''}catch{}
  let playing=true;
  let pauseEach=false;
  let replayStop:number|undefined;
  function currentStep(){
    const {intro,stepDur,duration}=timing();
    if(currentTime<intro)return -1;
    if(currentTime>=intro+duration)return loaded.length;
    return Math.floor((currentTime-intro)/stepDur);
  }
  function goToStep(index:number,replay:boolean){
    const {intro,stepDur}=timing();
    const step=THREE.MathUtils.clamp(index,0,loaded.length-1);
    playing=replay;
    replayStop=replay?intro+(step+.8)*stepDur:undefined;
    currentTime=intro+(step+(replay ? .001 : .8))*stepDur;
    lastFrameMs=performance.now();
    lastSnapStep=-1;
    publishState(renderFrameAt(currentTime,false));
  }
  let recording=false;
  let recordProgress=0;
  let currentTime=0;
  let lastFrameMs=performance.now();
  let lastSnapStep=-1;
  let verifiedCount=0;
  let disposed=false;
  const abortController=new AbortController();
  let rafId=0;
  let activeRecorder:MediaRecorder|null=null;
  let recordCancel:(()=>void)|null=null;

  function timing(){return videoTiming(loaded.length,settings)}

  function applyTheme(){
    const theme=videoThemes[settings.theme];
    scene.background=new THREE.Color(theme.bg);
    scene.environmentIntensity=theme.env;
    (shadowFloor.material as THREE.ShadowMaterial).opacity=settings.theme==='dark'?.35:.16;
    lineMat.color.set(theme.accent);
    coneMat.color.set(theme.accent);
  }
  applyTheme();

  function applyResolution(){
    const [w,h]=videoDimensions(settings.aspect,settings.resolution);
    if(canvas.width!==w||canvas.height!==h){
      canvas.width=w;
      canvas.height=h;
      renderer.setSize(w,h,false);
      camera.aspect=w/h;
      camera.updateProjectionMatrix();
      recomputeCameraShots();
    }
  }

  function fullViewDistance(){
    const fit=Math.min(camera.aspect,1);
    return Math.max(35,fullDiam*1.12)/(2*Math.tan(THREE.MathUtils.degToRad(camera.fov/2))*fit);
  }

  function sameWorkpiece(index:number){
    const prior=shots[index-1],shot=shots[index];
    if(!prior)return false;
    return prior.hold||prior.branch===(shot.hold?shots[index+1].branch:shot.branch);
  }

  function recomputeCameraShots(){
    if(!loaded.length)return;
    const fit=Math.min(camera.aspect,1);
    const tanHalf=Math.tan(THREE.MathUtils.degToRad(camera.fov/2))*fit;
    const up=new THREE.Vector3(0,1,0);
    for(const item of loaded){
      item.object.position.copy(item.finalPos);
      item.object.quaternion.copy(item.finalQuat);
      item.object.scale.setScalar(1);
      item.object.updateMatrixWorld(true);
    }
    const prefixBox=new THREE.Box3();
    const installedIds=new Set<string>();
    const prefixMeshes:THREE.Object3D[]=[];
    const byId=new Map(loaded.map(item=>[item.step.instance.id,item]));
    let prevDir:THREE.Vector3|null=null;

    for(const [index,item] of loaded.entries()){
      const id=item.step.instance.id;
      const shot=shots[index];
      const runningBox=shot.visible?new THREE.Box3():prefixBox;
      let installedMeshes=prefixMeshes;
      if(shot.visible){
        installedMeshes=[];
        for(const member of shot.visible){
          if(!installedIds.has(member))continue;
          const fixed=byId.get(member)!;
          installedMeshes.push(fixed.object);
          runningBox.union(fixed.bounds);
        }
      }
      if(!sameWorkpiece(index))prevDir=null;
      // 1. Find exact mating joint coordinate against already-installed parts
      let joint:THREE.Vector3|null=null;
      item.step.connector=undefined;
      const joints=new THREE.Box3();
      const contacts:THREE.Vector3[]=[];
      for(const mate of doc.connections){
        const isA=mate.a.instanceId===id&&installedIds.has(mate.b.instanceId);
        const isB=mate.b.instanceId===id&&installedIds.has(mate.a.instanceId);
        if(!isA&&!isB)continue;
        const fixedId=isA?mate.b.instanceId:mate.a.instanceId;
        const portId=isA?mate.b.portId:mate.a.portId;
        const fixed=byId.get(fixedId);
        if(!fixed)continue;
        const port=portsForPart(fixed.step.instance.partId).find(p=>p.id===portId);
        if(port){
          // Both wheels may reference the very same shaft port, with different
          // slide offsets. Frame each wheel at its own bore, not the shaft end.
          const bore=port.kind==='axle'
            ?portsForPart(item.step.instance.partId).find(p=>p.id===(isA?mate.a.portId:mate.b.portId))
            :undefined;
          const point=bore?portWorld(bore,item.step.instance).position:portWorld(port,fixed.step.instance).position;
          if(!joint){joint=point;item.step.connector=port.label;}
          joints.expandByPoint(point);
          contacts.push(point);
        }
      }
      const approach=item.step.direction.clone().normalize();
      item.jointPoint.copy(joint??item.center.clone().addScaledVector(approach,-item.size*.1));

      // Focus directly on the joint (lightly blended with incoming part center so both socket & part sit in frame)
      const focus=shot.standalone?item.center.clone():shot.joining.length&&!joints.isEmpty()
        ?joints.getCenter(new THREE.Vector3()).lerp(item.center,.22)
        :item.jointPoint.clone().lerp(item.center,.22);
      prefixBox.union(item.bounds);
      if(shot.visible)runningBox.union(item.bounds);
      const runningCenter=runningBox.getCenter(new THREE.Vector3());

      // Frame tightly enough to see the joint clearly while showing the approach trajectory
      const focusDiam=shot.standalone?item.size*2.1
        :Math.max(item.size*2.25,item.approachDist*2.15,fullDiam*.3,joints.getSize(new THREE.Vector3()).length()*1.65);
      const offsets:THREE.Vector3[]=[];
      if(!shot.standalone){
        if(item.viaOffset&&item.outerDir&&item.outerDist){
          offsets.push(item.viaOffset,item.viaOffset.clone().addScaledVector(item.outerDir,item.outerDist));
        }else offsets.push(approach.clone().multiplyScalar(item.approachDist));
      }
      // Keep the physical camera clear of the incoming part, even on bent paths.
      const dist=Math.max(Math.max(24,focusDiam)/(2*tanHalf),
        ...offsets.map(v=>item.center.clone().add(v).distanceTo(focus)+item.size*1.5));

      // 2. Build candidate 3/4 view directions facing the open side of the joint
      const outward=item.jointPoint.clone().sub(runningCenter);
      if(outward.lengthSq()>1e-4)outward.normalize();
      else outward.set(.5,.4,.7).normalize();

      const facing=shot.standalone?new THREE.Vector3(.9,.6,1.15)
        :approach.clone().multiplyScalar(.78).addScaledVector(outward,.42);
      if(facing.lengthSq()<1e-4)facing.copy(approach);
      facing.normalize();

      const side=new THREE.Vector3().crossVectors(up,facing);
      if(side.lengthSq()<1e-4)side.set(1,0,0);
      else side.normalize();

      const isUnderside=approach.y<-.55;
      const elev=isUnderside?-.28:.36;
      const candidateDirs=[
        facing.clone().addScaledVector(side,.45).addScaledVector(up,elev).normalize(),
        facing.clone().addScaledVector(side,-.45).addScaledVector(up,elev).normalize(),
        facing.clone().addScaledVector(side,.25).addScaledVector(up,isUnderside?-.12:.62).normalize(),
        facing.clone().addScaledVector(side,-.25).addScaledVector(up,isUnderside?-.12:.62).normalize(),
        facing.clone().addScaledVector(up,isUnderside?-.2:.28).normalize(),
      ];

      // Match the opposite shot when it shows the actual insertion side.
      // An unobstructed joint still takes precedence over camera symmetry.
      let reflected:THREE.Vector3|undefined;
      if(shot.pair?.side===2&&prevDir){
        const {axis}=shot.pair;
        const view:THREE.Vector3=prevDir.clone().setComponent(axis,-prevDir.getComponent(axis));
        if(view.dot(approach)>.15){
          reflected=view;
          candidateDirs.unshift(view);
        }
      }

      // 3. Pick the clearest (unoccluded) angle with smooth continuity from previous shot
      const targets=[item.jointPoint,item.center,item.center.clone().addScaledVector(approach,item.approachDist*.5)];
      for(const sign of [-1,1])candidateDirs.push(facing.clone().addScaledVector(side,sign*1.25).addScaledVector(up,elev).normalize());
      let bestDir=candidateDirs[0];
      let bestScore=-Infinity;
      for(const dir of shot.standalone?[facing]:candidateDirs){
        const eye=focus.clone().addScaledVector(dir,dist);
        const obstruction=blockedScore(installedMeshes,eye,targets);
        const continuity=prevDir?dir.dot(prevDir)*.35:0;
        const frontBonus=dir.dot(approach)*.4;
        const score=-obstruction+continuity+frontBonus-Math.max(0,dir.dot(approach)-.85)*3+(dir===reflected?2:0);
        if(score>bestScore){
          bestScore=score;
          bestDir=dir;
        }
      }

      let distance=dist;
      if(bestDir===reflected){
        const prior=loaded[index-1];
        distance=Math.max(dist,prior.camPos.distanceTo(prior.camTarget));
        prior.camPos.sub(prior.camTarget).setLength(distance).add(prior.camTarget);
      }
      item.camTarget.copy(focus);
      item.camPos.copy(focus).addScaledVector(bestDir,distance);
      item.runningBox.copy(runningBox);
      if(!contacts.length)contacts.push(item.jointPoint);
      item.entrySpan=shotSpan(item.camPos,focus,camera.aspect,item.bounds,contacts,offsets);
      item.finalSpan=shotSpan(item.camPos,focus,camera.aspect,item.bounds,contacts,[]);
      prevDir=bestDir.clone();

      installedIds.add(id);
      prefixMeshes.push(item.object);
    }
  }

  function publishState(stepIndex=-1,checking?:TutorialPlaybackState['checking']){
    const {total}=timing();
    const info=stepIndex>=0&&stepIndex<loaded.length?loaded[stepIndex]:undefined;
    if(info&&!recording&&phase==='ready'&&savedId!==info.step.instance.id){
      savedId=info.step.instance.id;
      try{localStorage.setItem(saveKey,savedId)}catch{}
    }
    onState({
      phase,checking,labels,detail:details[stepIndex],color:info?.step.instance.color,partId:info?.step.instance.partId,
      playing,
      recording,
      recordProgress,
      currentTime,
      totalDuration:total,
      stepIndex,
      stepCount:loaded.length,
      verifiedCount,
      stepCollisionFree:info?.collisionFree!==false,
      partName:info?.partName??'',
      connector:info?.step.connector,
      error:errorMsg,
    });
  }

  function renderFrameAt(t:number,allowSound:boolean){
    const {intro,stepDur,outro,total,duration,fly}=timing();
    const show=settings.motion!=='guide';
    const clamped=THREE.MathUtils.clamp(t,0,total);
    const theme=videoThemes[settings.theme];
    const w=canvas.width,h=canvas.height;
    const scaleUi=Math.min(w,h)/720;

    let zoom=1;
    let activeIdx=-1;
    let mode:'intro'|'step'|'outro'='step';
    let localT=0;

    if(intro>0&&clamped<intro){
      mode='intro';
      localT=clamped/intro;
      for(const item of loaded){
        item.object.visible=true;
        item.object.position.copy(item.finalPos);
        item.object.quaternion.copy(item.finalQuat);
        item.object.scale.setScalar(1);
      }
      arrowGroup.visible=false;
      const dist=fullViewDistance();
      const angle=.62+localT*.55;
      camera.position.set(
        fullCenter.x+Math.sin(angle)*dist*.92,
        fullCenter.y+dist*.42,
        fullCenter.z+Math.cos(angle)*dist*.92,
      );
      camera.lookAt(fullCenter);
    }else if(outro>0&&clamped>=intro+duration){
      mode='outro';
      localT=THREE.MathUtils.clamp((clamped-intro-duration)/outro,0,1);
      for(const item of loaded){
        item.object.visible=true;
        item.object.position.copy(item.finalPos);
        item.object.quaternion.copy(item.finalQuat);
        item.object.scale.setScalar(1);
      }
      arrowGroup.visible=false;
      const dist=fullViewDistance();
      const angle=(show?1.55:.68)+easeInOutCubic(localT)*Math.PI*2;
      camera.position.set(
        fullCenter.x+Math.sin(angle)*dist*.94,
        fullCenter.y+dist*.44,
        fullCenter.z+Math.cos(angle)*dist*.94,
      );
      camera.lookAt(fullCenter);
    }else if(loaded.length&&settings.motion!=='guide'){
      const time=clamped-intro
      activeIdx=Math.min(loaded.length-1,Math.floor(time/stepDur))
      for(let i=0;i<loaded.length;i++){
        flight(loaded[i],settings.motion,fullCenter,fullDiam,i,(time-i*stepDur)/fly)
      }
      const landed=Math.min(loaded.length-1,Math.floor((time-fly)/stepDur))
      if(allowSound&&landed>=0&&landed!==lastSnapStep){lastSnapStep=landed;triggerSnapSound()}
      arrowGroup.visible=false
      const progress=time/duration
      const angle=.60+.95*progress
      const dist=fullViewDistance()*(1.04+.12*Math.sin(Math.PI*progress))
      camera.position.set(fullCenter.x+Math.sin(angle)*dist*.94,fullCenter.y+dist*.44,fullCenter.z+Math.cos(angle)*dist*.94)
      camera.lookAt(fullCenter)
    }else if(loaded.length>0){
      mode='step';
      const rel=Math.max(0,clamped-intro);
      activeIdx=Math.min(loaded.length-1,Math.floor(rel/stepDur));
      localT=THREE.MathUtils.clamp((rel-activeIdx*stepDur)/stepDur,0,1);

      const shot=shots[activeIdx];
      for(let i=0;i<loaded.length;i++){
        const item=loaded[i];
        if(i<activeIdx){
          item.object.visible=!shot.visible||shot.visible.has(item.step.instance.id);
          item.object.position.copy(item.finalPos);
          item.object.quaternion.copy(item.finalQuat);
          item.object.scale.setScalar(1);
        }else if(i>activeIdx){
          item.object.visible=false;
        }else{
          item.object.visible=true;
          item.object.quaternion.copy(item.finalQuat);
          const dir=item.step.direction;
          const hasDogleg=!!(item.viaOffset&&item.outerDir&&item.outerDist);
          const midPos=hasDogleg?item.finalPos.clone().add(item.viaOffset!):item.finalPos;
          const startPos=hasDogleg
            ?midPos.clone().addScaledVector(item.outerDir!,item.outerDist!)
            :item.finalPos.clone().addScaledVector(dir,item.approachDist);
          if(shot.standalone){
            item.object.position.copy(item.finalPos);
            item.object.scale.setScalar(1);
          }else if(localT<.22){
            const p=easeOutBack(localT/.22);
            item.object.position.copy(startPos);
            item.object.scale.setScalar(.86+.14*Math.min(1.04,p));
          }else if(hasDogleg&&localT<.50){
            const p=easeInOutCubic((localT-.22)/.28);
            item.object.position.lerpVectors(startPos,midPos,p);
            item.object.scale.setScalar(1);
          }else if(localT<.78){
            const segStart=hasDogleg?.50:.22;
            const p=easeInOutCubic((localT-segStart)/(.78-segStart));
            item.object.position.lerpVectors(hasDogleg?midPos:startPos,item.finalPos,p);
            item.object.scale.setScalar(1);
          }else{
            item.object.position.copy(item.finalPos);
            item.object.scale.setScalar(1);
            if(allowSound&&!shot.hold&&lastSnapStep!==activeIdx){
              lastSnapStep=activeIdx;
              triggerSnapSound();
            }
          }

          // Guide trajectory arrow while approaching & inserting
          if(!shot.standalone&&settings.showGuideArrow&&localT<.76){
            const toPt=item.jointPoint.clone().addScaledVector(dir,Math.min(4,item.size*.12));
            const posAttr=lineGeo.getAttribute('position') as THREE.BufferAttribute;
            if(hasDogleg){
              const midJoint=item.jointPoint.clone().add(item.viaOffset!);
              const startJoint=midJoint.clone().addScaledVector(item.outerDir!,item.outerDist!);
              posAttr.setXYZ(0,startJoint.x,startJoint.y,startJoint.z);
              posAttr.setXYZ(1,midJoint.x,midJoint.y,midJoint.z);
              posAttr.setXYZ(2,toPt.x,toPt.y,toPt.z);
            }else{
              const fromPt=item.jointPoint.clone().addScaledVector(dir,item.approachDist);
              posAttr.setXYZ(0,fromPt.x,fromPt.y,fromPt.z);
              posAttr.setXYZ(1,toPt.x,toPt.y,toPt.z);
              posAttr.setXYZ(2,toPt.x,toPt.y,toPt.z);
            }
            posAttr.needsUpdate=true;
            guideLine.computeLineDistances();

            const arrowColor=item.collisionFree===false?'#e53935':theme.accent;
            lineMat.color.set(arrowColor);
            coneMat.color.set(arrowColor);
            const arrowScale=THREE.MathUtils.clamp(item.size/35,.55,2.2);
            arrowCone.scale.setScalar(arrowScale);
            arrowCone.position.copy(toPt);
            arrowCone.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),dir.clone().negate());
            arrowGroup.visible=true;
          }else{
            arrowGroup.visible=false;
          }
        }
      }

      // Smooth orbital camera transition between steps (orbits around model instead of clipping through it)
      const curr=loaded[activeIdx];
      const currOffset=curr.camPos.clone().sub(curr.camTarget);
      let prev=sameWorkpiece(activeIdx)?loaded[activeIdx-1]:null;
      // Cut across the centerline instead of orbiting back and forth on every pin.
      if(prev&&shot.pair&&prev.camPos.clone().sub(prev.camTarget).dot(currOffset)<0)prev=null;
      const blend=prev?easeInOutCubic(Math.min(1,localT/.22)):1;
      const camTarget=prev?prev.camTarget.clone().lerp(curr.camTarget,blend):curr.camTarget.clone();
      let relCam:THREE.Vector3;
      if(prev&&blend<1){
        const prevOffset=prev.camPos.clone().sub(prev.camTarget);
        const prevLen=prevOffset.length(),currLen=currOffset.length();
        const prevDir=prevOffset.clone().divideScalar(Math.max(1e-4,prevLen));
        const currDir=currOffset.clone().divideScalar(Math.max(1e-4,currLen));
        const dot=THREE.MathUtils.clamp(prevDir.dot(currDir),-1,1);
        let dir:THREE.Vector3;
        if(dot<-.98){
          // Opposite sides: orbit cleanly over the side rather than flipping through center
          const mid=new THREE.Vector3(0,1,0).cross(prevDir);
          if(mid.lengthSq()<1e-4)mid.set(1,0,0);
          mid.normalize().add(new THREE.Vector3(0,.35,0)).normalize();
          dir=blend<.5?prevDir.clone().lerp(mid,blend*2).normalize():mid.clone().lerp(currDir,(blend-.5)*2).normalize();
        }else{
          const rot=new THREE.Quaternion().setFromUnitVectors(prevDir,currDir);
          const stepRot=new THREE.Quaternion().slerpQuaternions(new THREE.Quaternion(),rot,blend);
          dir=prevDir.clone().applyQuaternion(stepRot).normalize();
        }
        relCam=dir.multiplyScalar(THREE.MathUtils.lerp(prevLen,currLen,blend));
      }else{
        relCam=currOffset;
      }
      // Subtle slow orbit breath so every shot feels alive
      const orbitOffset=(localT-.5)*(shot.pair?.side===2?-.06:.06);
      relCam.applyAxisAngle(new THREE.Vector3(0,1,0),orbitOffset);
      const camPoint=camTarget.clone().add(relCam);
      // Keep camera strictly outside the growing assembly bounds so transitions never clip through parts
      const guardBox=curr.runningBox.clone().expandByScalar(10);
      if(guardBox.containsPoint(camPoint)&&relCam.lengthSq()>1e-4){
        const rDir=relCam.clone().normalize();
        const [minX,maxX]=[guardBox.min.x,guardBox.max.x];
        const [minY,maxY]=[guardBox.min.y,guardBox.max.y];
        const [minZ,maxZ]=[guardBox.min.z,guardBox.max.z];
        const tx=Math.abs(rDir.x)>1e-5?((rDir.x>0?maxX:minX)-camTarget.x)/rDir.x:Infinity;
        const ty=Math.abs(rDir.y)>1e-5?((rDir.y>0?maxY:minY)-camTarget.y)/rDir.y:Infinity;
        const tz=Math.abs(rDir.z)>1e-5?((rDir.z>0?maxZ:minZ)-camTarget.z)/rDir.z:Infinity;
        const exitT=Math.min(tx,ty,tz);
        if(Number.isFinite(exitT)&&exitT>relCam.length()){
          relCam.copy(rDir).multiplyScalar(exitT+6);
          camPoint.copy(camTarget).add(relCam);
        }
      }
      camera.position.copy(camPoint);
      camera.lookAt(camTarget);
      // Finish the camera transition before insertion. Compensate for the
      // guard box optically so long chassis and axles cannot shrink the joint.
      const start=curr.viaOffset ? .50 : .22;
      const inserted=easeInOutCubic(THREE.MathUtils.clamp((localT-start)/(.78-start),0,1));
      const span=THREE.MathUtils.lerp(curr.entrySpan,curr.finalSpan,inserted);
      const framed=prev?THREE.MathUtils.lerp(prev.finalSpan,span,blend):span;
      zoom=2*relCam.length()*Math.tan(THREE.MathUtils.degToRad(camera.fov/2))*Math.min(1,camera.aspect)/framed;
    }

    // A separate workpiece rests on its own surface, not at the final car's height.
    const floor=!show&&mode==='step'?loaded[activeIdx].runningBox.min.y:fullBox.min.y;
    shadowFloor.position.y=floor-.2;
    if(camera.zoom!==zoom){
      camera.zoom=zoom;
      camera.updateProjectionMatrix();
    }
    const highlight=settings.highlight&&!show&&mode==='step';
    styles.forEach((style,i)=>style(guideRole(shots[activeIdx],activeIdx,i,loaded[i].step.instance.id,highlight)));
    // 1. Render 3D scene
    renderer.render(scene,camera);

    // 2. Composite onto 2D broadcast canvas
    ctx2d.clearRect(0,0,w,h);
    ctx2d.drawImage(renderer.domElement,0,0,w,h);

    if(!settings.showCaptions)return activeIdx;

    // 3. Draw broadcast-quality overlays
    const pad=Math.round(28*scaleUi);
    const fontFamily='"HowlingEqHiSans", "Inter Variable", "Microsoft YaHei", "PingFang SC", sans-serif';

    const drawRoundRect=(x:number,y:number,rw:number,rh:number,r:number)=>{
      ctx2d.beginPath();
      ctx2d.roundRect(x,y,rw,rh,r);
      ctx2d.closePath();
    };

    if(mode==='intro'){
      const alpha=localT<.15?localT/.15:localT>.82?(1-localT)/.18:1;
      ctx2d.save();
      ctx2d.globalAlpha=THREE.MathUtils.clamp(alpha,0,1);
      const cardW=Math.min(w-pad*2,Math.round(520*scaleUi));
      const cardH=Math.round(126*scaleUi);
      const cx=(w-cardW)/2,cy=h-cardH-Math.round(44*scaleUi);
      drawRoundRect(cx,cy,cardW,cardH,Math.round(16*scaleUi));
      ctx2d.fillStyle=theme.card;
      ctx2d.fill();
      ctx2d.strokeStyle=theme.border;
      ctx2d.lineWidth=Math.max(1,scaleUi);
      ctx2d.stroke();

      ctx2d.fillStyle=theme.accent;
      ctx2d.font=`700 ${Math.round(14*scaleUi)}px ${fontFamily}`;
      ctx2d.textAlign='center';
      ctx2d.fillText('拼装教程演示',w/2,cy+Math.round(34*scaleUi));

      ctx2d.fillStyle=theme.ink;
      ctx2d.font=`700 ${Math.round(28*scaleUi)}px ${fontFamily}`;
      ctx2d.fillText(doc.name||'未命名项目',w/2,cy+Math.round(74*scaleUi),cardW-Math.round(36*scaleUi));

      ctx2d.fillStyle=theme.sub;
      ctx2d.font=`500 ${Math.round(15*scaleUi)}px ${fontFamily}`;
      ctx2d.fillText(`共 ${loaded.length} 个零件 · 自动分步装配`,w/2,cy+Math.round(104*scaleUi));
      ctx2d.restore();
    }else if(show&&mode==='step'){
      const n=THREE.MathUtils.clamp(Math.floor((clamped-intro-fly)/stepDur)+1,0,loaded.length)
      ctx2d.save()
      ctx2d.fillStyle=theme.ink
      ctx2d.font='650 '+Math.round(18*scaleUi)+'px '+fontFamily
      ctx2d.fillText(motions[settings.motion],pad,pad+18*scaleUi)
      ctx2d.textAlign='right'
      ctx2d.fillText(n+' / '+loaded.length,w-pad,pad+18*scaleUi)
      ctx2d.fillStyle=theme.accent
      ctx2d.fillRect(0,h-5,w*(clamped-intro)/duration,5)
      ctx2d.restore()
    }else if(mode==='step'&&activeIdx>=0){
      const item=loaded[activeIdx];
      const blocked=item.collisionFree===false;
      ctx2d.save();
      const boxW=Math.min(w-pad*2,Math.round((blocked?430:390)*scaleUi));
      const hasConn=!!item.step.connector;
      const instruction=shotCaption(shots[activeIdx]);
      const boxH=Math.round(((hasConn?92:72)+(blocked?24:0)+(instruction?22:0))*scaleUi);
      drawRoundRect(pad,pad,boxW,boxH,Math.round(14*scaleUi));
      ctx2d.fillStyle=theme.card;
      ctx2d.fill();
      ctx2d.strokeStyle=blocked?'#e53935':theme.border;
      ctx2d.lineWidth=Math.max(blocked?1.8:1,scaleUi);
      ctx2d.stroke();

      ctx2d.textAlign='left';
      ctx2d.fillStyle=blocked?'#e53935':theme.accent;
      ctx2d.font=`700 ${Math.round(13*scaleUi)}px ${fontFamily}`;
      ctx2d.fillText(`STEP ${String(activeIdx+1).padStart(2,'0')} / ${String(loaded.length).padStart(2,'0')}`,pad+Math.round(16*scaleUi),pad+Math.round(27*scaleUi));

      const {pairSide,mirrorStep}=shots[activeIdx];
      if(mirrorStep){
        ctx2d.textAlign='right';
        ctx2d.fillText(pairSide===1?'对称安装 · 1 / 2':pairSide===2?'安装对侧 · 2 / 2':`对侧 · 第 ${mirrorStep} 步`,pad+boxW-Math.round(16*scaleUi),pad+Math.round(27*scaleUi));
        ctx2d.textAlign='left';
      }

      ctx2d.fillStyle=theme.ink;
      ctx2d.font=`700 ${Math.round(20*scaleUi)}px ${fontFamily}`;
      ctx2d.fillText(item.partName,pad+Math.round(16*scaleUi),pad+Math.round(54*scaleUi),boxW-Math.round(32*scaleUi));

      let nextY=77;
      if(instruction){
        ctx2d.fillStyle=theme.accent;
        ctx2d.font=`600 ${Math.round(14*scaleUi)}px ${fontFamily}`;
        ctx2d.fillText(instruction,pad+Math.round(16*scaleUi),pad+Math.round(nextY*scaleUi),boxW-Math.round(32*scaleUi));
        nextY+=22;
      }
      if(hasConn){
        ctx2d.fillStyle=theme.sub;
        ctx2d.font=`500 ${Math.round(13*scaleUi)}px ${fontFamily}`;
        ctx2d.fillText(`接口 · ${item.step.connector}`,pad+Math.round(16*scaleUi),pad+Math.round(nextY*scaleUi),boxW-Math.round(32*scaleUi));
        nextY+=22;
      }
      if(blocked){
        ctx2d.fillStyle='#e53935';
        ctx2d.font=`600 ${Math.round(12.5*scaleUi)}px ${fontFamily}`;
        ctx2d.fillText('⚠ 物理卡死：存在挡环或结构干涉，无法无穿模装入',pad+Math.round(16*scaleUi),pad+Math.round(nextY*scaleUi),boxW-Math.round(32*scaleUi));
      }

      // Match each returning subassembly to its preparation step. Space nearby
      // labels apart and leave the actual contact points clear during insertion.
      const returning=shots[activeIdx].joining;
      if(returning.length>1&&localT<.72){
        const markers=returning.map(({start})=>{
          const pt=loaded[start-1].center.clone().project(camera);
          return {start,x:(1+pt.x)*w/2,y:(1-pt.y)*h/2,z:pt.z};
        }).filter(p=>Math.abs(p.z)<=1&&p.x>0&&p.x<w&&p.y>0&&p.y<h).sort((a,b)=>a.x-b.x);
        const gap=64*scaleUi;
        if(markers.length&&markers.length*gap<w-2*pad){
          ctx2d.save();
          ctx2d.globalAlpha=THREE.MathUtils.clamp((.72-localT)/.14,0,1);
          ctx2d.font=`700 ${Math.round(14*scaleUi)}px ${fontFamily}`;
          ctx2d.textAlign='center';
          ctx2d.lineWidth=1.6*scaleUi;
          ctx2d.strokeStyle=theme.accent;
          const rowY=Math.min(h-48*scaleUi,Math.max(h*.79,Math.max(...markers.map(p=>p.y))+76*scaleUi));
          let left=pad+gap/2;
          markers.forEach(({x,y,start},i)=>{
            const labelX=THREE.MathUtils.clamp(x,left,w-pad-(markers.length-i-.5)*gap);
            left=labelX+gap;
            ctx2d.beginPath();
            ctx2d.moveTo(x,y);
            ctx2d.lineTo(labelX,rowY);
            ctx2d.stroke();
            ctx2d.fillStyle=theme.accent;
            ctx2d.beginPath();
            ctx2d.arc(x,y,3*scaleUi,0,2*Math.PI);
            ctx2d.fill();
            drawRoundRect(labelX-25*scaleUi,rowY-13*scaleUi,50*scaleUi,26*scaleUi,8*scaleUi);
            ctx2d.fillStyle=theme.card;
            ctx2d.fill();
            ctx2d.stroke();
            ctx2d.fillStyle=theme.ink;
            ctx2d.fillText(String(start),labelX,rowY+5*scaleUi);
          });
          ctx2d.restore();
        }
      }

      // Bottom progress bar
      const barH=Math.max(4,Math.round(5*scaleUi));
      const barY=h-Math.round(18*scaleUi);
      const barW=w-pad*2;
      drawRoundRect(pad,barY,barW,barH,barH/2);
      ctx2d.fillStyle=theme.border;
      ctx2d.fill();
      const ratio=THREE.MathUtils.clamp((activeIdx+localT)/Math.max(1,loaded.length),0,1);
      drawRoundRect(pad,barY,Math.max(barH,barW*ratio),barH,barH/2);
      ctx2d.fillStyle=theme.accent;
      ctx2d.fill();
      ctx2d.restore();
    }else if(mode==='outro'){
      ctx2d.save();
      const pillW=Math.round(260*scaleUi),pillH=Math.round(48*scaleUi);
      const px=(w-pillW)/2,py=h-pillH-Math.round(32*scaleUi);
      drawRoundRect(px,py,pillW,pillH,pillH/2);
      ctx2d.fillStyle=theme.card;
      ctx2d.fill();
      ctx2d.strokeStyle=theme.border;
      ctx2d.lineWidth=Math.max(1,scaleUi);
      ctx2d.stroke();
      ctx2d.fillStyle=theme.ink;
      ctx2d.textAlign='center';
      ctx2d.font=`650 ${Math.round(16*scaleUi)}px ${fontFamily}`;
      ctx2d.fillText(`拼装完成 · ${doc.name||'成品展示'}`,w/2,py+Math.round(30*scaleUi),pillW-Math.round(28*scaleUi));
      ctx2d.restore();
    }
    return activeIdx;
  }

  function tick(now:number){
    if(disposed)return;
    rafId=requestAnimationFrame(tick);
    const dt=Math.min(.05,Math.max(0,(now-lastFrameMs)/1000));
    lastFrameMs=now;
    if(phase!=='ready'||recording)return;

    const {total}=timing();
    if(!playing)return;
    if(playing){
      const {intro,stepDur}=timing();
      const step=currentStep();
      const stop=replayStop??(pauseEach&&step>=0&&step<loaded.length?intro+(step+.8)*stepDur:Infinity);
      if(currentTime<stop&&currentTime+dt>=stop){
        currentTime=stop;
        playing=false;
        replayStop=undefined;
      }else currentTime+=dt;
      if(currentTime>=total){
        currentTime=0;
        lastSnapStep=-1;
      }
    }
    const idx=renderFrameAt(currentTime,true);
    publishState(idx);
  }

  // Load all project parts in non-blocking time-sliced batches
  const catalog=new Map(parts.map(p=>[p.id,p]));
  publishState(-1);
  void (async()=>{
    const rawLoaded:LoadedStep[]=[];
    let sliceStart=performance.now();
    try{
      for(let i=0;i<steps.length;i+=6){
        if(disposed){
          for(const item of rawLoaded)disposeInstanceAsset(item.object);
          return;
        }
        const batch=await Promise.all(steps.slice(i,i+6).map(async step=>{
          const part=catalog.get(step.instance.partId);
          if(!part)throw Error('缺少零件 '+step.instance.partId);
          const object=await loadInstanceAsset(part,step.instance.bodyScale);
          object.traverse(o=>{
            if(o instanceof THREE.Mesh){
              o.castShadow=true;
              o.receiveShadow=true;
            }
          });
          tint(object,step.instance.color,isMeshTintable(part));
          const finalPos=new THREE.Vector3(...step.instance.position);
          const finalQuat=quaternion(step.instance.rotation);
          object.position.copy(finalPos);
          object.quaternion.copy(finalQuat);
          object.updateMatrixWorld(true);
          const box=new THREE.Box3().setFromObject(object);
          const center=box.getCenter(new THREE.Vector3());
          const size=Math.max(4,box.getSize(new THREE.Vector3()).length());
          const approachDist=Math.max(step.travel*2.4,size*.95,16);
          return {
            step,
            partName:part.name||step.instance.partId,
            cacheKey:step.instance.partId+':'+JSON.stringify(step.instance.bodyScale??null),
            object,
            finalPos,
            finalQuat,
            center,bounds:box,
            jointPoint:center.clone(),
            size,
            approachDist,
            camPos:new THREE.Vector3(),
            camTarget:new THREE.Vector3(),
            entrySpan:0,finalSpan:0,
            runningBox:new THREE.Box3(),
          } satisfies LoadedStep;
        }));
        if(disposed){
          for(const item of batch)disposeInstanceAsset(item.object);
          for(const item of rawLoaded)disposeInstanceAsset(item.object);
          return;
        }
        for(const item of batch){
          rawLoaded.push(item);
          scene.add(item.object);
          fullBox.union(new THREE.Box3().setFromObject(item.object));
        }
        if(performance.now()-sliceStart>=8){
          await new Promise(resolve=>setTimeout(resolve,0));
          sliceStart=performance.now();
        }
      }
      if(disposed){for(const item of rawLoaded)disposeInstanceAsset(item.object);return}
      if(!rawLoaded.length){
        phase='error';
        errorMsg='当前项目没有可演示的零件。';
        publishState(-1);
        return;
      }
      // Verify and reorder steps with exact axially-legal dense BVH collision checking (reverse disassembly)
      const checked=await orderStepsByCollisionAsync(rawLoaded,doc.connections,{signal:abortController.signal,budgetMs:8,connectPromptly:true,
        onProgress(done,total){if(!disposed)publishState(-1,{done,total})},
      });
      if(disposed||checked.aborted){for(const item of rawLoaded)disposeInstanceAsset(item.object);return}
      verifiedCount=checked.verifiedCount;
      for(const item of checked.ordered){
        loaded.push(item as LoadedStep);
      }
      rawLoaded.length=0;
      const sizes=new Map<string,string>();
      for(const [index,item] of loaded.entries()){
        const {color}=item.step.instance;
        if(!sizes.has(item.cacheKey))sizes.set(item.cacheKey,measurePart(item.object));
        const count=loaded.filter(other=>other.cacheKey===item.cacheKey&&other.step.instance.color===color).length;
        labels.push(`${index+1} · ${item.partName}`);
        details.push(`约 ${sizes.get(item.cacheKey)} · 同色共 ${count} 件`);
        styles.push(guideStyle(item.object));
      }
      shots=assemblyShots(loaded.map(item=>item.step.instance.id),doc.connections,checked.symmetry);
      fullBox.getCenter(fullCenter);
      fullDiam=Math.max(20,fullBox.getSize(new THREE.Vector3()).length());
      shadowFloor.position.set(fullCenter.x,fullBox.min.y-.2,fullCenter.z);
      const span=fullDiam*1.2;
      keyLight.position.set(fullCenter.x-span*.8,fullBox.min.y+span*1.7,fullCenter.z+span*.9);
      keyLight.target.position.copy(fullCenter);
      scene.add(keyLight.target);
      Object.assign(keyLight.shadow.camera,{left:-span,right:span,top:span,bottom:-span,near:1,far:span*5});
      keyLight.shadow.camera.updateProjectionMatrix();

      recomputeCameraShots();
      phase='ready';
      currentTime=0;
      lastSnapStep=-1;
      lastFrameMs=performance.now();
      const resume=loaded.findIndex(item=>item.step.instance.id===savedId);
      if(resume>=0)goToStep(resume,false);
      else publishState(renderFrameAt(0,false));
      rafId=requestAnimationFrame(tick);
    }catch(err){
      for(const item of rawLoaded)disposeInstanceAsset(item.object);
      if(disposed)return;
      phase='error';
      errorMsg=String(err instanceof Error?err.message:err);
      publishState(-1);
    }
  })();

  return {
    play(){playing=true;lastFrameMs=performance.now();publishState(currentStep())},
    pause(){playing=false;publishState(currentStep())},
    togglePlay(){playing=!playing;lastFrameMs=performance.now();publishState(currentStep())},
    seek(time:number){
      replayStop=undefined;
      const {total}=timing();
      const {intro,stepDur,duration}=timing();
      if(time>=intro&&time<intro+duration){
        goToStep(stepAt(time,intro,stepDur,loaded.length),false);
        return;
      }
      playing=false;
      currentTime=THREE.MathUtils.clamp(time,0,total);
      lastSnapStep=-1;
      const idx=renderFrameAt(currentTime,false);
      publishState(idx);
    },
    restart(){
      playing=true;
      replayStop=undefined;
      lastSnapStep=-1;
      savedId='';
      try{localStorage.removeItem(saveKey)}catch{}
      currentTime=0;
      lastFrameMs=performance.now();
      publishState(renderFrameAt(0,false));
    },
    selectStep(index:number){goToStep(index,false)},
    setPauseEach(value:boolean){pauseEach=value},
    replayStep(){goToStep(currentStep(),true)},
    jumpStep(delta:number){goToStep(currentStep()+delta,false)},
    updateSettings(next:TutorialVideoSettings){
      if(settings.motion!==next.motion){currentTime=0;lastSnapStep=-1;playing=true}
      if(settings.pace!==next.pace||settings.showIntroOutro!==next.showIntroOutro){
        const old=timing();
        const updated=videoTiming(loaded.length,next);
        if(currentTime>=old.intro&&currentTime<old.intro+old.duration){
          currentTime=updated.intro+(currentTime-old.intro)*updated.stepDur/old.stepDur;
        }
        replayStop=undefined;
      }
      settings={...next};
      applyTheme();
      applyResolution();
      if(phase==='ready'&&!recording){
        const {total}=timing();
        currentTime=Math.min(currentTime,total);
        const idx=renderFrameAt(currentTime,false);
        publishState(idx);
      }
    },
    cancelRecord(){
      recordCancel?.();
    },
    exportVideo():Promise<{blob:Blob;ext:string}>{
      return new Promise((resolve,reject)=>{
        if(phase!=='ready'||recording){
          reject(Error('当前状态无法开始录制'));
          return;
        }
        const format=pickRecorderMime();
        if(!format){
          reject(Error('当前浏览器不支持本地视频录制（MediaRecorder）。'));
          return;
        }
        recording=true;
        recordProgress=0;
        const wasPlaying=playing;
        const previewTime=currentTime;
        function restorePreview(){
          if(disposed)return;
          currentTime=previewTime;
          playing=wasPlaying;
          lastFrameMs=performance.now();
          publishState(renderFrameAt(currentTime,false));
        }
        playing=false;
        lastSnapStep=-1;

        const videoStream=canvas.captureStream(30);
        const tracks:MediaStreamTrack[]=[...videoStream.getVideoTracks()];
        if(settings.soundEffects){
          ensureAudio();
          if(audioDest)tracks.push(...audioDest.stream.getAudioTracks());
        }
        const stopStream=()=>{for(const track of videoStream.getTracks())track.stop()};
        const combined=new MediaStream(tracks);
        const chunks:BlobPart[]=[];
        const recorder=new MediaRecorder(combined,format.mime?{mimeType:format.mime,videoBitsPerSecond:settings.resolution==='1080p'?8_000_000:4_500_000}:undefined);
        activeRecorder=recorder;
        let cancelled=false;

        recorder.ondataavailable=e=>{if(e.data.size>0)chunks.push(e.data)};
        recorder.onerror=()=>{
          recording=false;
          activeRecorder=null;
          recordCancel=null;
          stopStream();
          restorePreview();
          reject(Error('视频录制过程中发生错误'));
        };
        recorder.onstop=()=>{
          recording=false;
          activeRecorder=null;
          recordCancel=null;
          recordProgress=cancelled?0:1;
          stopStream();
          restorePreview();
          if(cancelled){
            reject(Error('已取消视频导出'));
          }else{
            resolve({blob:new Blob(chunks,{type:format.mime||'video/webm'}),ext:format.ext});
          }
        };

        recordCancel=()=>{
          cancelled=true;
          if(recorder.state!=='inactive')recorder.stop();
          else stopStream();
        };

        const {total}=timing();
        currentTime=0;
        renderFrameAt(0,false);
        recorder.start(250);
        const startPerf=performance.now();

        const stepRecord=(now:number)=>{
          if(disposed||cancelled||!recording)return;
          const elapsed=(now-startPerf)/1000;
          currentTime=Math.min(total,elapsed);
          recordProgress=THREE.MathUtils.clamp(currentTime/total,0,1);
          const idx=renderFrameAt(currentTime,true);
          publishState(idx);
          if(elapsed>=total+.12){
            if(recorder.state!=='inactive')recorder.stop();
            return;
          }
          requestAnimationFrame(stepRecord);
        };
        requestAnimationFrame(stepRecord);
      });
    },
    dispose(){
      disposed=true;
      abortController.abort();
      cancelAnimationFrame(rafId);
      if(recordCancel)recordCancel();
      else if(activeRecorder&&activeRecorder.state!=='inactive')activeRecorder.stop();
      for(const item of loaded)disposeInstanceAsset(item.object);
      lineGeo.dispose();
      lineMat.dispose();
      coneGeo.dispose();
      coneMat.dispose();
      shadowFloor.geometry.dispose();
      (shadowFloor.material as THREE.Material).dispose();
      envTarget.dispose();
      if(audioCtx)void audioCtx.close().catch(()=>{});
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
