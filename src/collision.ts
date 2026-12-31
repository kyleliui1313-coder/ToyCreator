import {Box3,BufferGeometry,Float32BufferAttribute,Line3,Matrix4,Triangle,Vector3} from 'three';
import {MeshBVH} from 'three-mesh-bvh';

export const COLLISION_TOLERANCE=.05; // millimetres; surface contact alone is allowed.
export type CollisionShape={geometry:BufferGeometry;bvh:MeshBVH;bounds:Box3;points:Float32Array;triSamples:Float32Array};

const _na=new Vector3(),_nb=new Vector3(),_mid=new Vector3(),_p=new Vector3(),_pWorld=new Vector3(),_pOther=new Vector3();
const _edge=new Line3();
const _ba=new Box3(),_bb=new Box3(),_overlap=new Box3(),_overlapA=new Box3(),_overlapB=new Box3(),_size=new Vector3();
const _bToA=new Matrix4(),_aToB=new Matrix4();
const _hitTarget={point:new Vector3(),distance:0,faceIndex:0};
const _rayDists=new Float64Array(128);
// Scratch buffer for exact empty-ball exclusion spheres during a single shapesPenetrate call (zero cache).
const MAX_SPHERES=16;
const _spheres=new Float64Array(MAX_SPHERES*4);

// 6 fixed non-axis-aligned ray directions with precomputed reciprocals for zero-allocation slab tests.
const _baseDirs=[
  new Vector3(1,.371,.127).normalize(),
  new Vector3(.197,1,.493).normalize(),
  new Vector3(.413,.233,1).normalize(),
];
const _dirs=_baseDirs.flatMap(v=>[v,v.clone().negate()]).map(v=>({
  dx:v.x,dy:v.y,dz:v.z,
  ix:1/v.x,iy:1/v.y,iz:1/v.z,
}));

export function collisionShape(geometry:BufferGeometry,targetLeafSize=12):CollisionShape{
  const g=geometry.index?geometry.toNonIndexed():geometry.clone();
  g.clearGroups();
  g.computeBoundingBox();
  const positions=g.getAttribute('position');
  const count=positions.count;
  const arr=positions.array;
  const step=Math.max(3,Math.floor(count/180/3)*3);
  const ptList:number[]=[];
  for(let i=0;i<count;i+=step){
    const i3=i*3;
    const x0=arr[i3],y0=arr[i3+1],z0=arr[i3+2];
    ptList.push(x0,y0,z0);
    if(i+2<count){
      ptList.push(
        (x0+arr[i3+3]+arr[i3+6])/3,
        (y0+arr[i3+4]+arr[i3+7])/3,
        (z0+arr[i3+5]+arr[i3+8])/3,
      );
    }
  }
  const stride=Math.max(3,Math.floor(count/120/3)*3);
  const triList:number[]=[];
  for(let i=0;i+2<count;i+=stride){
    const i3=i*3;
    const x0=arr[i3],y0=arr[i3+1],z0=arr[i3+2];
    const x1=arr[i3+3],y1=arr[i3+4],z1=arr[i3+5];
    const x2=arr[i3+6],y2=arr[i3+7],z2=arr[i3+8];
    const e1x=x1-x0,e1y=y1-y0,e1z=z1-z0;
    const e2x=x2-x0,e2y=y2-y0,e2z=z2-z0;
    let nx=e1y*e2z-e1z*e2y,ny=e1z*e2x-e1x*e2z,nz=e1x*e2y-e1y*e2x;
    const len=Math.hypot(nx,ny,nz);
    if(len>1e-12){
      nx/=len;ny/=len;nz/=len;
      triList.push((x0+x1+x2)/3,(y0+y1+y2)/3,(z0+z1+z2)/3,nx,ny,nz);
    }
  }
  return{
    geometry:g,
    bvh:new MeshBVH(g,{targetLeafSize}),
    bounds:g.boundingBox!.clone(),
    points:new Float32Array(ptList),
    triSamples:new Float32Array(triList),
  };
}

