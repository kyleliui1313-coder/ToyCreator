import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {Box3,PerspectiveCamera,Mesh,MeshStandardMaterial,BoxGeometry,Vector3} from 'three'
await build({stdin:{contents:"export * from './src/creator';export * from './src/tutorial-video/guide';export * from './src/tutorial-video/assembly-shots'",resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',packages:'external',outfile:'.sites-runtime/user.mjs'})
const {shotSpan,assemblyShots,guideRole,buildModel,editPart,guideStyle,blockedScore,stepAt,measurePart,progressKey}=await import('./.sites-runtime/user.mjs')
const model=buildModel({kind:'plane',color:'#ff7919'})
const before=structuredClone(model)
const changed=editPart(model,'beam-2',{holes:9,color:'#0000ff'})
assert.equal(changed.instances[2].partId,'40490')
assert.equal(changed.instances[2].color,'#0000ff')
assert.notEqual(changed.id,model.id)
assert.deepEqual(changed.instances.filter((_,i)=>i!==2),model.instances.filter((_,i)=>i!==2))
assert.deepEqual(before,model)
assert.throws(()=>editPart(model,'beam-1',{holes:3}))
assert.throws(()=>editPart(model,'beam-1',{color:'#ffffff',id:'beam-3'}))
assert.throws(()=>editPart(model,'pin-5',{holes:7}))
assert.notEqual(progressKey(model),progressKey(changed))
assert.notEqual(progressKey(model),progressKey({...model,id:'different'}))
const mesh=new Mesh(new BoxGeometry(2,4,6),new MeshStandardMaterial({opacity:.85}))
mesh.position.z=5;mesh.rotation.z=.7;mesh.updateMatrixWorld(true)
assert.equal(measurePart(mesh),'6 × 4 × 2 mm')
const ids=['base','left','right','pin','cap']
const mates=[['base','left'],['left','pin'],['pin','right'],['pin','cap'],['left','pin']]
 .map(([a,b])=>({a:{instanceId:a},b:{instanceId:b}}))
const shots=assemblyShots(ids,mates)
const roles=(step,enabled=true)=>ids.map((id,i)=>guideRole(shots[step],step,i,id,enabled))
const join=['installed','connected','connected','active','normal']
assert.deepEqual(roles(3),join)
assert.deepEqual(roles(4),['installed','installed','installed','connected','active'])
assert.deepEqual(roles(1),['connected','active','normal','normal','normal'])
assert.deepEqual(roles(3),join)
assert.deepEqual(roles(3,false),ids.map(()=>'normal'))
assert.deepEqual(roles(-1,false),ids.map(()=>'normal'))
const style=guideStyle(mesh)
style('installed');assert(mesh.material.transparent&&mesh.material.opacity<.6)
style('active');assert(mesh.material.emissive.getHex()>0)
const active=mesh.material.emissive.clone()
style('connected');assert.equal(mesh.material.opacity,.85);assert(mesh.material.depthWrite)
assert(mesh.material.emissive.b>0&&!active.equals(mesh.material.emissive))
style('installed');assert.equal(mesh.material.emissive.getHex(),0)
style('normal');assert.equal(mesh.material.opacity,.85);assert(!mesh.material.transparent);assert.equal(mesh.material.emissive.getHex(),0)
const origin=new Vector3()
assert(blockedScore([mesh],new Vector3(0,0,10),[origin])>blockedScore([mesh],new Vector3(10,0,0),[origin]))
assert.equal(stepAt(0,1.8,1.4,180),0)
assert.equal(stepAt(4.6,1.8,1.4,180),2)
assert.equal(stepAt(999,1.8,1.4,180),179)
console.log('Guide, measurements, timeline and scoped editing passed')

// The same 8 mm collar should remain legible even outside a large chassis.
const collar=new Box3(new Vector3(-4,-4,-4),new Vector3(4,4,4))
const bend=new Vector3(24,6,12),entry=new Vector3(24,30,18)
const socket=new Vector3(-14,0,0)
for(const aspect of [16/9,1,9/16]){
 for(const distance of [85,320]){
  const eye=new Vector3(0,0,distance)
  const settled=shotSpan(eye,origin,aspect,collar,[socket],[])
  assert(settled<=52&&settled>=32)
  const moving=shotSpan(eye,origin,aspect,collar,[socket],[bend,entry])
  assert(moving>settled)
  const camera=new PerspectiveCamera(36,aspect,.2,20000)
  camera.position.copy(eye);camera.lookAt(origin);camera.updateMatrixWorld()
  camera.zoom=2*distance*Math.tan(Math.PI/10)*Math.min(1,aspect)/moving
  camera.updateProjectionMatrix()
  for(const offset of [origin,bend,entry]){
   for(const v of [collar.min,collar.max,socket]){
    const ndc=v.clone().add(offset).project(camera)
    assert(Math.max(Math.abs(ndc.x),Math.abs(ndc.y))<.87)
   }
  }
 }
}
console.log('Close-up framing passed')

const link=(a,b)=>({a:{instanceId:a},b:{instanceId:b}})
const mirror={axis:2,plane:0,partner:new Map([['l','r'],['r','l']])}
const joined=assemblyShots(['body','cap','l','r'],[link('body','l'),link('cap','l'),link('body','r')],mirror)
assert(joined[1].hold)
assert.equal(joined[2].pairSide,1)
assert.equal(joined[3].pairSide,2)
assert.equal(joined[3].pair,undefined)
const split=assemblyShots(['body','l','mid','r'],[link('body','l'),link('body','r'),link('mid','l')],mirror)
assert.equal(split[1].mirrorStep,4)
assert.equal(split[3].mirrorStep,2)
assert.equal(split[1].pairSide,undefined)
