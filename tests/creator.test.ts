import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {buildModel,editRegion,expandRegion,editPart,localPlan,partsList,stock42036,parsePlan,repaint} from '../src/creator'
import {inspectAssembly} from '../src/save-validation'
import {assemblyConnectivity,validateAssembly} from '../src/assembly'
import catalog from '../public/catalog.json'
globalThis.ProgressEvent??=class extends Event{}
const originalFetch=globalThis.fetch
globalThis.fetch=async url=>typeof url==='string'&&url.startsWith('/')?new Response(readFileSync('public'+url)):originalFetch(url)
import stock from '../src/stock.json'
test('42036 counts repeated submodels and excludes unreferenced files',()=>{
 assert.ok(stock['2780'].length>23)
 assert.equal(stock42036('0 FILE main\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 a.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 a.ldr\n0 FILE a.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 32523.dat\n0 FILE unused')[32523].length,2)
})
for(const name of ['摩托车','机器人','飞机','小狗'])test(name+' has a connected mesh-checked assembly and complete BOM',async()=>{
 const plan=localPlan('红色'+name)
 const doc=validateAssembly(buildModel(plan))
 assert.ok(doc.instances.some(i=>i.color==='#d42432'))
 assert.equal(assemblyConnectivity(doc.instances,doc.connections).groups.length,1)
 assert.deepEqual(await inspectAssembly(doc,catalog),[])
 assert.equal(partsList(doc).reduce((n,p)=>n+p.count,0),doc.instances.length)
 if(name==='摩托车')assert.throws(()=>buildModel(plan,stock),/库存/)
 else {
 const limited=buildModel(plan,stock)
 for(const p of partsList(limited))assert.ok(p.count<=stock[p.partId].filter(c=>c===p.color).length)
 assert.throws(()=>buildModel(plan,{...stock,'2780':[]}),/库存/)
 }
})
test('follow-up edits retain subject and original plan, reject unsupported requests',()=>{
 const before=localPlan('蓝色飞机'),after=localPlan('改为红色',before)
 assert.equal(after.kind,before.kind);assert.notEqual(after.color,before.color)
 assert.throws(()=>localPlan('城堡',before))
 assert.throws(()=>parsePlan({kind:'custom',beams:[[0,0,0,1000,0]]}))
})
test('custom beam drawings use real pins and reject disconnected parts',()=>{
 const plan=parsePlan({kind:'custom',color:'#ff7919',beams:[[0,0,0,4,0],[2,-2,1,2,2]]})
 assert.equal(buildModel(plan).connections.length,2)
 assert.throws(()=>buildModel({...plan,beams:[[0,0,0,4,0],[8,-2,1,8,2]]}))
})

test('palette preserves scoped edits, connections and non-body parts',()=>{
 const plan=localPlan('TCX F1-R')
 const car=editPart(buildModel(plan),'ap1-nose-cone',{color:'#00ff00'})
 const blue=repaint(car,plan,'#1673c9')
 assert.notEqual(blue.id,car.id)
 assert.equal(blue.instances.filter(i=>i.color==='#1673c9').length,4)
 assert.equal(blue.instances.find(i=>i.id==='ap1-nose-cone')?.color,'#00ff00')
 assert.deepEqual(blue.connections,car.connections)
 assert.deepEqual(blue.drivetrain,car.drivetrain)
 assert.equal(car.instances.filter(i=>i.color==='#1673c9').length,0)
 const aircraft=localPlan('黑色飞机')
 const plane=editPart(buildModel(aircraft),'beam-2',{holes:9})
 const yellow=repaint(plane,aircraft,'#f5c928')
 assert.equal(yellow.instances[2].partId,'40490')
 assert.deepEqual(yellow.instances.filter(i=>i.partId==='2780'),plane.instances.filter(i=>i.partId==='2780'))
})

test('F1-R preserves original 180 parts, 249 connections, drivetrain, geometry and copy isolation',async()=>{
 const plan=localPlan('TCX F1-R')
 const car=buildModel(plan)
 const original=JSON.parse(readFileSync('src/f1r.json','utf8'))
 assert.equal(car.instances.length,180)
 assert.equal(car.connections.length,249)
 assert.deepEqual(car.instances,original.instances)
 assert.deepEqual(car.connections,original.connections)
 assert.deepEqual(car.drivetrain,original.drivetrain)
 assert.equal(assemblyConnectivity(car.instances,car.connections).groups.length,1)
 assert.throws(()=>buildModel(plan,stock),/库存/)
 const blue=buildModel(localPlan('改成蓝色',plan))
 assert.notEqual(blue.id,car.id)
 assert.notDeepEqual(blue.instances,car.instances)
 assert.deepEqual(buildModel(plan).instances,original.instances)
 const issues=await inspectAssembly(car,catalog)
 assert.deepEqual(issues.slice(0,3),[])
})

test('region expands one hop and recolors only the chosen instances',()=>{
 const car=buildModel(localPlan('TCX F1-R'))
 const seed=car.instances[0].id
 const ids=expandRegion(car,[seed])
 assert.equal(ids.length,12)
 assert(expandRegion(car,ids).length>ids.length)
 const before=structuredClone(car)
 const {doc,count}=editRegion(car,ids,{color:'#224466'})
 assert.equal(count,ids.length)
 assert.notEqual(doc.id,car.id)
 assert.deepEqual(car,before)
 assert.deepEqual(doc.connections,car.connections)
 for(const [n,i] of doc.instances.entries()){
  assert.deepEqual(i,ids.includes(i.id)?{...car.instances[n],color:'#224466'}:car.instances[n])
 }
 assert.throws(()=>editRegion(doc,ids,{color:'#224466'}),/符合要求/)
 assert.throws(()=>editRegion(car,ids,{color:'#224466'},{}),/套装/)
 assert.throws(()=>editRegion(car,ids,{holes:100}),/孔数/)
 assert.deepEqual(car,before)
})
