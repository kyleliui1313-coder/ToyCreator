import {CatmullRomCurve3,Euler,Quaternion,Vector3,type Object3D} from 'three'
import {videoPaces,type TutorialVideoSettings} from './config'

export const motions={guide:'逐步教学',brickify:'Brickify · 环绕飞入',tnt:'TNTViewer · 弧线翻转'}
export type Motion=keyof typeof motions
export function videoTiming(n:number,s:TutorialVideoSettings){
 const intro=s.showIntroOutro?1.8:0,outro=s.showIntroOutro?2.8:0
 const stepDur=videoPaces[s.pace].stepSeconds*(s.motion==='guide'?1:Math.max(.055,Math.min(.24,3/Math.max(1,n)**.8)))
 const fly=s.motion==='guide'?stepDur:s.motion==='brickify'?.6:.86
 const duration=Math.max(0,n-1)*stepDur+fly
 return {intro,stepDur,outro,fly,duration,total:Math.max(.1,intro+duration+outro)}
}
// MIT adaptations. See public/licenses/{Brickify,TNTViewer}-MIT.txt.
// yomboprime/TNTViewer@9cd66e7 examples/src/tnt/tnt_main.js, curvePositions and tCurve.
const curve=new CatmullRomCurve3([new Vector3(),new Vector3(.25,.38,0),new Vector3(.75,.62,0),new Vector3(1,1,0)])
type Part={object:Object3D;finalPos:Vector3;finalQuat:Quaternion}
export function flight({object,finalPos,finalQuat}:Part,style:'brickify'|'tnt',center:Vector3,span:number,i:number,t:number){
 object.visible=t>=0
 if(!object.visible)return
 object.scale.setScalar(1)
 if(t>=1){object.position.copy(finalPos);object.quaternion.copy(finalQuat);return}
 let seed=Math.imul(i+1,2654435761)
 const rnd=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296)
 const start=finalPos.clone()
 let u:number,tilt:number
 if(style==='brickify'){
  // hamnaanaa/brickify@1564bb3 pipeline/make_viewer.py, radial stagger and tilted cubic landing.
  const dir=finalPos.clone().sub(center).setY(0)
  if(dir.lengthSq()<1)dir.set(1,0,0)
  dir.normalize()
  start.x+=dir.x*span*(.22+rnd()*.15)
  start.y+=span*(.28+rnd()*.18)
  start.z+=dir.z*span*(.22+rnd()*.15)
  u=1-(1-t)**3
  tilt=.9
 }else{
  // Repeatable staging positions replace TNTViewer's interactive physics scene.
  const a=i*2.39996
  start.set(center.x+Math.cos(a)*span*.63,center.y-span*.07,center.z+Math.sin(a)*span*.48)
  u=curve.getPoint(t).y
  tilt=3.6
 }
 object.position.lerpVectors(start,finalPos,u)
 if(style==='tnt')object.position.y+=start.distanceTo(finalPos)*(.25-(u-.5)**2)
 const q=new Quaternion().setFromEuler(new Euler((rnd()-.5)*tilt,(rnd()-.5)*tilt,(rnd()-.5)*tilt)).multiply(finalQuat)
 object.quaternion.slerpQuaternions(q,finalQuat,u)
}
