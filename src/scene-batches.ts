import {Group,InstancedMesh,Mesh,Scene,SkinnedMesh} from 'three';

// Batch only fixed, opaque copies. Keep the original scene graph intact
// for picking, bounds, inspection labels and GLB export.
export function batchCopies(scene:Scene,nodes:Map<string,Group>){
 const groups=new Map<string,Mesh[]>();
 for(const node of nodes.values()){
   if(!node.visible)continue;
   node.traverseVisible(m=>{
     if(!(m instanceof Mesh)||m instanceof InstancedMesh||m instanceof SkinnedMesh||m.morphTargetInfluences||
       m.matrixWorld.determinant()<=0||Array.isArray(m.material)||m.material.transparent||m.layers.mask!==1)return;
     const key=[node.userData.source,m.geometry.uuid,m.material.type,m.material.name,m.material.color?.getHex(),m.material.map?.uuid,m.material.roughness,m.material.metalness,m.material.side].join('|');
     const list=groups.get(key)??[];
     list.push(m);groups.set(key,list);
   });
 }
 const batches:InstancedMesh[]=[];
 const hidden:Mesh[]=[];
 for(const list of groups.values()){
   if(list.length<3)continue;
   const first=list[0];
   const batch=new InstancedMesh(first.geometry,first.material,list.length);
   batch.castShadow=first.castShadow;batch.receiveShadow=first.receiveShadow;
   list.forEach((m,i)=>{batch.setMatrixAt(i,m.matrixWorld);m.layers.disable(0);m.layers.enable(1);hidden.push(m)});
   scene.add(batch);batches.push(batch);
 }
 return ()=>{for(const m of hidden){m.layers.enable(0);m.layers.disable(1)}for(const b of batches){b.removeFromParent();b.dispose()}};
}
