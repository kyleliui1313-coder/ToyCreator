import * as THREE from 'three';
import {portWorld,type Mate,type PartInstance} from '../assembly';
import {collisionShape,mergeCollisionGeometry,type CollisionShape} from '../collision';
import {portsForPart} from '../connection-catalog';
import {assemblySymmetry,type AssemblySymmetry} from '../assembly-symmetry';
import type {ProjectAssemblyStep} from './project-plan';

export type LoadedCollisionPart = {
  step:ProjectAssemblyStep;
  object:THREE.Group;
  finalPos:THREE.Vector3;
  finalQuat:THREE.Quaternion;
  cacheKey:string;
  /** Optional catalog / custom part name for handed-part symmetry detection (e.g. "D02 终传盒 RL/RR"). */
  partName?:string;
  /** Verified collision-free straight approach distance along `step.direction` (mm). */
  approachDist?:number;
  /** Optional 2-stage L-path intermediate offset from `finalPos` (when straight exit is blocked). */
  viaOffset?:THREE.Vector3;
  /** Optional 2-stage L-path outer approach direction (from outside to `viaOffset`). */
  outerDir?:THREE.Vector3;
  /** Optional 2-stage L-path outer segment distance (mm). */
  outerDist?:number;
  /** Whether this step has a 100% collision-free verified path. */
  collisionFree?:boolean;
};

type BoreZone = {
  /** World-space center of the mated female socket (or wheel hub) at rest. */
  center:THREE.Vector3;
  /** Unit axis of the mated bore. */
  axis:THREE.Vector3;
  /** Half axial depth of the mated socket (e.g. 4.0 mm for an 8 mm Technic beam). */
  halfDepth:number;
  /** Max radial distance from bore axis for legal shaft/snap-lip clearance (2.68 mm < 2.94-3.20 mm pin stop collar!). */
  allowRadius:number;
  /** True when this socket belongs to the moving part A (shifts by `offset`); false when on fixed part B. */
  onMover:boolean;
  /** True for flexible rubber tire-on-rim mounting. */
  flexible:boolean;
};

type MateEdge = {
  other:string;
  axis:THREE.Vector3;
  isAxial:boolean;
  /**
   * When set, this mate is ONE-WAY (e.g. a pin's center stop ring/collar,
   * a flanged/stopped axle, a stud, or a blind hole): during reverse disassembly
   * the owner part may ONLY separate from `other` along `+exitDir` (never `-exitDir`,
   * which would ram the collar/stop through the mated beam or socket bottom).
   */
  exitDir?:THREE.Vector3;
  /** Local bore cylinder of this specific mated joint (never exempts the rest of the mated part!). */
  boreZone?:BoreZone;
  depth:number;
};

type PreparedPart = {
  item:LoadedCollisionPart;
  id:string;
  shape:CollisionShape;
  matrix:THREE.Matrix4;
  bounds:THREE.Box3;
  center:THREE.Vector3;
  size:number;
  minDim:number;
  mates:MateEdge[];
};

const CARDINALS=[
  new THREE.Vector3(0,1,0),
  new THREE.Vector3(0,-1,0),
  new THREE.Vector3(1,0,0),
  new THREE.Vector3(-1,0,0),
  new THREE.Vector3(0,0,1),
  new THREE.Vector3(0,0,-1),
];

const AXIAL_KINDS=new Set([
  'pin','pin-hole','axle','axle-hole','rim','tire','bar','bar-hole','stud','stud-hole','hinge-plug','hinge-socket',
]);

/** Male connector kinds that always have a stop collar, flange, or backing body behind their port normal. */
const ONE_WAY_MALE_KINDS=new Set([
  'pin','stud','hinge-plug',
]);

/** Plain straight cross-axles with NO center collar or end stop (can slide through holes in both directions). */
const PLAIN_AXLE_IDS=new Set([
  '3704','32062','4519','3705','32073','3706','44294','3707','60485','3737','23948','3708','50451',
  'tcx-std-ax-2l','tcx-std-ax-6l','tcx-std-ax-12l','tcx-std-ax-14l',
]);

function isOneWayMalePort(partId:string,kind:string):boolean{
  if(ONE_WAY_MALE_KINDS.has(kind))return true;
  if(kind==='axle'){
    const baseId=partId.startsWith('mirror-x:')?partId.slice(9):partId;
    return !PLAIN_AXLE_IDS.has(baseId);
  }
  return false;
}

const SOCKET_KINDS=new Set([
  'pin-hole','axle-hole','bar-hole','stud-hole','hinge-socket',
]);

const UNIT_SCALE=new THREE.Vector3(1,1,1);
const ZERO_VEC=new THREE.Vector3();

// Reusable scratch objects for fast BVH solid-penetration checks
const tmpOverlap=new THREE.Box3();
const tmpSize=new THREE.Vector3();
const tmpEdge=new THREE.Line3();
const tmpNa=new THREE.Vector3();
const tmpNb=new THREE.Vector3();
const tmpInvA=new THREE.Matrix4();
const tmpBToA=new THREE.Matrix4();
const tmpMid=new THREE.Vector3();
const tmpRel=new THREE.Vector3();

export function localTriangles(object:THREE.Group){
  object.updateMatrixWorld(true);
  const parts:{geometry:THREE.BufferGeometry;matrix:THREE.Matrix4}[]=[];
  const invRoot=object.matrixWorld.clone().invert();
  object.traverse(node=>{
    if(!(node instanceof THREE.Mesh)||!node.geometry?.getAttribute('position'))return;
    const local=invRoot.clone().multiply(node.matrixWorld);
    parts.push({geometry:node.geometry,matrix:local});
  });
  if(!parts.length)return null;
  return mergeCollisionGeometry(parts);
}

function buildPartShape(object:THREE.Group){
  const merged=localTriangles(object);
  if(!merged)return null;
  const shape=collisionShape(merged);
  merged.dispose();
  return shape;
}

/**
 * Fast BVH solid-crossing test for swept assembly clearance.
 * Rejects face-to-face kissing within `tol` (e.g. adjacent 8 mm Technic beams)
 * while reliably catching any real blocking solid in ~0.02 ms.
 *
 * When `zones` is provided for a coaxially mated neighbor, we NEVER skip the whole neighbor:
 * only intersections strictly inside the mated port's local bore cylinder (`r <= 2.68 mm`,
 * `|axial| <= halfDepth + 0.65 mm`) are allowed. Stop collars (`r = 2.94-3.20 mm`) entering
 * the bore AND opposite lugs/walls of the same part (`|axial| > halfDepth + 0.65 mm`) are
 * always caught geometrically as hard collisions!
 */
