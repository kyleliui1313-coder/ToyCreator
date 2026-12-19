import {Box3,BufferGeometry,DoubleSide,Float32BufferAttribute,Line3,Matrix4,Ray,Triangle,Vector3} from 'three';
import {MeshBVH} from 'three-mesh-bvh';
export const COLLISION_TOLERANCE=.05; // millimetres; surface contact alone is allowed.
export type CollisionShape={geometry:BufferGeometry;bvh:MeshBVH;bounds:Box3;points:Vector3[]};
export function collisionShape(geometry:BufferGeometry):CollisionShape{
 const g=geometry.index?geometry.toNonIndexed():geometry.clone();g.clearGroups();g.computeBoundingBox();
 const positions=g.getAttribute('position'),points:Vector3[]=[],step=Math.max(3,Math.floor(positions.count/180/3)*3);
 for(let i=0;i<positions.count;i+=step){points.push(new Vector3().fromBufferAttribute(positions,i));if(i+2<positions.count)points.push(new Triangle(new Vector3().fromBufferAttribute(positions,i),new Vector3().fromBufferAttribute(positions,i+1),new Vector3().fromBufferAttribute(positions,i+2)).getMidpoint(new Vector3()))}
 return{geometry:g,bvh:new MeshBVH(g,{targetLeafSize:12}),bounds:g.boundingBox!.clone(),points};
}
const directions=[new Vector3(1,.371,.127).normalize(),new Vector3(.197,1,.493).normalize(),new Vector3(.413,.233,1).normalize()].flatMap(v=>[v,v.clone().negate()]);
function inside(shape:CollisionShape,point:Vector3,tolerance:number){
 if(!shape.bounds.containsPoint(point))return false;
 const nearest=shape.bvh.closestPointToPoint(point,undefined,0,tolerance*1.01);if(nearest&&nearest.distance<=tolerance)return false;
 let votes=0;for(const direction of directions){const distances=shape.bvh.raycast(new Ray(point,direction),DoubleSide,tolerance).map(h=>h.distance).sort((a,b)=>a-b);let hits=0,last=-Infinity;for(const d of distances)if(d-last>1e-5){hits++;last=d}if(hits%2)votes++}return votes>=5;
}
export function shapesPenetrate(a:CollisionShape,ma:Matrix4,b:CollisionShape,mb:Matrix4,tolerance=COLLISION_TOLERANCE,allowedContact?:(worldPoint:Vector3)=>boolean,witness?:Vector3):boolean{
 const ba=a.bounds.clone().applyMatrix4(ma),bb=b.bounds.clone().applyMatrix4(mb),overlap=ba.clone().intersect(bb);if(overlap.isEmpty())return false;
 const size=overlap.getSize(new Vector3());if(Math.min(size.x,size.y,size.z)<=tolerance)return false;
 const bToA=ma.clone().invert().multiply(mb),aToB=bToA.clone().invert(),edge=new Line3();
 // Narrow phase: actual triangle crossings, with volume on both sides of the intersection.
 const crossing=a.bvh.bvhcast(b.bvh,bToA,{intersectsTriangles:(ta,tb)=>{
  const na=ta.getNormal(new Vector3()),nb=tb.getNormal(new Vector3());if(Math.abs(na.dot(nb))>.999999)return false;
  if(!ta.intersectsTriangle(tb,edge)||edge.distance()<=tolerance)return false;
  const midpoint=edge.getCenter(new Vector3()),epsilon=tolerance*3;
  for(const sa of [-1,1])for(const sb of [-1,1]){const p=midpoint.clone().addScaledVector(na,sa*epsilon).addScaledVector(nb,sb*epsilon);if(!allowedContact?.(p.clone().applyMatrix4(ma))&&inside(a,p,tolerance)&&inside(b,p.clone().applyMatrix4(aToB),tolerance)){witness?.copy(p).applyMatrix4(ma);return true}}return false;
 }});if(crossing)return true;
 // Containment / coincident surfaces (no crossing triangles), in both directions.
 for(const [source,target,transform,world] of [[a,b,aToB,ma],[b,a,bToA,mb]] as const){
  for(const p of source.points)if(!allowedContact?.(p.clone().applyMatrix4(world))&&inside(target,p.clone().applyMatrix4(transform),tolerance)){witness?.copy(p).applyMatrix4(world);return true};
  const pos=source.geometry.getAttribute('position');const stride=Math.max(3,Math.floor(pos.count/120/3)*3);
  for(let i=0;i+2<pos.count;i+=stride){const tri=new Triangle(new Vector3().fromBufferAttribute(pos,i),new Vector3().fromBufferAttribute(pos,i+1),new Vector3().fromBufferAttribute(pos,i+2)),mid=tri.getMidpoint(new Vector3()),normal=tri.getNormal(new Vector3());for(const sign of [-1,1]){const p=mid.clone().addScaledVector(normal,sign*tolerance*3);if(!allowedContact?.(p.clone().applyMatrix4(world))&&inside(source,p,tolerance)&&inside(target,p.clone().applyMatrix4(transform),tolerance)){witness?.copy(p).applyMatrix4(world);return true}}}
 }
 return false;
}
export function mergeCollisionGeometry(objects:{geometry:BufferGeometry;matrix:Matrix4}[]){const arrays=objects.map(({geometry,matrix})=>{const pos=geometry.getAttribute('position'),index=geometry.index,count=index?.count??pos.count,output=new Float32Array(count*3),v=new Vector3();for(let i=0;i<count;i++){v.fromBufferAttribute(pos,index?index.getX(i):i).applyMatrix4(matrix);v.toArray(output,i*3)}return output});const positions=new Float32Array(arrays.reduce((sum,a)=>sum+a.length,0));let offset=0;for(const a of arrays){positions.set(a,offset);offset+=a.length}return new BufferGeometry().setAttribute('position',new Float32BufferAttribute(positions,3))}

