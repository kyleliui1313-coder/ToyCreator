import {build} from 'esbuild'
import assert from 'node:assert/strict'
import {Vector3,Quaternion,Object3D} from 'three'
await build({entryPoints:['src/tutorial-video/motion.ts'],outfile:'.sites-runtime/motion.mjs',platform:'node',bundle:true,packages:'external',format:'esm'})
const {flight,videoTiming}=await import('./.sites-runtime/motion.mjs')
const item={object:new Object3D(),finalPos:new Vector3(42,10,4),finalQuat:new Quaternion().setFromAxisAngle(new Vector3(0,1,0),1.5)}
const mid=[]
for(const motion of ['brickify','tnt']){
 const t=videoTiming(180,{motion,pace:'normal',showIntroOutro:true})
 assert(t.total<24&&t.total>12)
 const draw=p=>flight(item,motion,new Vector3(),150,31,p)
 draw(-.2);assert(!item.object.visible)
 draw(.5);assert(item.object.visible)
 const pos=item.object.position.clone()
 assert(pos.distanceTo(item.finalPos)>1)
 mid.push(pos)
 draw(1);assert(item.object.position.equals(item.finalPos)&&item.object.quaternion.equals(item.finalQuat))
 draw(.5);assert(pos.equals(item.object.position))
}
assert(mid[0].distanceTo(mid[1])>10)
assert.equal(videoTiming(9,{motion:'guide',pace:'normal',showIntroOutro:true}).total,17.2)
console.log('Motion and timeline tests passed')