function fastBlocks(
  shapeA:CollisionShape,matA:THREE.Matrix4,boxA:THREE.Box3,
  shapeB:CollisionShape,matB:THREE.Matrix4,boxB:THREE.Box3,
  tol=.35,
  zones?:BoreZone[],
  moveOffset?:THREE.Vector3,
  moveDist=0,
):boolean{
  tmpOverlap.copy(boxA).intersect(boxB);
  if(tmpOverlap.isEmpty())return false;
  tmpOverlap.getSize(tmpSize);
  if(Math.min(tmpSize.x,tmpSize.y,tmpSize.z)<=tol)return false;
  tmpInvA.copy(matA).invert();
  tmpBToA.multiplyMatrices(tmpInvA,matB);
  return shapeA.bvh.bvhcast(shapeB.bvh,tmpBToA,{
    intersectsTriangles:(ta,tb)=>{
      ta.getNormal(tmpNa);
      tb.getNormal(tmpNb);
      if(Math.abs(tmpNa.dot(tmpNb))>.999)return false;
      if(!ta.intersectsTriangle(tb,tmpEdge))return false;
      if(tmpEdge.distance()<=tol)return false;
      if(!zones||!zones.length)return true;
      // Check whether this crossing lies strictly inside an authorized local bore cylinder
      tmpEdge.getCenter(tmpMid).applyMatrix4(matA);
      for(let i=0;i<zones.length;i++){
        const z=zones[i];
        tmpRel.copy(tmpMid).sub(z.center);
        if(z.onMover&&moveOffset)tmpRel.sub(moveOffset);
        const ax=Math.abs(tmpRel.dot(z.axis));
        if(ax>z.halfDepth+.65)continue;
        const r2=Math.max(0,tmpRel.lengthSq()-ax*ax);
        if(z.flexible){
          if(r2<=z.allowRadius*z.allowRadius)return false;
          continue;
        }
        if(r2<=z.allowRadius*z.allowRadius)return false;
        // Allow collar's outer edge grazing the counterbore entrance face ONLY at d <= 1.3 mm while departing
        if(moveDist<=1.3&&ax>=z.halfDepth-.35&&r2<=3.32*3.32)return false;
      }
      return true;
    },
  });
}

function projRange(box:THREE.Box3,dir:THREE.Vector3):[number,number]{
  const dx=dir.x,dy=dir.y,dz=dir.z;
  const minX=dx>=0?box.min.x:box.max.x, maxX=dx>=0?box.max.x:box.min.x;
  const minY=dy>=0?box.min.y:box.max.y, maxY=dy>=0?box.max.y:box.min.y;
  const minZ=dz>=0?box.min.z:box.max.z, maxZ=dz>=0?box.max.z:box.min.z;
  return [minX*dx+minY*dy+minZ*dz, maxX*dx+maxY*dy+maxZ*dz];
}

function exitDistance(partBox:THREE.Box3,assemblyBox:THREE.Box3,dir:THREE.Vector3){
  const [pMin]=projRange(partBox,dir);
  const [,aMax]=projRange(assemblyBox,dir);
  return Math.max(14,aMax-pMin+6);
}

const globalShapeCache=new Map<string,CollisionShape|null>();
const MAX_CACHED_SHAPES=220;

function cachedPartShape(cacheKey:string,object:THREE.Group){
  if(globalShapeCache.has(cacheKey))return globalShapeCache.get(cacheKey)!;
  const shape=buildPartShape(object);
  if(globalShapeCache.size>=MAX_CACHED_SHAPES){
    const oldest=globalShapeCache.keys().next().value;
    if(oldest!==undefined){
      globalShapeCache.get(oldest)?.geometry.dispose();
      globalShapeCache.delete(oldest);
    }
  }
  globalShapeCache.set(cacheKey,shape);
  return shape;
}

function yieldToBrowser():Promise<void>{
  return new Promise(resolve=>setTimeout(resolve,0));
}

function buildMateEdges(
  items:LoadedCollisionPart[],
  connections:Pick<Mate,'a'|'b'>[],
):Map<string,MateEdge[]>{
  const instById=new Map<string,PartInstance>(items.map(i=>[i.step.instance.id,i.step.instance]));
  const map=new Map<string,MateEdge[]>(items.map(i=>[i.step.instance.id,[]]));

  for(const m of connections){
    const a=instById.get(m.a.instanceId),b=instById.get(m.b.instanceId);
    if(!a||!b||a===b)continue;
    const pa=portsForPart(a.partId).find(p=>p.id===m.a.portId);
    const pb=portsForPart(b.partId).find(p=>p.id===m.b.portId);
    let axis=new THREE.Vector3(0,1,0);
    let isAxial=false;
    let depth=8;
    let exitA:THREE.Vector3|undefined;
    let exitB:THREE.Vector3|undefined;
    let boreA:BoreZone|undefined;
    let boreB:BoreZone|undefined;
    if(pa&&pb){
      const wA=portWorld(pa,a),wB=portWorld(pb,b);
      const nA=wA.normal.clone().normalize();
      const nB=wB.normal.clone().normalize();
      axis=nA;
      isAxial=AXIAL_KINDS.has(pa.kind)||AXIAL_KINDS.has(pb.kind);
      depth=Math.max(pa.depth??8,pb.depth??8);

      // Male port normal points OUTWARD from its collar/body toward the mated socket:
      //  - to pull male A out without ramming collar through B: A moves in -nA, B moves in +nA.
      if(isOneWayMalePort(a.partId,pa.kind)){
        exitA=nA.clone().negate();
        exitB=nA.clone();
      }else if(isOneWayMalePort(b.partId,pb.kind)){
        exitB=nB.clone().negate();
        exitA=nB.clone();
      }
      // Blind socket normal points OUT of the open mouth:
      //  - to pull mated part B out of blind socket A: B moves in +nA, A moves in -nA.
      if(pa.blind&&!exitB){
        exitB=nA.clone();
        exitA=nA.clone().negate();
      }else if(pb.blind&&!exitA){
        exitA=nB.clone();
        exitB=nB.clone().negate();
      }

      // Build exact local bore zone for this mated joint (so shaft slides through its own hole,
      // while stop collars & other lugs of the same part remain 100% solid blockers!).
      if(pa.kind==='rim'||pa.kind==='tire'||pb.kind==='rim'||pb.kind==='tire'){
        const rimOnA=pa.kind==='rim';
        const c=rimOnA?wA.position.clone():wB.position.clone();
        boreA={center:c,axis:nA.clone(),halfDepth:16,allowRadius:32,onMover:rimOnA,flexible:true};
        boreB={center:c.clone(),axis:nA.clone(),halfDepth:16,allowRadius:32,onMover:!rimOnA,flexible:true};
      }else if(isAxial){
        const socketOnA=SOCKET_KINDS.has(pa.kind);
        const socketOnB=SOCKET_KINDS.has(pb.kind);
        const sockPort=socketOnA?pa:socketOnB?pb:pa;
        const sockCenter=(socketOnA?wA:socketOnB?wB:wA).position.clone();
        const halfDepth=Math.max(2,(sockPort.depth??8)*.5);
        // 2.68 mm allows standard pin shaft (2.4 mm) + snap lip (2.57 mm) inside 2.45 mm bore,
        // while strictly blocking center stop collars (2.94-3.20 mm) and solid walls!
        const allowRadius=2.68;
        boreA={center:sockCenter,axis:nA.clone(),halfDepth,allowRadius,onMover:socketOnA,flexible:false};
        boreB={center:sockCenter.clone(),axis:nA.clone(),halfDepth,allowRadius,onMover:!socketOnA,flexible:false};
      }
    }
    map.get(a.id)?.push({other:b.id,axis,isAxial,exitDir:exitA,boreZone:boreA,depth});
    map.get(b.id)?.push({other:a.id,axis:axis.clone().negate(),isAxial,exitDir:exitB,boreZone:boreB,depth});
  }
  return map;
}

