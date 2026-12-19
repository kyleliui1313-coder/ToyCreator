import type {AssemblyShot} from './assembly-shots'
import {Box3,Color,LineSegments,Mesh,MeshStandardMaterial,Raycaster,Vector3,type Object3D,type Material} from 'three'
import type {AssemblyDocument} from '../assembly'
import {tutorialVideoCacheKey} from './video-cache'
import {defaultTutorialVideoSettings} from './config'

export function progressKey(doc:AssemblyDocument){
  return 'tutorial-step:'+tutorialVideoCacheKey(doc,defaultTutorialVideoSettings)
}

export function stepAt(time:number,intro:number,stepDur:number,count:number){
  return Math.max(0,Math.min(count-1,Math.floor((time-intro)/stepDur+1e-8)))
}

// Asset wrappers carry world pose. Their children already use millimetres.
export function measurePart(root:Object3D){
  const local=root.clone(true)
  local.position.setScalar(0)
  local.quaternion.identity()
  const size=new Box3().setFromObject(local,true).getSize(new Vector3())
  return size.toArray().sort((a,b)=>b-a).map(n=>Number(n.toFixed(1))).join(' × ')+' mm'
}

export function guideRole(shot:AssemblyShot|undefined,step:number,index:number,id:string,enabled:boolean){
  if(!enabled||!shot||index>step)return 'normal'
  if(index===step)return 'active'
  return shot.connected.has(id)?'connected':'installed'
}

const activeGlow=new Color(.13,.055,.015)
const connectedGlow=new Color(.015,.075,.14)

export function guideStyle(root:Object3D){
  const materials=new Set<Material>()
  root.traverse(child=>{
    if(child instanceof Mesh||child instanceof LineSegments){
      for(const m of Array.isArray(child.material)?child.material:[child.material])materials.add(m)
    }
  })
  const originals=[...materials].map(m=>({m,opacity:m.opacity,transparent:m.transparent,depthWrite:m.depthWrite,
    emissive:m instanceof MeshStandardMaterial?m.emissive.clone():null}))
  let last='normal'
  return (role:ReturnType<typeof guideRole>)=>{
    if(last===role)return
    last=role
    const faded=role==='installed'
    for(const {m,opacity,transparent,depthWrite,emissive} of originals){
      m.opacity=faded?opacity*.28:opacity
      m.depthWrite=faded?false:depthWrite
      if(m.transparent!==(faded||transparent)){m.transparent=faded||transparent;m.needsUpdate=true}
      if(emissive&&m instanceof MeshStandardMaterial){
        m.emissive.copy(emissive)
        if(role==='active')m.emissive.add(activeGlow)
        if(role==='connected')m.emissive.add(connectedGlow)
      }
    }
  }
}

// Cast from the camera so front-facing surfaces also block the sightline.
export function blockedScore(installed:Object3D[],eye:Vector3,targets:Vector3[]){
  if(!installed.length)return 0
  const ray=new Raycaster()
  let score=0
  for(const [index,target] of targets.entries()){
    const dir=target.clone().sub(eye)
    ray.far=dir.length()-1
    ray.set(eye,dir.normalize())
    if(ray.intersectObjects(installed,true).length)score+=index===0?10:3
  }
  return score
}

// Required length of the frame's short side at the focal plane, in mm.
// Test the endpoints of each linear path segment, including the bend.
export function shotSpan(eye:Vector3,focus:Vector3,aspect:number,bounds:Box3,contacts:Vector3[],offsets:Vector3[]){
  const back=eye.clone().sub(focus)
  const distance=back.length()
  back.normalize()
  const right=new Vector3(back.z,0,-back.x)
  if(right.lengthSq()<1e-10)right.set(1,0,0)
  right.normalize()
  const up=back.clone().cross(right)
  const points=contacts.slice()
  for(let i=0;i<8;i++)points.push(new Vector3(
    i&1?bounds.max.x:bounds.min.x,
    i&2?bounds.max.y:bounds.min.y,
    i&4?bounds.max.z:bounds.min.z))
  let span=Math.max(48,bounds.getSize(new Vector3()).length()*1.55)
  for(const offset of [new Vector3(),...offsets]){
    for(const point of points){
      const rel=point.clone().add(offset).sub(focus)
      const depth=distance-rel.dot(back)
      const half=Math.max(Math.abs(rel.dot(right))/Math.max(1,aspect),Math.abs(rel.dot(up))*Math.min(1,aspect))
      span=Math.max(span,2.5*half*distance/Math.max(.2,depth))
    }
  }
  return span
}