function rayHitsOdd(bvh:MeshBVH,ox:number,oy:number,oz:number,dir:{dx:number;dy:number;dz:number;ix:number;iy:number;iz:number},minDist:number):boolean{
  const {dx,dy,dz,ix,iy,iz}=dir;
  let hitCount=0;
  bvh.shapecast({
    intersectsBounds(box){
      const t1=(box.min.x-ox)*ix,t2=(box.max.x-ox)*ix;
      let tmin=t1<t2?t1:t2,tmax=t1<t2?t2:t1;
      const t3=(box.min.y-oy)*iy,t4=(box.max.y-oy)*iy;
      const tymin=t3<t4?t3:t4,tymax=t3<t4?t4:t3;
      if(tmin>tymax||tymin>tmax)return false;
      if(tymin>tmin)tmin=tymin;
      if(tymax<tmax)tmax=tymax;
      const t5=(box.min.z-oz)*iz,t6=(box.max.z-oz)*iz;
      const tzmin=t5<t6?t5:t6,tzmax=t5<t6?t6:t5;
      if(tmin>tzmax||tzmin>tmax)return false;
      if(tzmax<tmax)tmax=tzmax;
      return tmax>=minDist;
    },
    intersectsTriangle(tri){
      const a=tri.a,b=tri.b,c=tri.c;
      const e1x=b.x-a.x,e1y=b.y-a.y,e1z=b.z-a.z;
      const e2x=c.x-a.x,e2y=c.y-a.y,e2z=c.z-a.z;
      const px=dy*e2z-dz*e2y,py=dz*e2x-dx*e2z,pz=dx*e2y-dy*e2x;
      const det=e1x*px+e1y*py+e1z*pz;
      if(det>-1e-12&&det<1e-12)return false;
      const invDet=1/det;
      const tx=ox-a.x,ty=oy-a.y,tz=oz-a.z;
      const u=(tx*px+ty*py+tz*pz)*invDet;
      if(u<0||u>1)return false;
      const qx=ty*e1z-tz*e1y,qy=tz*e1x-tx*e1z,qz=tx*e1y-ty*e1x;
      const v=(dx*qx+dy*qy+dz*qz)*invDet;
      if(v<0||u+v>1)return false;
      const t=(e2x*qx+e2y*qy+e2z*qz)*invDet;
      if(t>=minDist&&hitCount<_rayDists.length){
        _rayDists[hitCount++]=t;
      }
      return false;
    },
  });
  if(hitCount===0)return false;
  if(hitCount===1)return true;
  for(let i=1;i<hitCount;i++){
    const key=_rayDists[i];
    let j=i-1;
    while(j>=0&&_rayDists[j]>key){_rayDists[j+1]=_rayDists[j];j--}
    _rayDists[j+1]=key;
  }
  let unique=1,last=_rayDists[0];
  for(let i=1;i<hitCount;i++){
    if(_rayDists[i]-last>1e-5){unique++;last=_rayDists[i]}
  }
  return (unique&1)===1;
}

function inside(shape:CollisionShape,point:Vector3,tolerance:number):boolean{
  const b=shape.bounds;
  const x=point.x,y=point.y,z=point.z;
  if(x<b.min.x+tolerance||x>b.max.x-tolerance||y<b.min.y+tolerance||y>b.max.y-tolerance||z<b.min.z+tolerance||z>b.max.z-tolerance)return false;
  const nearest=shape.bvh.closestPointToPoint(point,_hitTarget,0,tolerance*1.01);
  if(nearest&&nearest.distance<=tolerance)return false;
  let votes=0,misses=0;
  for(let i=0;i<6;i++){
    if(rayHitsOdd(shape.bvh,x,y,z,_dirs[i],tolerance)){
      if(++votes>=5)return true;
    }else{
      if(++misses>=2)return false;
    }
  }
  return false;
}

function insideWithEmptyBall(shape:CollisionShape,point:Vector3,tolerance:number):number{
  const b=shape.bounds;
  const x=point.x,y=point.y,z=point.z;
  if(x<b.min.x+tolerance||x>b.max.x-tolerance||y<b.min.y+tolerance||y>b.max.y-tolerance||z<b.min.z+tolerance||z>b.max.z-tolerance)return 0;
  const nearest=shape.bvh.closestPointToPoint(point,_hitTarget);
  if(!nearest||nearest.distance<=tolerance)return 0;
  let votes=0,misses=0;
  for(let i=0;i<6;i++){
    if(rayHitsOdd(shape.bvh,x,y,z,_dirs[i],tolerance)){
      if(++votes>=5)return -1;
    }else{
      if(++misses>=2)return nearest.distance;
    }
  }
  return nearest.distance;
}