function prepareOne(item:LoadedCollisionPart,mateMap:Map<string,MateEdge[]>):PreparedPart|null{
  const shape=cachedPartShape(item.cacheKey,item.object);
  if(!shape)return null;
  const matrix=new THREE.Matrix4().compose(item.finalPos,item.finalQuat,UNIT_SCALE);
  const bounds=shape.bounds.clone().applyMatrix4(matrix);
  const center=bounds.getCenter(new THREE.Vector3());
  const sz=bounds.getSize(new THREE.Vector3());
  const size=Math.max(2,sz.length());
  const minDim=Math.max(2,Math.min(sz.x,sz.y,sz.z));
  return {
    item,
    id:item.step.instance.id,
    shape,
    matrix,
    bounds,
    center,
    size,
    minDim,
    mates:mateMap.get(item.step.instance.id)??[],
  };
}

/**
 * Connectivity penalty for removing `node` from `remIds`:
 *  0 = leaf or keeps remaining graph connected (zero floating parts!)
 *  1 = detaches exactly 1 single isolated degree-0 part (e.g. removing the last pin of a cover, which peels next!)
 *  1.5 = detaches 2+ single isolated degree-0 parts
 *  2 = splits remaining graph into 2+ multi-part floating subassemblies
 */
function connectivityPenalty(node:PreparedPart,remIds:Set<string>,byId:Map<string,PreparedPart>):number{
  const nbrs:string[]=[];
  for(const m of node.mates){
    if(remIds.has(m.other)&&!nbrs.includes(m.other))nbrs.push(m.other);
  }
  if(nbrs.length<=1)return 0;
  const seen=new Set<string>([nbrs[0]]);
  const queue=[nbrs[0]];
  for(let qi=0;qi<queue.length;qi++){
    const cur=byId.get(queue[qi]);
    if(!cur)continue;
    for(const m of cur.mates){
      if(m.other===node.id||!remIds.has(m.other)||seen.has(m.other))continue;
      seen.add(m.other);
      queue.push(m.other);
    }
  }
  let detachedSingles=0;
  for(const n of nbrs){
    if(seen.has(n))continue;
    const u=byId.get(n);
    if(!u)continue;
    let hasOtherMate=false;
    for(const m of u.mates){
      if(m.other!==node.id&&remIds.has(m.other)){hasOtherMate=true;break;}
    }
    if(hasOtherMate)return 2;
    detachedSingles++;
  }
  if(detachedSingles===0)return 0;
  // Also check whether nbrs[0] itself became isolated (only when detachedSingles > 0 and seen.size === 1)
  if(seen.size===1){
    const u0=byId.get(nbrs[0]);
    if(u0){
      let hasOther=false;
      for(const m of u0.mates){
        if(m.other!==node.id&&remIds.has(m.other)){hasOther=true;break;}
      }
      if(!hasOther)detachedSingles++;
    }
  }
  return detachedSingles===1?1:1.5;
}

function legalDirsFor(part:PreparedPart,remIds:Set<string>):{isolated:boolean;locked:boolean;dirs:THREE.Vector3[]}{
  let hasActive=false;
  const axialAxes:THREE.Vector3[]=[];
  const requiredOneWay:THREE.Vector3[]=[];
  for(const m of part.mates){
    if(!remIds.has(m.other))continue;
    hasActive=true;
    if(!m.isAxial)continue;
    if(!axialAxes.some(ax=>Math.abs(ax.dot(m.axis))>.96))axialAxes.push(m.axis);
    if(m.exitDir)requiredOneWay.push(m.exitDir);
  }
  if(!hasActive)return {isolated:true,locked:false,dirs:CARDINALS};
  // Mated along 2+ non-parallel axial axes -> mechanically locked until blocking mates come off first!
  if(axialAxes.length>=2)return {isolated:false,locked:true,dirs:[]};
  if(axialAxes.length===1){
    const candidates=[axialAxes[0].clone(),axialAxes[0].clone().negate()];
    if(requiredOneWay.length){
      // Enforce ALL one-way collar / stop-ring / blind-hole constraints!
      // e.g. a 2780/6558 pin mated on both sides of its center ring has opposite exitDirs -> [] -> locked!
      const valid=candidates.filter(d=>requiredOneWay.every(req=>d.dot(req)>.96));
      if(!valid.length)return {isolated:false,locked:true,dirs:[]};
      return {isolated:false,locked:false,dirs:valid};
    }
    return {isolated:false,locked:false,dirs:candidates};
  }
  return {isolated:false,locked:false,dirs:CARDINALS};
}

type SweepResult = {
  hits:number;
  /** First collision-free distance >= preferredDist, or full dist if clear. */
  safeStartDist:number;
  /** Distance of the first blocker hit (Infinity if hits === 0). */
  firstHitD:number;
};

function checkSegment(
  part:PreparedPart,
  startOffset:THREE.Vector3,
  dir:THREE.Vector3,
  dist:number,
  preferredDist:number,
  others:PreparedPart[],
  coaxialZones:Map<string,BoreZone[]>|null,
  stopAtHits:number,
  translation:THREE.Matrix4,
  movedMatrix:THREE.Matrix4,
  tmpOff:THREE.Vector3,
  movedBox:THREE.Box3,
):SweepResult{
  const startBox=part.bounds.clone().translate(startOffset);
  const endBox=startBox.clone().translate(tmpOff.copy(dir).multiplyScalar(dist));
  const sweepBox=startBox.clone().union(endBox);
  const segBlockers:PreparedPart[]=[];
  for(const o of others){
    if(sweepBox.intersectsBox(o.bounds))segBlockers.push(o);
  }
  if(!segBlockers.length){
    return {hits:0,safeStartDist:Math.min(dist,preferredDist),firstHitD:Infinity};
  }

  // Fine dynamic sweep step (1.5-2.8 mm, scaled to part's thinnest axis) starting at 0.9 mm
  // so thin 1.5-2.5 mm housing walls, stop collars, and opposite lugs can NEVER be jumped over!
  const stepSize=Math.max(1.5,Math.min(2.8,part.minDim*.45));
  let hits=0;
  let firstHitD=Infinity;
  const hitSet=new Set<PreparedPart>();
  let safeStartDist=Math.min(dist,preferredDist);
  let startClear=false;

  // Precompute for each coaxially-mated neighbor whether it is a simple single-layer bore
  // (no opposite lug/wall further along `dir`) so we check its bore interior at 2 samples
  // (catching any collar/flange geometrically) without re-scanning all triangles 15 times!
  const simpleZoneEnd=new Map<string,number>();
  if(coaxialZones){
    const [pMin]=projRange(part.bounds,dir);
    for(const [oid,zones] of coaxialZones){
      const o=segBlockers.find(x=>x.id===oid);
      if(!o)continue;
      const [,oMax]=projRange(o.bounds,dir);
      let maxZEnd=-Infinity;
      let minZStart=Infinity;
      let hasMoverZone=false;
      for(const z of zones){
        if(z.onMover)hasMoverZone=true;
        const cProj=z.center.dot(dir);
        if(cProj+z.halfDepth+1.5>maxZEnd)maxZEnd=cProj+z.halfDepth+1.5;
        if(cProj-z.halfDepth-1.5<minZStart)minZStart=cProj-z.halfDepth-1.5;
      }
      if(!hasMoverZone&&oMax<=maxZEnd){
        simpleZoneEnd.set(oid,maxZEnd-pMin);
      }else if(hasMoverZone&&pMin>=minZStart&&oMax<=maxZEnd+10){
        simpleZoneEnd.set(oid,maxZEnd-pMin);
      }
    }
  }

  for(let d=.9;d<=dist+.1;d+=stepSize){
    const clampedD=Math.min(d,dist);
    tmpOff.copy(startOffset).addScaledVector(dir,clampedD);
    translation.makeTranslation(tmpOff.x,tmpOff.y,tmpOff.z);
    movedMatrix.multiplyMatrices(translation,part.matrix);
    movedBox.copy(part.bounds).translate(tmpOff);

    let overlapsAnyAtD=false;
    for(const o of segBlockers){
      if(!movedBox.intersectsBox(o.bounds))continue;
      const zones=coaxialZones?.get(o.id);
      if(zones){
        // Still overlapping mated part's bounds at this d -> don't spawn inside socket
        overlapsAnyAtD=true;
        // For a single-layer bore with NO geometry beyond the bore along `dir`,
        // only test bore-interior collar clearance at the first 2 bore steps (d <= 6.2 mm)
        if(simpleZoneEnd.has(o.id)&&clampedD>6.2)continue;
      }
      if(hitSet.has(o))continue;
      if(fastBlocks(part.shape,movedMatrix,movedBox,o.shape,o.matrix,o.bounds,.35,zones,tmpOff,clampedD)){
        hitSet.add(o);
        hits++;
        if(firstHitD===Infinity)firstHitD=clampedD;
        if(hits>=stopAtHits)return {hits,safeStartDist:dist,firstHitD};
      }
    }
    if(!startClear&&clampedD>=preferredDist&&!overlapsAnyAtD){
      safeStartDist=clampedD;
      startClear=true;
    }
  }
  if(!startClear)safeStartDist=dist;
  return {hits,safeStartDist,firstHitD};
}

