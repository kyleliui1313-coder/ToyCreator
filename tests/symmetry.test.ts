import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'
import {Vector3} from 'three'
import {buildModel,localPlan} from '../src/creator'
import {quaternion} from '../src/assembly'
import {loadInstanceAsset} from '../src/instance-asset'
import {planProjectAssembly} from '../src/hand-assembly/project-plan'
import {orderStepsByCollisionAsync} from '../src/hand-assembly/collision-plan'
import {assemblyShots} from '../src/tutorial-video/assembly-shots'
import catalog from '../public/catalog.json'
globalThis.ProgressEvent??=class extends Event{}
const fetchAsset=globalThis.fetch
globalThis.fetch=async url=>typeof url==='string'&&url.startsWith('/')?new Response(readFileSync('public'+url)):fetchAsset(url)
const doc=buildModel(localPlan('TCX F1-R'))
const items=[]
for(const step of planProjectAssembly(doc)){
 const i=step.instance,part=catalog.find(p=>p.id===i.partId)!
 const object=await loadInstanceAsset(part,i.bodyScale)
 const finalPos=new Vector3(...i.position),finalQuat=quaternion(i.rotation)
 object.position.copy(finalPos);object.quaternion.copy(finalQuat);object.updateMatrixWorld(true)
 items.push({step,object,finalPos,finalQuat,cacheKey:i.partId+':'+JSON.stringify(i.bodyScale??null),partName:part.name})
}
const {ordered,symmetry,verifiedCount}=await orderStepsByCollisionAsync(items,doc.connections,{connectPromptly:true,budgetMs:80})
const ids=ordered.map(it=>it.step.instance.id)
const shots=assemblyShots(ids,doc.connections,symmetry)
const rows=ordered.map(({step:{instance:p}},i)=>({
 n:i+1,other:ids.indexOf(symmetry?.partner.get(p.id)??'')+1,part:p.partId,pos:p.position,id:p.id,
 links:[...shots[i].connected].map(k=>ids.indexOf(k)+1),pair:shots[i].pairSide,hold:shots[i].hold,join:shots[i].joining.length
}))
writeFileSync('.sites-runtime/step-order.json',JSON.stringify(rows))
console.log({verifiedCount,axis:symmetry?.axis,pairs:symmetry?.partner.size/2,adjacent:rows.filter(r=>r.other===r.n+1).length})
console.log(rows.filter(r=>r.other>r.n+1).map(r=>r.n+'-'+r.other+' '+r.part).join(', '))
assert.equal(verifiedCount,180)
assert.equal(new Set(ids).size,180)

assert(ordered.every(it=>it.collisionFree))
assert.equal(symmetry?.partner.size,148)
const wings=rows.filter(r=>r.part==='ap1-f1-aero-winglet')
assert.equal(wings.length,2)
assert.equal(wings[1].n-wings[0].n,1,'Mirror winglets should install together')
assert(rows.filter(r=>r.other===r.n+1).length>=64)

for(const row of rows){
 if(!row.other)continue
 assert(Math.abs(row.other-row.n)<=5,'Too many unrelated steps between mirrors')
 assert.equal(shots[row.n-1].mirrorStep,row.other)
 if(row.other>row.n+1){
  const other=rows[row.other-1]
  assert(rows.slice(row.n,row.other-1).some(r=>r.links.includes(row.n)||other.links.includes(r.n)),
    'Mirror steps separated without an intervening connection')
 }
 if(row.n+1===row.other){
  assert.equal(row.pair,1)
  assert.equal(rows[row.other-1].pair,2)
  assert(row.pos[symmetry!.axis]<rows[row.other-1].pos[symmetry!.axis])
 }
}