function trianglesOverlapAABB(ta:Triangle,tb:Triangle):boolean{
  const a0=ta.a,a1=ta.b,a2=ta.c,b0=tb.a,b1=tb.b,b2=tb.c;
  const axMin=a0.x<a1.x?(a0.x<a2.x?a0.x:a2.x):(a1.x<a2.x?a1.x:a2.x);
  const bxMax=b0.x>b1.x?(b0.x>b2.x?b0.x:b2.x):(b1.x>b2.x?b1.x:b2.x);
  if(axMin>bxMax)return false;
  const axMax=a0.x>a1.x?(a0.x>a2.x?a0.x:a2.x):(a1.x>a2.x?a1.x:a2.x);
  const bxMin=b0.x<b1.x?(b0.x<b2.x?b0.x:b2.x):(b1.x<b2.x?b1.x:b2.x);
  if(bxMin>axMax)return false;
  const ayMin=a0.y<a1.y?(a0.y<a2.y?a0.y:a2.y):(a1.y<a2.y?a1.y:a2.y);
  const byMax=b0.y>b1.y?(b0.y>b2.y?b0.y:b2.y):(b1.y>b2.y?b1.y:b2.y);
  if(ayMin>byMax)return false;
  const ayMax=a0.y>a1.y?(a0.y>a2.y?a0.y:a2.y):(a1.y>a2.y?a1.y:a2.y);
  const byMin=b0.y<b1.y?(b0.y<b2.y?b0.y:b2.y):(b1.y<b2.y?b1.y:b2.y);
  if(byMin>ayMax)return false;
  const azMin=a0.z<a1.z?(a0.z<a2.z?a0.z:a2.z):(a1.z<a2.z?a1.z:a2.z);
  const bzMax=b0.z>b1.z?(b0.z>b2.z?b0.z:b2.z):(b1.z>b2.z?b1.z:b2.z);
  if(azMin>bzMax)return false;
  const azMax=a0.z>a1.z?(a0.z>a2.z?a0.z:a2.z):(a1.z>a2.z?a1.z:a2.z);
  const bzMin=b0.z<b1.z?(b0.z<b2.z?b0.z:b2.z):(b1.z<b2.z?b1.z:b2.z);
  return bzMin<=azMax;
}

function inAnySphere(x:number,y:number,z:number,count:number):boolean{
  for(let i=0;i<count;i++){
    const o=i*4;
    const dx=x-_spheres[o],dy=y-_spheres[o+1],dz=z-_spheres[o+2];
    if(dx*dx+dy*dy+dz*dz<_spheres[o+3])return true;
  }
  return false;
}

function maxDistSqToBox(x:number,y:number,z:number,box:Box3):number{
  const dx=Math.max(Math.abs(x-box.min.x),Math.abs(x-box.max.x));
  const dy=Math.max(Math.abs(y-box.min.y),Math.abs(y-box.max.y));
  const dz=Math.max(Math.abs(z-box.min.z),Math.abs(z-box.max.z));
  return dx*dx+dy*dy+dz*dz;
}