type PeelPick = {
  part:PreparedPart;
  dir:THREE.Vector3;
  approachDist:number;
  viaOffset?:THREE.Vector3;
  outerDir?:THREE.Vector3;
  outerDist?:number;
  hits:number;
  nonMateHits:number;
  dist2:number;
  dogleg:boolean;
  pen:number;
  locked:boolean;
};

type PeelGuide = {
  symmetry?:AssemblySymmetry;
  /** LIFO stack of remaining mirror partners whose counterpart was just peeled. */
  pendingPartners:string[];
  /** World center of the most recently peeled part (projected along non-mirror axes for locality). */
  anchor?:THREE.Vector3;
  /** Remaining neighbors of the most recently peeled part (or symmetric pair) to finish local subassemblies. */
  recentNeighbors:Set<string>;
  /** Remaining host part IDs shared by the most recently peeled fastener (for clustering nuts/pins). */
  recentHostIds:Set<string>;
  /** PartId of the most recently peeled part. */
  recentPartId?:string;
};

function detectSymmetry(items:LoadedCollisionPart[]):AssemblySymmetry|undefined{
  let names:Map<string,string>|undefined;
  for(const item of items){
    if(!item.partName)continue;
    names??=new Map();
    names.set(item.step.instance.partId,item.partName);
  }
  return assemblySymmetry(items.map(it=>it.step.instance),names);
}

function createPeelGuide(symmetry?:AssemblySymmetry):PeelGuide{
  return {symmetry,pendingPartners:[],recentNeighbors:new Set(),recentHostIds:new Set()};
}

function updatePeelGuide(guide:PeelGuide,chosen:PreparedPart,remIds:Set<string>){
  const idx=guide.pendingPartners.indexOf(chosen.id);
  const wasPending=idx>=0;
  if(wasPending)guide.pendingPartners.splice(idx,1);
  // Prune any already-removed entries
  for(let i=guide.pendingPartners.length-1;i>=0;i--){
    if(!remIds.has(guide.pendingPartners[i]))guide.pendingPartners.splice(i,1);
  }
  const partner=guide.symmetry?.partner.get(chosen.id);
  if(partner&&remIds.has(partner)){
    const existing=guide.pendingPartners.indexOf(partner);
    if(existing>=0)guide.pendingPartners.splice(existing,1);
    guide.pendingPartners.push(partner);
  }
  guide.anchor=chosen.center.clone();
  // When completing a symmetric pair, keep both sides' neighbors warm so the next step stays in the same zone.
  if(!wasPending){
    guide.recentNeighbors.clear();
    guide.recentHostIds.clear();
  }
  let activeMates=0;
  for(const m of chosen.mates){
    if(!remIds.has(m.other))continue;
    activeMates++;
    guide.recentNeighbors.add(m.other);
  }
  if(activeMates<=2&&chosen.size<28){
    for(const m of chosen.mates){
      if(remIds.has(m.other))guide.recentHostIds.add(m.other);
    }
  }
  guide.recentPartId=chosen.item.step.instance.partId;
}

function zoneDistance(a:THREE.Vector3,b:THREE.Vector3,symmetry?:AssemblySymmetry):number{
  if(!symmetry)return a.distanceTo(b);
  // Ignore lateral reflection across the mirror plane so Left/Right work at the same longitudinal station feels local.
  const longAxis=symmetry.axis===2?'x':'z';
  const dLong=a[longAxis]-b[longAxis];
  const dY=(a.y-b.y)*1.15;
  return Math.hypot(dLong,dY);
}

