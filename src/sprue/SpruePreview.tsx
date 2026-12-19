import {useEffect,useRef,useState} from 'react';
import {Color,DirectionalLight,HemisphereLight,Mesh,MeshStandardMaterial,PerspectiveCamera,Scene,SRGBColorSpace,Vector3,WebGLRenderer} from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {STLLoader} from 'three/addons/loaders/STLLoader.js';
import type {SprueBoard} from './types';

export default function SpruePreview({board}:{board:SprueBoard}){
  const host=useRef<HTMLDivElement>(null);
  const [unavailable,setUnavailable]=useState(false);
  useEffect(()=>{
    const container=host.current;
    if(!container)return;
    let renderer:WebGLRenderer;
    try{renderer=new WebGLRenderer({antialias:true})}
    catch{setUnavailable(true);return}
    setUnavailable(false);
    const geometry=new STLLoader().parse(board.stl);
    geometry.rotateX(-Math.PI/2);
    geometry.center();
    const material=new MeshStandardMaterial({color:0x7a7065,roughness:0.72});
    const scene=new Scene();
    scene.background=new Color(0xe6e8e9);
    const key=new DirectionalLight(0xffffff,2.4);
    key.position.set(-1,3,2);
    scene.add(new Mesh(geometry,material),new HemisphereLight(0xffffff,0x8f9bac,2.1),key);
    const extent=Math.max(board.width,board.depth,board.height);
    const camera=new PerspectiveCamera(35,1,0.1,extent*20);
    renderer.outputColorSpace=SRGBColorSpace;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio,1.5));
    renderer.domElement.setAttribute('aria-label','流道板三维预览');
    container.appendChild(renderer.domElement);
    const controls=new OrbitControls(camera,renderer.domElement);
    controls.maxPolarAngle=Math.PI/2;
    const render=()=>renderer.render(scene,camera);
    controls.addEventListener('change',render);
    function resize(){
      const {clientWidth,clientHeight}=container!;
      if(!clientWidth||!clientHeight)return;
      camera.aspect=clientWidth/clientHeight;
      camera.updateProjectionMatrix();
      const radius=Math.hypot(board.width,board.depth,board.height)/2;
      const distance=Math.max(Math.max(board.width/camera.aspect,board.depth)*.56/Math.tan(35*Math.PI/360)+board.height, radius*1.05);
      camera.position.copy(new Vector3(0,1,.24).setLength(distance));
      renderer.setSize(clientWidth,clientHeight,false);
      controls.update();render();
    }
    const observer=new ResizeObserver(resize);
    observer.observe(container);resize();
    return ()=>{
      observer.disconnect();controls.dispose();geometry.dispose();material.dispose();
      renderer.dispose();renderer.forceContextLoss();renderer.domElement.remove();
    };
  },[board]);
  return <div className="sprue-preview" ref={host}>{unavailable&&<p role="status">三维预览不可用</p>}</div>;
}