export function shapesPenetrate(a:CollisionShape,ma:Matrix4,b:CollisionShape,mb:Matrix4,tolerance=COLLISION_TOLERANCE,allowedContact?:(worldPoint:Vector3)=>boolean,witness?:Vector3):boolean{
  _ba.copy(a.bounds).applyMatrix4(ma);
  _bb.copy(b.bounds).applyMatrix4(mb);
  _overlap.copy(_ba).intersect(_bb);
  if(_overlap.isEmpty())return false;
  _overlap.getSize(_size);
  if(Math.min(_size.x,_size.y,_size.z)<=tolerance)return false;

  _bToA.copy(ma).invert().multiply(mb);
  _overlapA.copy(b.bounds).applyMatrix4(_bToA).intersect(a.bounds);
  if(_overlapA.isEmpty())return false;
  _overlapA.getSize(_size);
  if(Math.min(_size.x,_size.y,_size.z)<=tolerance)return false;

  _aToB.copy(_bToA).invert();
  _overlapB.copy(a.bounds).applyMatrix4(_aToB).intersect(b.bounds);
  if(_overlapB.isEmpty())return false;
  _overlapB.getSize(_size);
  if(Math.min(_size.x,_size.y,_size.z)<=tolerance)return false;

  const epsilon=tolerance*3;
  const crossing=a.bvh.bvhcast(b.bvh,_bToA,{
    intersectsTriangles:(ta,tb)=>{
      if(!trianglesOverlapAABB(ta,tb))return false;
      ta.getNormal(_na);tb.getNormal(_nb);
      if(Math.abs(_na.dot(_nb))>.999999)return false;
      if(!ta.intersectsTriangle(tb,_edge)||_edge.distance()<=tolerance)return false;
      _edge.getCenter(_mid);
      for(let sa=-1;sa<=1;sa+=2){
        for(let sb=-1;sb<=1;sb+=2){
          _p.set(
            _mid.x+_na.x*(sa*epsilon)+_nb.x*(sb*epsilon),
            _mid.y+_na.y*(sa*epsilon)+_nb.y*(sb*epsilon),
            _mid.z+_na.z*(sa*epsilon)+_nb.z*(sb*epsilon),
          );
          _pOther.copy(_p).applyMatrix4(_aToB);
          if(!b.bounds.containsPoint(_pOther))continue;
          if(allowedContact){
            _pWorld.copy(_p).applyMatrix4(ma);
            if(allowedContact(_pWorld))continue;
          }
          if(inside(a,_p,tolerance)&&inside(b,_pOther,tolerance)){
            witness?.copy(_p).applyMatrix4(ma);
            return true;
          }
        }
      }
      return false;
    },
  });
  if(crossing)return true;

  const dirs:readonly [CollisionShape,CollisionShape,Matrix4,Matrix4,Box3,Box3][]=[
    [a,b,_aToB,ma,_overlapA,_overlapB],
    [b,a,_bToA,mb,_overlapB,_overlapA],
  ];
  for(const [source,target,transform,world,localOverlap,targetOverlap] of dirs){
    const minX=localOverlap.min.x,maxX=localOverlap.max.x;
    const minY=localOverlap.min.y,maxY=localOverlap.max.y;
    const minZ=localOverlap.min.z,maxZ=localOverlap.max.z;
    const tMinX=target.bounds.min.x+tolerance,tMaxX=target.bounds.max.x-tolerance;
    const tMinY=target.bounds.min.y+tolerance,tMaxY=target.bounds.max.y-tolerance;
    const tMinZ=target.bounds.min.z+tolerance,tMaxZ=target.bounds.max.z-tolerance;

    let sphereCount=0,sphereNext=0;
    let wholeOverlapOutside=false;

    const pts=source.points;
    for(let i=0;i<pts.length;i+=3){
      const px=pts[i],py=pts[i+1],pz=pts[i+2];
      if(px<minX||px>maxX||py<minY||py>maxY||pz<minZ||pz>maxZ)continue;
      _p.set(px,py,pz);
      _pOther.copy(_p).applyMatrix4(transform);
      const ox=_pOther.x,oy=_pOther.y,oz=_pOther.z;
      if(ox<tMinX||ox>tMaxX||oy<tMinY||oy>tMaxY||oz<tMinZ||oz>tMaxZ)continue;
      if(inAnySphere(ox,oy,oz,sphereCount))continue;
      const dist=insideWithEmptyBall(target,_pOther,tolerance);
      if(dist<0){
        if(allowedContact){
          _pWorld.copy(_p).applyMatrix4(world);
          if(allowedContact(_pWorld))continue;
        }
        witness?.copy(_p).applyMatrix4(world);
        return true;
      }
      if(dist>tolerance*2){
        const r=dist-tolerance;
        const rSq=r*r;
        if(rSq>maxDistSqToBox(ox,oy,oz,targetOverlap)){wholeOverlapOutside=true;break}
        const o=sphereNext*4;
        _spheres[o]=ox;_spheres[o+1]=oy;_spheres[o+2]=oz;_spheres[o+3]=rSq;
        sphereNext=(sphereNext+1)%MAX_SPHERES;
        if(sphereCount<MAX_SPHERES)sphereCount++;
      }
    }
    if(wholeOverlapOutside)continue;

    const tris=source.triSamples;
    const expandXMin=minX-epsilon,expandXMax=maxX+epsilon;
    const expandYMin=minY-epsilon,expandYMax=maxY+epsilon;
    const expandZMin=minZ-epsilon,expandZMax=maxZ+epsilon;
    for(let i=0;i<tris.length&&!wholeOverlapOutside;i+=6){
      const mx=tris[i],my=tris[i+1],mz=tris[i+2];
      if(mx<expandXMin||mx>expandXMax||my<expandYMin||my>expandYMax||mz<expandZMin||mz>expandZMax)continue;
      const nx=tris[i+3],ny=tris[i+4],nz=tris[i+5];
      for(let sign=-1;sign<=1;sign+=2){
        _p.set(mx+nx*sign*epsilon,my+ny*sign*epsilon,mz+nz*sign*epsilon);
        _pOther.copy(_p).applyMatrix4(transform);
        const ox=_pOther.x,oy=_pOther.y,oz=_pOther.z;
        if(ox<tMinX||ox>tMaxX||oy<tMinY||oy>tMaxY||oz<tMinZ||oz>tMaxZ)continue;
        if(inAnySphere(ox,oy,oz,sphereCount))continue;
        const dist=insideWithEmptyBall(target,_pOther,tolerance);
        if(dist<0){
          if(allowedContact){
            _pWorld.copy(_p).applyMatrix4(world);
            if(allowedContact(_pWorld))continue;
          }
          if(inside(source,_p,tolerance)){
            witness?.copy(_p).applyMatrix4(world);
            return true;
          }
        }else if(dist>tolerance*2){
          const r=dist-tolerance;
          const rSq=r*r;
          if(rSq>maxDistSqToBox(ox,oy,oz,targetOverlap)){wholeOverlapOutside=true;break}
          const o=sphereNext*4;
          _spheres[o]=ox;_spheres[o+1]=oy;_spheres[o+2]=oz;_spheres[o+3]=rSq;
          sphereNext=(sphereNext+1)%MAX_SPHERES;
          if(sphereCount<MAX_SPHERES)sphereCount++;
        }
      }
    }
  }
  return false;
}