function peelStep(
  remaining:Set<PreparedPart>,
  remIds:Set<string>,
  byId:Map<string,PreparedPart>,
  translation:THREE.Matrix4,
  movedMatrix:THREE.Matrix4,
  only?:PreparedPart,
  guide?:PeelGuide,
):PeelPick{
  const assemblyBox=new THREE.Box3();
  const remArr:PreparedPart[]=[];
  for(const p of remaining){
    assemblyBox.union(p.bounds);
    remArr.push(p);
  }
  const assemblyCenter=assemblyBox.getCenter(new THREE.Vector3());
  const sym=guide?.symmetry;
  const anchor=guide?.anchor;
  const pendingLen=guide?.pendingPartners.length??0;

  // Pre-classify legal directions & locality/symmetry priority (connectivity penalty computed lazily!)
  const candidates=(only?[only]:remArr).map(part=>{
    const leg=legalDirsFor(part,remIds);
    let deg=0;
    let sharesHost=false;
    for(const m of part.mates){
      if(!remIds.has(m.other))continue;
      deg++;
      if(guide&&guide.recentHostIds.has(m.other))sharesHost=true;
    }
    const dist2=part.center.distanceToSquared(assemblyCenter);
    const pIdx=pendingLen?guide!.pendingPartners.indexOf(part.id):-1;
    // LIFO rank: 0 = mirror partner of the part just peeled, 1 = next most recent pending partner, etc.
    const partnerRank=pIdx>=0?pendingLen-1-pIdx:Infinity;
    const sameFastener=!!(guide&&guide.recentPartId===part.item.step.instance.partId&&sharesHost&&deg<=2);
    const touchesRecent=!!(guide&&guide.recentNeighbors.has(part.id));
    // Prefer peeling +side first during disassembly so assembly consistently installs -side (Left) then +side (Right).
    const sideCoord=sym?part.center.getComponent(sym.axis)-sym.plane:0;
    const hasPartner=!!(sym&&sym.partner.has(part.id)&&remIds.has(sym.partner.get(part.id)!));
    const sideBias=hasPartner?(sideCoord>=0?-2:2):0;
    let priority=0;
    if(anchor){
      const zDist=zoneDistance(part.center,anchor,sym);
      const outerPull=Math.sqrt(dist2)*.08;
      priority=zDist+deg*22-(sameFastener?42:0)-(touchesRecent?24:0)-outerPull+sideBias;
    }else{
      priority=deg*1000-Math.sqrt(dist2)+sideBias;
    }
    return {part,isolated:leg.isolated,locked:leg.locked,dirs:leg.dirs,deg,dist2,partnerRank,priority,pen:-2};
  }).sort((a,b)=>{
    if(a.isolated!==b.isolated)return a.isolated?-1:1;
    if(a.locked!==b.locked)return a.locked?1:-1;
    if(a.partnerRank!==b.partnerRank)return a.partnerRank-b.partnerRank;
    if(a.priority!==b.priority)return a.priority-b.priority;
    if(a.deg!==b.deg)return a.deg-b.deg;
    return b.dist2-a.dist2;
  });

  const tmpOff=new THREE.Vector3();
  const movedBox=new THREE.Box3();
  let best:PeelPick|null=null;
  let lockedTested=0;
  let doglegAttempts=0;

  for(const c of candidates){
    // Early exit: once we have a 100% clean, non-locked, non-dogleg, connectivity-preserving pick
    if(best&&best.hits===0&&!best.dogleg&&!best.locked&&best.pen<=0)break;
    if(best&&best.hits===0&&!best.dogleg&&!best.locked&&c.locked)break;
    // Cap locked-core fallback work so genuinely interlocked assemblies stay fast (< 3s)
    if(c.locked){
      if(best&&best.hits===0&&!best.locked)break;
      if(lockedTested>=36&&best&&best.nonMateHits===0)break;
      if(lockedTested>=48&&best)break;
      lockedTested++;
    }

    const rawPen=c.isolated?-1:(c.pen===-2?(c.pen=connectivityPenalty(c.part,remIds,byId)):c.pen);
    // Allow mirrored subassemblies to separate during reverse planning.
    // The partner still has to pass the same lock and collision checks.
    const pen=(guide?.symmetry&&rawPen>0&&c.partnerRank===0&&!c.locked)?0:rawPen;
    if(best&&best.hits===0&&!best.dogleg&&!best.locked&&pen>best.pen)continue;

    const rawDirs=c.dirs.length?c.dirs:CARDINALS;
    // Always test the nearest exterior direction first so parts enter from outside rather than across the car
    const dirs=rawDirs.length>1
      ?[...rawDirs].sort((a,b)=>exitDistance(c.part.bounds,assemblyBox,a)-exitDistance(c.part.bounds,assemblyBox,b))
      :rawDirs;
    const others=remArr.filter(o=>o!==c.part);
    const preferredDist=Math.max(c.part.item.step.travel*2.4,c.part.size*.95,16);

    for(const dir of dirs){
      const coaxialZones=new Map<string,BoreZone[]>();
      let maxDisengage=10;
      for(const m of c.part.mates){
        if(!remIds.has(m.other))continue;
        const aligns=m.exitDir
          ? m.exitDir.dot(dir)>.96
          : (m.isAxial&&Math.abs(m.axis.dot(dir))>.96);
        if(aligns&&m.boreZone){
          let list=coaxialZones.get(m.other);
          if(!list){list=[];coaxialZones.set(m.other,list);}
          list.push(m.boreZone);
          const otherObj=byId.get(m.other);
          if(otherObj){
            const [cMin]=projRange(c.part.bounds,dir);
            const [,oMax]=projRange(otherObj.bounds,dir);
            maxDisengage=Math.max(maxDisengage,oMax-cMin+2);
          }
        }
      }

      const dist=exitDistance(c.part.bounds,assemblyBox,dir);
      const stopLimit=best&&best.hits>0?best.hits:1;
      const straight=checkSegment(
        c.part,ZERO_VEC,dir,dist,preferredDist,others,coaxialZones.size?coaxialZones:null,
        best&&best.hits===0?1:Math.max(2,stopLimit+1),
        translation,movedMatrix,tmpOff,movedBox,
      );

      if(straight.hits===0){
        const pick:PeelPick={
          part:c.part,dir,approachDist:straight.safeStartDist,
          hits:0,nonMateHits:0,dist2:c.dist2,dogleg:false,pen,locked:c.locked,
        };
        if(!best||best.hits>0||best.dogleg||best.locked>pick.locked||pick.pen<best.pen){
          best=pick;
        }
        if(best.pen<=0&&!best.locked)break;
        continue;
      }

      // If straight path is blocked downstream on an unlocked part, check 2-stage L-path
      // (axially disengage, then turn out cleanly around the downstream obstacle!)
      if(!c.locked&&(!best||best.hits>0)&&doglegAttempts<18&&straight.firstHitD>maxDisengage){
        doglegAttempts++;
        const turnDists=[Math.min(maxDisengage,dist)];
        const farClear=Math.min(dist,straight.firstHitD-Math.max(2.5,c.part.minDim*.5));
        if(farClear>turnDists[0]+6)turnDists.push(farClear);
        let foundDogleg=false;
        for(const axialDist of turnDists){
          const viaOffset=dir.clone().multiplyScalar(axialDist);
          const shiftedBounds=c.part.bounds.clone().translate(viaOffset);
          for(const dir2 of CARDINALS){
            if(Math.abs(dir2.dot(dir))>.9)continue;
            const dist2=exitDistance(shiftedBounds,assemblyBox,dir2);
            const res2=checkSegment(
              c.part,viaOffset,dir2,dist2,Math.max(14,c.part.size*.75),others,null,1,
              translation,movedMatrix,tmpOff,movedBox,
            );
            if(res2.hits===0){
              const pick:PeelPick={
                part:c.part,dir,approachDist:axialDist,
                viaOffset,outerDir:dir2.clone(),outerDist:res2.safeStartDist,
                hits:0,nonMateHits:0,dist2:c.dist2,dogleg:true,pen,locked:false,
              };
              if(!best||best.hits>0||pick.pen<best.pen)best=pick;
              foundDogleg=true;
              break;
            }
          }
          if(foundDogleg)break;
        }
      }

      // Fallback tracking if every candidate is physically blocked:
      // For locked deadlocks (e.g. a rigid U-shell trapped by opposing 2780 pins), prefer peeling
      // an outer part whose exit path has ZERO non-mated solid hits (so the shell lifts cleanly off
      // its pins and immediately unlocks the rest of the assembly without cascading pass-throughs!).
      let nonMateHits=straight.hits;
      let fallbackDist=Math.min(dist,preferredDist);
      if(c.locked&&(!best||best.hits>0)){
        const allMates=new Set<string>();
        for(const m of c.part.mates)if(remIds.has(m.other))allMates.add(m.other);
        const nonMateOthers=others.filter(o=>!allMates.has(o.id));
        const nmRes=checkSegment(
          c.part,ZERO_VEC,dir,dist,preferredDist,nonMateOthers,null,
          best?Math.max(1,best.nonMateHits+1):2,
          translation,movedMatrix,tmpOff,movedBox,
        );
        nonMateHits=nmRes.hits;
        if(nmRes.hits===0)fallbackDist=nmRes.safeStartDist;
      }
      const betterFallback=!best
        ||(best.hits>0&&(
          nonMateHits<best.nonMateHits
          ||(nonMateHits===best.nonMateHits&&(
            straight.hits<best.hits
            ||(straight.hits===best.hits&&(
              c.dist2>best.dist2
              ||(c.dist2===best.dist2&&pen<best.pen)
            ))
          ))
        ));
      if(betterFallback){
        best={
          part:c.part,dir,approachDist:fallbackDist,
          hits:straight.hits,nonMateHits,dist2:c.dist2,dogleg:false,pen,locked:c.locked,
        };
      }
    }
  }

  const chosen=best??{
    part:candidates[0].part,
    dir:candidates[0].part.item.step.direction.clone().normalize(),
    approachDist:Math.max(candidates[0].part.item.step.travel*2.4,candidates[0].part.size*.95,16),
    hits:1,nonMateHits:1,dist2:candidates[0].dist2,dogleg:false,pen:0,locked:candidates[0].locked,
  };
  remaining.delete(chosen.part);
  remIds.delete(chosen.part.id);
  return chosen;
}

