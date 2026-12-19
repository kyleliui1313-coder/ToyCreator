import {Box3,Group,LineSegments,Mesh,Vector3} from 'three';
import {loadAsset} from './engine';
import {deformBody} from './body-scale';
import type {Vec3} from './assembly';
import {isLDrawPart,type Part} from './types';

export function disposeInstanceAsset(root:Group){root.traverse(o=>{if(o instanceof Mesh||o instanceof LineSegments){if(o.userData.bodyScaleGeometry)o.geometry.dispose();for(const m of Array.isArray(o.material)?o.material:[o.material])m.dispose()}})}
/** Single geometry path for viewport, collision, save checks and GLB export. */
export async function loadInstanceAsset(part:Part,scale?:Vec3){
 const raw=await loadAsset(part),wrapper=new Group();
 if(isLDrawPart(part)){raw.rotation.x=Math.PI;raw.scale.setScalar(.4)}else if(part.format==='glb')raw.scale.multiplyScalar(1000);
 wrapper.add(raw);wrapper.updateMatrixWorld(true);
 if(part.referenceModel){raw.rotation.y=Math.PI/2;wrapper.updateMatrixWorld(true);const box=new Box3().setFromObject(wrapper),center=box.getCenter(new Vector3());raw.position.sub(new Vector3(center.x,box.min.y,center.z));wrapper.updateMatrixWorld(true)}
 try{deformBody(wrapper,part,scale);return wrapper}catch(e){disposeInstanceAsset(wrapper);throw e}
}