export function mergeCollisionGeometry(objects:{geometry:BufferGeometry;matrix:Matrix4}[]){
  let totalVerts=0;
  for(const {geometry} of objects){
    const pos=geometry.getAttribute('position');
    totalVerts+=geometry.index?.count??pos.count;
  }
  const positions=new Float32Array(totalVerts*3);
  let offset=0;
  for(const {geometry,matrix} of objects){
    const pos=geometry.getAttribute('position');
    const index=geometry.index;
    const count=index?.count??pos.count;
    const e=matrix.elements;
    const e0=e[0],e1=e[1],e2=e[2],e4=e[4],e5=e[5],e6=e[6],e8=e[8],e9=e[9],e10=e[10],e12=e[12],e13=e[13],e14=e[14];
    const arr=pos.array;
    const itemSize=pos.itemSize;
    if(index){
      const idxArr=index.array;
      for(let i=0;i<count;i++){
        const vi=idxArr[i]*itemSize;
        const x=arr[vi],y=arr[vi+1],z=arr[vi+2];
        positions[offset++]=e0*x+e4*y+e8*z+e12;
        positions[offset++]=e1*x+e5*y+e9*z+e13;
        positions[offset++]=e2*x+e6*y+e10*z+e14;
      }
    }else{
      for(let i=0;i<count;i++){
        const vi=i*itemSize;
        const x=arr[vi],y=arr[vi+1],z=arr[vi+2];
        positions[offset++]=e0*x+e4*y+e8*z+e12;
        positions[offset++]=e1*x+e5*y+e9*z+e13;
        positions[offset++]=e2*x+e6*y+e10*z+e14;
      }
    }
  }
  return new BufferGeometry().setAttribute('position',new Float32BufferAttribute(positions,3));
}