// A part moved earlier has fewer obstacles. Each overtaken part may now have
// a new obstacle or mate, so recheck its path before committing any changes.
function* advancePart(order:PreparedPart[],from:number,to:number,byId:Map<string,PreparedPart>){
  if(from===to)return true;
  const added=order[from];
  if(!added.item.collisionFree)return false;
  const picks:PeelPick[]=[];
  for(let k=to;k<from;k++){
    const part=order[k],item=part.item;
    if(!item.collisionFree)return false;
    const bend=item.viaOffset??item.step.direction.clone().multiplyScalar(item.approachDist!);
    const sweep=part.bounds.clone().union(part.bounds.clone().translate(bend));
    if(item.outerDir)sweep.union(part.bounds.clone().translate(bend).translate(item.outerDir.clone().multiplyScalar(item.outerDist!)));
    if(!sweep.intersectsBox(added.bounds)&&!part.mates.some(m=>m.other===added.id))continue;

    const prefix=new Set([...order.slice(0,k+1),added]);
    const ids=new Set([...prefix].map(p=>p.id));
    if(legalDirsFor(part,ids).locked)return false;
    yield;
    const pick=peelStep(prefix,ids,byId,new THREE.Matrix4(),new THREE.Matrix4(),part);
    if(pick.locked||pick.hits)return false;
    picks.push(pick);
  }
  picks.forEach(applyPickToItem);
  order.splice(from,1);
  order.splice(to,0,added);
  return true;
}

// Swap only independent operations. The original path still clears all of
// its old neighbors, so only the newly installed obstacle needs testing.
function independent(moving:PreparedPart,obstacle:PreparedPart){
  if(!moving.item.collisionFree||!obstacle.item.collisionFree||
    moving.mates.some(m=>m.other===obstacle.id))return false;
  const {step,approachDist,viaOffset,outerDir,outerDist}=moving.item;
  const clear=(start:THREE.Vector3,dir:THREE.Vector3,dist:number)=>
    !checkSegment(moving,start,dir,dist,dist,[obstacle],null,1,
      new THREE.Matrix4(),new THREE.Matrix4(),new THREE.Vector3(),new THREE.Box3()).hits;
  // Keep the route open all the way to the exterior, including behind the
  // animation's start point. The inner leg of a bent route ends at the bend.
  if(viaOffset){
    const shifted=moving.bounds.clone().translate(viaOffset);
    return clear(ZERO_VEC,step.direction,approachDist!)&&
      clear(viaOffset,outerDir!,Math.max(outerDist!,exitDistance(shifted,obstacle.bounds,outerDir!)));
  }
  return clear(ZERO_VEC,step.direction,Math.max(approachDist!,exitDistance(moving.bounds,obstacle.bounds,step.direction)));
}

// Swapping independent parts cannot change their installed supports or block
// a checked path. Never put another step between a held part and its fastener.
function* pairIndependent(order:PreparedPart[],symmetry:AssemblySymmetry,byId:Map<string,PreparedPart>,
  held:Set<string>,fasteners:Set<string>,eligible?:Set<string>){
  for(let i=0;i<order.length-1;i++){
    const first=order[i],mirror=symmetry.partner.get(first.id);
    if(!mirror||eligible&&(!eligible.has(first.id)||!eligible.has(mirror)))continue;
    const other=byId.get(mirror)!;
    const from=order.indexOf(other,i+1);
    if(from<=i+1)continue;
    const crossed=order.slice(i+1,from);
    yield;
    if(!held.has(first.id)&&!held.has(mirror)&&!fasteners.has(mirror)&&crossed.every(p=>independent(p,other))){
      order.splice(from,1);
      order.splice(i+1,0,other);
    }else if(!held.has(first.id)&&!fasteners.has(first.id)&&!fasteners.has(mirror)&&crossed.every(p=>independent(first,p))){
      order.splice(i,1);
      order.splice(from-1,0,first);
      i--;
    }
  }
}

