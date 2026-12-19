import * as THREE from 'three';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';

export function attachRoomEnvironment(renderer:THREE.WebGLRenderer,scene:THREE.Scene,intensity=.7,sigma=.04){
  const room=new RoomEnvironment();
  const pmrem=new THREE.PMREMGenerator(renderer);
  const target=pmrem.fromScene(room,sigma);
  scene.environment=target.texture;
  scene.environmentIntensity=intensity;
  room.dispose();
  pmrem.dispose();
  return target;
}

export function disposeObject3D(root:THREE.Object3D){
  const geometries=new Set<THREE.BufferGeometry>();
  const materials=new Set<THREE.Material>();
  root.traverse(obj=>{
    if(!(obj instanceof THREE.Mesh||obj instanceof THREE.Line||obj instanceof THREE.LineSegments))return;
    geometries.add(obj.geometry);
    for(const mat of Array.isArray(obj.material)?obj.material:[obj.material])materials.add(mat);
  });
  for(const g of geometries)g.dispose();
  for(const m of materials)m.dispose();
}