// Only reorder inside a disconnected interval. When its last fastener goes
// in, the installed set is identical to the original collision-checked plan.
function* connectSoon(ordered:LoadedCollisionPart[],byId:Map<string,PreparedPart>,symmetry?:AssemblySymmetry){
  const order=ordered.map(it=>byId.get(it.step.instance.id)!);
  const groups=new Map<string,Set<string>>();
  function adjacent(p:PreparedPart){
    const links=new Set<Set<string>>();
    for(const mate of p.mates){
      const group=groups.get(mate.other);
      if(group)links.add(group);
    }
    return links;
  }
  function install(p:PreparedPart){
    const links=adjacent(p);
    const merged=links.values().next().value??new Set<string>();
    for(const group of links){
      if(group===merged)continue;
      for(const id of group){merged.add(id);groups.set(id,merged);}
    }
    merged.add(p.id);
    groups.set(p.id,merged);
  }

  // Precompute boundaries in one pass. Never invent a join for independent models.
  const ends:number[]=[];
  for(let i=0;i<order.length;i++){
    install(order[i]);
    if(groups.get(order[0].id)!.size===i+1)ends.push(i);
  }
  groups.clear();
  let i=0;
  for(const end of ends){
    for(;i<=end;i++){
      const main=groups.get(order[0].id);
      if(main&&i<end){
        const pending=main.size<i;
        const first=order[i];
        let paired=false;
        if(!pending&&!adjacent(first).size){
          // Prefer fastening directly to the body. If the collar or shaft
          // requires the loose part first, put the fastener immediately after it.
          for(let j=i+1;j<=end;j++){
            if(!order[j].mates.some(m=>m.other===first.id)||!adjacent(order[j]).size)continue;
            if((yield* advancePart(order,j,i,byId))||(yield* advancePart(order,j,i+1,byId))){
              paired=true;
              break;
            }
          }
        }
    // Keep symmetry pairing & locality when picking among candidate joins inside a disconnected interval.
    const prevPart=i>0?order[i-1]:undefined;
    const prevPartner=prevPart?symmetry?.partner.get(prevPart.id):undefined;
    if(!paired&&(pending||!adjacent(first).size)){
      // Join multiple groups first, then continue the current subassembly, preferring mirror partner & local parts.
      const choices=order.slice(i,end+1).map((p,n)=>{
        const links=adjacent(p);
        const baseScore=links.size*2-(pending&&links.has(main)?1:0);
        const partnerBonus=prevPartner===p.id?0.5:0;
        const nearBonus=prevPart?-zoneDistance(p.center,prevPart.center,symmetry)*1e-4:0;
        return {index:i+n,score:baseScore,tie:partnerBonus+nearBonus};
      }).sort((a,b)=>(b.score-a.score)||(b.tie-a.tie));
      for(const {index,score} of choices){
        if(!score||index===i)break;
        yield;
        if(yield* advancePart(order,index,i,byId))break;
      }
    }
      }
      install(order[i]);
    }
  }
  if(symmetry){
    // Freeze preassembly and hold/fasten sequences. A mirrored operation can
    // move forward only when its own support is already on the bench.
    groups.clear();
    const singles=new Set<string>();
    for(const [index,p] of order.entries()){
      const connected=index>0&&groups.get(order[0].id)!.size===index;
      install(p);
      if(connected&&groups.get(order[0].id)!.size===index+1)singles.add(p.id);
    }
    // A loose part and its immediate fastening operation remain a unit.
    const held=new Set<string>(),fasteners=new Set<string>();
    const installed=new Set<string>();
    for(const [i,p] of order.entries()){
      const next=order[i+1];
      if(i&&next&&!p.mates.some(m=>installed.has(m.other))&&
        next.mates.some(m=>m.other===p.id)&&next.mates.some(m=>installed.has(m.other))){
        held.add(p.id);
        fasteners.add(next.id);
      }
      installed.add(p.id);
    }
    yield* pairIndependent(order,symmetry,byId,held,fasteners,singles);
    // Second pass: pair symmetric 2-step [hold, fastener] units so mirrored subassemblies appear back-to-back.
    for(let index=0;index<order.length-3;index++){
      const a0=order[index],a1=order[index+1];
      if(singles.has(a0.id)||singles.has(a1.id))continue;
      const b0Id=symmetry.partner.get(a0.id),b1Id=symmetry.partner.get(a1.id);
      if(!b0Id||!b1Id||b0Id===a1.id)continue;
      const b0=byId.get(b0Id)!,b1=byId.get(b1Id)!;
      const from0=order.indexOf(b0,index+2);
      if(from0<=index+2||order[from0+1]!==b1)continue;
      const crossed=order.slice(index+2,from0);
      yield;
      if(crossed.every(p=>independent(p,b0)&&independent(p,b1))){
        order.splice(from0,2);
        order.splice(index+2,0,b0,b1);
        index+=3;
      }else if(crossed.every(p=>independent(a0,p)&&independent(a1,p))){
        order.splice(index,2);
        order.splice(from0-2,0,a0,a1);
        index--;
      }
    }
    // Preassembled branches can also be interleaved when neither path changes.
    yield* pairIndependent(order,symmetry,byId,held,fasteners);
    // Two pins may have been scheduled on opposite sides of their beams.
    // Try the gap just after both supports are present. Removing the early pin
    // must not disconnect any already-built group, and its new path must clear.
    for(let i=0;i<order.length;i++){
      const first=order[i],mirror=symmetry.partner.get(first.id);
      if(!mirror||!first.item.collisionFree||held.has(first.id)||fasteners.has(first.id)||held.has(mirror)||fasteners.has(mirror))continue;
      const other=byId.get(mirror)!;
      const from=order.indexOf(other,i+1);
      if(from<=i+1)continue;
      const crossed=order.slice(i+1,from);
      const supports=new Set([...first.mates,...other.mates].map(m=>m.other));
      let last=crossed.length-1;
      while(last>=0&&!supports.has(crossed[last].id))last--;
      if(last<0)continue;
      let end=i+1+last;
      if(symmetry.partner.get(order[end].id)===order[end+1].id)end++;
      if(end>=from||held.has(order[end].id))continue;
      if(!order.slice(end+1,from).every(p=>independent(p,other)))continue;
      groups.clear();
      let safe=true;
      for(let k=0;k<=end;k++){
        const current=order[k];
        if(k===i)continue;
        install(current);
        if(k>=i&&adjacent(first).size>1){safe=false;break;}
      }
      if(!safe||!adjacent(first).size||!adjacent(other).size)continue;
      yield;
      const prefix=order.slice(0,end+1);
      const pick=peelStep(new Set(prefix),new Set(prefix.map(p=>p.id)),byId,new THREE.Matrix4(),new THREE.Matrix4(),first);
      if(pick.locked||pick.hits)continue;
      applyPickToItem(pick);
      order.splice(from,1);
      order.splice(end+1,0,other);
      order.splice(i,1);
      order.splice(end,0,first);
      i--;
    }
    // If a support must go between the two sides, keep that interval local.
    // Slide only across independent operations, never inside an existing pair.
    for(const first of [...order]){
      const mirror=symmetry.partner.get(first.id);
      if(!mirror||held.has(first.id)||fasteners.has(first.id)||held.has(mirror)||fasteners.has(mirror))continue;
      const other=byId.get(mirror)!;
      const i=order.indexOf(first),from=order.indexOf(other,i+1);
      if(from<=i+2)continue;
      const cut=(k:number)=>!held.has(order[k-1].id)&&symmetry.partner.get(order[k-1].id)!==order[k].id;
      let left=i,right=from;
      yield;
      for(let j=i+1;j<from&&independent(first,order[j]);j++)if(cut(j+1))left=j;
      for(let j=from-1;j>left&&independent(order[j],other);j--)if(cut(j))right=j;
      order.splice(from,1);
      order.splice(right,0,other);
      order.splice(i,1);
      order.splice(left,0,first);
    }
    for(let i=0;i+1<order.length;i++){
      const a=order[i],b=order[i+1];
      if(symmetry.partner.get(a.id)!==b.id||fasteners.has(a.id)||held.has(b.id))continue;
      if(a.item.step.instance.position[symmetry.axis]>symmetry.plane&&independent(a,b)){
        order[i]=b;order[i+1]=a;
      }
    }
  }
  return order.map(p=>p.item);
}

function applyPickToItem(pick:PeelPick):LoadedCollisionPart{
  const item=pick.part.item;
  item.step={...item.step,direction:pick.dir.clone().normalize()};
  item.approachDist=pick.approachDist;
  item.viaOffset=pick.viaOffset?.clone();
  item.outerDir=pick.outerDir?.clone();
  item.outerDist=pick.outerDist;
  item.collisionFree=pick.hits===0&&!pick.locked;
  return item;
}

/**
 * Synchronous reverse-disassembly collision ordering.
 */
export function orderStepsByCollision(
  items:LoadedCollisionPart[],
  connections:Pick<Mate,'a'|'b'>[]=[],
  options:{connectPromptly?:boolean}={},
):{ordered:LoadedCollisionPart[];verifiedCount:number;symmetry?:AssemblySymmetry}{
  if(items.length<=1){
    for(const it of items)it.collisionFree=true;
    return {ordered:[...items],verifiedCount:items.length};
  }

  const mateMap=buildMateEdges(items,connections);
  const prepared:PreparedPart[]=[];
  const byId=new Map<string,PreparedPart>();
  for(const item of items){
    const p=prepareOne(item,mateMap);
    if(!p)return {ordered:[...items],verifiedCount:0};
    prepared.push(p);
    byId.set(p.id,p);
  }

  const symmetry=detectSymmetry(items);
  const guide=createPeelGuide(symmetry);
  const remaining=new Set(prepared);
  const remIds=new Set(prepared.map(p=>p.id));
  const removedReversed:LoadedCollisionPart[]=[];
  const translation=new THREE.Matrix4();
  const movedMatrix=new THREE.Matrix4();
  let verifiedCount=0;

  while(remaining.size>1){
    const pick=peelStep(remaining,remIds,byId,translation,movedMatrix,undefined,guide);
    updatePeelGuide(guide,pick.part,remIds);
    if(pick.hits===0&&!pick.locked)verifiedCount++;
    removedReversed.push(applyPickToItem(pick));
  }

  for(const base of remaining){
    verifiedCount++;
    base.item.collisionFree=true;
    base.item.approachDist=Math.max(base.item.step.travel*2.4,base.size*.95,16);
    base.item.viaOffset=undefined;
    base.item.outerDir=undefined;
    base.item.outerDist=undefined;
    removedReversed.push(base.item);
  }
  removedReversed.reverse();
  let ordered=removedReversed;
  if(options.connectPromptly){
    const planner=connectSoon(removedReversed,byId,symmetry);
    for(;;){
      const result=planner.next();
      if(result.done){ordered=result.value;break;}
    }
  }
  return {ordered,verifiedCount,symmetry};
}

/**
 * Non-blocking, time-sliced, cancellable reverse-disassembly collision planner.
 * Enforces axially legal mate extraction, dense BVH swept-path collision checks,
 * connectivity preservation, spatial locality, symmetric lockstep peeling, and optional 2-stage L-path avoidance.
 */
export async function orderStepsByCollisionAsync(
  items:LoadedCollisionPart[],
  connections:Pick<Mate,'a'|'b'>[]=[],
  options:{
    signal?:AbortSignal;
    budgetMs?:number;
    /** Keep tutorial placement and fastening consecutive when physically possible. */
    connectPromptly?:boolean;
    onProgress?:(done:number,total:number)=>void;
  }={},
):Promise<{ordered:LoadedCollisionPart[];verifiedCount:number;aborted:boolean;symmetry?:AssemblySymmetry}>{
  if(items.length<=1){
    for(const it of items)it.collisionFree=true;
    return {ordered:[...items],verifiedCount:items.length,aborted:false};
  }
  const {signal,budgetMs=8,onProgress}=options;
  const mateMap=buildMateEdges(items,connections);
  const prepared:PreparedPart[]=[];
  const byId=new Map<string,PreparedPart>();

  let sliceStart=performance.now();
  for(const item of items){
    if(signal?.aborted)return {ordered:[...items],verifiedCount:0,aborted:true};
    const p=prepareOne(item,mateMap);
    if(!p)return {ordered:[...items],verifiedCount:0,aborted:false};
    prepared.push(p);
    byId.set(p.id,p);
    if(performance.now()-sliceStart>=budgetMs){
      await yieldToBrowser();
      sliceStart=performance.now();
    }
  }

  const symmetry=detectSymmetry(items);
  const guide=createPeelGuide(symmetry);
  const remaining=new Set(prepared);
  const remIds=new Set(prepared.map(p=>p.id));
  const removedReversed:LoadedCollisionPart[]=[];
  const translation=new THREE.Matrix4();
  const movedMatrix=new THREE.Matrix4();
  let verifiedCount=0;
  let done=0;
  const total=prepared.length;

  sliceStart=performance.now();
  while(remaining.size>1){
    if(signal?.aborted)return {ordered:[...items],verifiedCount:0,aborted:true};
    const pick=peelStep(remaining,remIds,byId,translation,movedMatrix,undefined,guide);
    updatePeelGuide(guide,pick.part,remIds);
    if(pick.hits===0&&!pick.locked)verifiedCount++;
    removedReversed.push(applyPickToItem(pick));
    done++;
    if(performance.now()-sliceStart>=budgetMs){
      onProgress?.(done,total);
      await yieldToBrowser();
      sliceStart=performance.now();
    }
  }

  for(const base of remaining){
    verifiedCount++;
    base.item.collisionFree=true;
    base.item.approachDist=Math.max(base.item.step.travel*2.4,base.size*.95,16);
    base.item.viaOffset=undefined;
    base.item.outerDir=undefined;
    base.item.outerDist=undefined;
    removedReversed.push(base.item);
  }
  removedReversed.reverse();
  let ordered=removedReversed;
  if(options.connectPromptly){
    const planner=connectSoon(removedReversed,byId,symmetry);
    for(;;){
      if(signal?.aborted)return {ordered:[...items],verifiedCount:0,aborted:true};
      const result=planner.next();
      if(result.done){ordered=result.value;break;}
      if(performance.now()-sliceStart>=budgetMs){
        await yieldToBrowser();
        sliceStart=performance.now();
      }
    }
  }
  onProgress?.(total,total);
  return {ordered,verifiedCount,aborted:false,symmetry};
}

// Recheck the actual final approach against the subset on the bench. The
// worker's recommended sequence can diverge as soon as a user chooses a part.
export function pathIsClear(moving:LoadedCollisionPart,installed:LoadedCollisionPart[],
  connections:Pick<Mate,'a'|'b'>[],bend:THREE.Vector3,entry:THREE.Vector3){
  if(!installed.length)return true;
  const edges=buildMateEdges([moving,...installed],connections);
  const part=prepareOne(moving,edges);
  if(!part)return false;
  const nearby=installed.map(i=>prepareOne(i,edges));
  const offset=new THREE.Vector3(),box=new THREE.Box3(),matrix=new THREE.Matrix4();
  function clear(start:THREE.Vector3,end:THREE.Vector3){
    const steps=Math.max(1,Math.ceil(start.distanceTo(end)/.8));
    const axis=end.clone().sub(start).normalize();
    for(let j=0;j<=steps;j++){
      offset.lerpVectors(start,end,j/steps);
      box.copy(part!.bounds).translate(offset);
      matrix.makeTranslation(offset.x,offset.y,offset.z).multiply(part!.matrix);
      for(const other of nearby){
        if(!other)return false;
        if(!box.intersectsBox(other.bounds))continue;
        const zones=part!.mates.flatMap(m=>m.other===other.id&&m.boreZone&&
          (m.exitDir?m.exitDir.dot(axis)>.96:m.isAxial&&Math.abs(m.axis.dot(axis))>.96)?[m.boreZone]:[]);
        if(fastBlocks(part!.shape,matrix,box,other.shape,other.matrix,other.bounds,.35,
          zones.length?zones:undefined,offset,offset.length()))return false;
      }
    }
    return true;
  }
  return clear(new THREE.Vector3(),bend)&&(bend.equals(entry)||clear(bend,entry));
}
