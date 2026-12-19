import {createDocument,assemblyConnectivity,validateAssembly,type AssemblyDocument,type PartInstance} from './assembly'
import {connectCoincident} from './placement'
import f1r from './f1r.json'
import bike from './creator-bike.json'

export const names={f1r:'TCX F1-R',bike:'摩托车',robot:'机器人',plane:'飞机',dog:'小狗',custom:'自由造型'}
export type Beam=[number,number,number,number,number]
export type Plan={kind:keyof typeof names,color:string,beams?:Beam[]}
export type Stock=Record<string,string[]>
const ids:Record<number,string>={2:'43857',3:'32523',5:'32316',7:'32524',9:'40490',11:'32525',13:'41239'}
const paints:Record<string,string>={红:'#d42432',蓝:'#1673c9',黄:'#f5c928',绿:'#35a46f',黑:'#242a31',白:'#f1f2f4',橙:'#ff7919',紫:'#8855ce',粉:'#ec719b'}
export const palette = [
 ['红色','#c82428'], ['橙色',paints.橙], ['黄色',paints.黄], ['绿色',paints.绿],
 ['蓝色',paints.蓝], ['紫色',paints.紫], ['白色',paints.白], ['黑色',paints.黑],
] as const

const carBody = new Set(f1r.instances.filter(i=>i.partId.startsWith('ap1-') && i.color==='#c82428').map(i=>i.id))
const bikeBody = new Set(bike.instances.filter(i=>i.color==='#35a46f').map(i=>i.id))

// Recolor a copy of the current assembly so local beam replacements and hardware survive.
export function repaint(source:AssemblyDocument, plan:Plan, color:string){
 const doc=structuredClone(source)
 doc.id=crypto.randomUUID()
 for(const part of doc.instances){
  const body=plan.kind==='f1r'?carBody.has(part.id):plan.kind==='bike'?bikeBody.has(part.id):part.id.startsWith('beam-')
  if(body && part.color.toLowerCase()===plan.color.toLowerCase())part.color=color
 }
 if(!doc.instances.some((part,i)=>part.color!==source.instances[i].color))throw Error('没有可替换的主色，请选中零件单独换色')
 return validateAssembly(doc)
}
export function localPlan(text:string,last?:Plan,imageColor?:string):Plan{
 const kind=/f1[ -]?r|方程式|赛车/i.test(text)?'f1r':/摩托|机车/.test(text)?'bike':/飞机|客机/.test(text)?'plane':/机器人/.test(text)?'robot':/小狗|狗狗|狗子/.test(text)?'dog':undefined
 const paint=paints[text.match(/[红蓝黄绿黑白橙紫粉]/)?.[0]??'']
 if(!kind&&(!last||(!paint&&!imageColor)||!/^[把它请帮我再换成改为一下颜色车身主调的吧红蓝黄绿黑白橙紫粉\s！。]*$/.test(text)))
   throw Error('本地试搭支持 F1-R、摩托车、飞机、机器人和小狗。可以指定颜色或上传图片取色。')
 return {...(kind?{kind}:last!),color:paint??imageColor??(kind==='f1r'?'#c82428':last?.color??'#ff7919')}
}
function part([x,y,,u,v]:Beam){
 return ids[1+Math.abs(x-u)+Math.abs(y-v)]
}
export function parsePlan(value:unknown):Plan{
 const p=value as Plan
 if(!p||!Object.hasOwn(names,p.kind)||!/^#[a-f0-9]{6}$/i.test(p.color))throw Error('请重新描述造型与配色')
 if(p.kind!=='custom')return {kind:p.kind,color:p.color}
 if(!Array.isArray(p.beams)||p.beams.length<2||p.beams.length>32||p.beams.some(b=>!Array.isArray(b)||b.length!==5||
   b.some(n=>!Number.isInteger(n)||Math.abs(n)>32)||!part(b)||(b[0]!==b[3]&&b[1]!==b[4])))throw Error('梁的长度、数量或方向无效')
 return {kind:p.kind,color:p.color,beams:p.beams}
}
// Only count supported straight beams and pins in the referenced MPD hierarchy.
export function stock42036(mpd:string):Stock{
 const files=new Map(mpd.split(/^0 FILE /m).slice(1).map(s=>[s.split('\n')[0].trim().toLowerCase(),s]))
 const colors:Record<string,string>={'0':'#1B2A34','4':'#B40000','72':'#646464','71':'#969696','1':'#1E5AA8'}
 const stock:Stock={}
 function visit(file:string,parent:string){
  for(const line of files.get(file)!.split('\n')){
   if(!line.startsWith('1 '))continue
   const fields=line.trim().split(/\s+/),ref=fields.slice(14).join(' ').toLowerCase(),code=fields[1]==='16'?parent:fields[1]
   if(files.has(ref)){visit(ref,code);continue}
   const id=ref.replace(/\.dat$/,'')
   if(colors[code]&&(id==='2780'||Object.values(ids).includes(id)))(stock[id]??=[]).push(colors[code])
  }
 }
 visit(files.keys().next().value!,'16')
 return stock
}
const drawings:Record<'robot'|'dog'|'plane',Beam[]>={
 plane:[[0,0,0,0,12],[-6,8,1,6,8],[-3,1,1,3,1],[-2,7,0,-2,11],[2,7,0,2,11]],
 robot:[[0,4,0,0,10],[-6,8,1,6,8],[-2,4,1,2,4],[-2,0,0,-2,4],[2,0,0,2,4],[-1,10,1,1,10],[-6,6,0,-6,8],[6,8,0,6,10]],
 dog:[[-3,4,0,3,4],[-2,0,1,-2,4],[2,0,1,2,4],[3,4,1,3,6],[3,6,0,5,6],[-3,4,1,-3,5]]
}
export function buildModel(input:Plan,stock?:Stock){
 const plan=parsePlan(input),doc=createDocument(names[plan.kind])
 if(plan.kind==='f1r'){
  if(stock)throw Error('42036 库存不包含 F1-R 自研件，请切换到自由搭建。')
  const copy=structuredClone(f1r)
  copy.id=doc.id
  for(const part of copy.instances)if(carBody.has(part.id))part.color=plan.color
  return validateAssembly(copy)
 }
 const remaining=stock&&structuredClone(stock)
 function add(i:PartInstance){
  if(remaining){
   const color=remaining[i.partId]?.shift()
   if(!color)throw Error('42036 库存不足，缺少 '+i.partId+'。请切换到全部零件或换个造型。')
   i.color=color
  }
  doc.instances.push(i)
 }
 if(plan.kind==='bike'){
  for(const i of bike.instances)add({...i,color:bikeBody.has(i.id)?plan.color:i.color} as PartInstance)
  doc.connections=structuredClone(bike.connections)
 }else{
  const beams=plan.kind==='custom'?plan.beams!:drawings[plan.kind]
  const cells=new Map<string,number[]>()
  for(const b of beams){
   const [x,y,z,u,v]=b
   add({id:'beam-'+doc.instances.length,partId:part(b),color:plan.color,visible:true,
    position:[4*(x+u),4*(y+v)+4,z*8],rotation:[90,x===u?0:90,0]})
   for(let a=Math.min(x,u);a<=Math.max(x,u);a++)for(let c=Math.min(y,v);c<=Math.max(y,v);c++){
    const key=a+','+c,layers=cells.get(key)??[]
    if(layers.includes(z))throw Error('同层梁重叠')
    layers.push(z);cells.set(key,layers)
   }
  }
  for(const [key,layers] of cells){
   const [x,y]=key.split(',').map(Number)
   for(const z of layers.sort((a,b)=>a-b)){
    if(!layers.includes(z+1))continue
    if(layers.includes(z+2))throw Error('一个孔不能同时装两枚销')
    add({id:'pin-'+doc.instances.length,partId:'2780',position:[8*x,8*y+4,z*8+4],rotation:[0,90,0],color:'#242a31',visible:true})
    doc.connections=connectCoincident(doc,doc.instances.at(-1)!).connections
   }
  }
 }
 if(assemblyConnectivity(doc.instances,doc.connections).groups.length!==1)throw Error('存在没有连接的零件')
 return validateAssembly(doc)
}
export function partsList(doc:AssemblyDocument){
 const result=new Map<string,{partId:string,color:string,count:number}>()
 for(const {partId,color} of doc.instances){
  const row=result.get(partId+color)??{partId,color,count:0}
  row.count++;result.set(partId+color,row)
 }
 return [...result.values()]
}

const tcxBeams:Record<number,string>=Object.fromEntries([2,3,5,7,11,15].map(n=>[n,'tcx-std-bm-'+String(n).padStart(2,'0')]))
export function beamOptions(partId:string){
 const table=[ids,tcxBeams].find(t=>Object.values(t).includes(partId))
 return table?Object.keys(table).map(Number):[]
}

export function localEdit(text:string){
 const color=paints[text.match(/[红蓝黄绿黑白橙紫粉]/)?.[0]??'']??text.match(/#[0-9a-f]{6}/i)?.[0]
 const holes=text.match(/(\d+)\s*孔/)
 return {...(color?{color}:{}),...(holes?{holes:Number(holes[1])}:{})}
}

export function editPart(source:AssemblyDocument,id:string,value:unknown,stock?:Stock){
 if(!value||typeof value!=='object'||Object.keys(value).some(k=>!['color','holes'].includes(k)))throw Error('只能修改所选零件的颜色或直梁孔数')
 const {color,holes}=value as {color?:string;holes?:number}
 const doc=structuredClone(source)
 const item=doc.instances.find(i=>i.id===id)
 if(!item)throw Error('请重新选择零件')
 if(color!==undefined){
   if(typeof color!=='string'||!/^#[0-9a-f]{6}$/i.test(color))throw Error('请指定有效颜色')
   item.color=color
 }
 const options=beamOptions(item.partId)
 if(holes!==undefined&&!options.includes(holes))throw Error(options.length?'可选直梁孔数为 '+options.join('、'):'所选零件不是可替换的直梁')
 const table=item.partId.startsWith('tcx-')?tcxBeams:ids
 if(holes!==undefined&&table[holes]!==item.partId){
   item.partId=table[holes]
   const keep=doc.connections.filter(m=>m.a.instanceId!==id&&m.b.instanceId!==id)
   const next=connectCoincident({...doc,connections:keep},item)
   const neighbors=(assembly:AssemblyDocument)=>assembly.connections.flatMap(m=>
     m.a.instanceId===id?[m.b]:m.b.instanceId===id?[m.a]:[])
   const after=neighbors(next)
   if(neighbors(doc).some(old=>!after.some(n=>n.instanceId===old.instanceId&&n.portId===old.portId))||assemblyConnectivity(doc.instances,next.connections).groups.length!==1)
     throw Error('这个长度会断开连接，请尝试其他孔数')
   doc.connections=next.connections
 }else if(!color||color.toLowerCase()===source.instances.find(i=>i.id===id)!.color.toLowerCase())throw Error('请指定新的颜色或直梁孔数，例如「改成蓝色」或「换成 9 孔梁」')
 if(stock){
   const available=stock[item.partId]?.filter(c=>c.toLowerCase()===item.color.toLowerCase()).length??0
   if(doc.instances.filter(i=>i.partId===item.partId&&i.color.toLowerCase()===item.color.toLowerCase()).length>available)throw Error('套装没有足够的该颜色零件')
 }
 doc.id=crypto.randomUUID()
 return validateAssembly(doc)
}

export function expandRegion(doc:AssemblyDocument,ids:string[]){
 const seed=new Set(ids),next=new Set(ids)
 for(const {a,b} of doc.connections){
  if(seed.has(a.instanceId))next.add(b.instanceId)
  if(seed.has(b.instanceId))next.add(a.instanceId)
 }
 return doc.instances.filter(i=>i.visible&&next.has(i.id)).map(i=>i.id)
}

export function editRegion(source:AssemblyDocument,selection:string[],patch:ReturnType<typeof localEdit>,stock?:Stock){
 const region=new Set(selection)
 const parts=source.instances.filter(i=>region.has(i.id))
 if(!parts.length||parts.length!==region.size)throw Error('请重新选择零件')
 const {color,holes}=patch
 if(color!==undefined&&!/^#[0-9a-f]{6}$/i.test(color))throw Error('请指定有效颜色')
 if(holes===undefined&&!color)throw Error('选区支持批量换色或替换直梁，例如「改成蓝色」')
 let doc=source
 if(holes!==undefined){
  const beams=parts.filter(i=>beamOptions(i.partId).length)
  if(!beams.length)throw Error('选区内没有可替换的直梁')
  for(const i of beams){
   const table=i.partId.startsWith('tcx-')?tcxBeams:ids
   if(table[holes]!==i.partId)doc=editPart(doc,i.id,{holes,color})
  }
 }
 if(color){
  doc=structuredClone(doc)
  for(const i of doc.instances)if(region.has(i.id))i.color=color
 }
 const changed=doc.instances.filter((i,n)=>region.has(i.id)&&(i.color.toLowerCase()!==source.instances[n].color.toLowerCase()||i.partId!==source.instances[n].partId))
 if(!changed.length)throw Error('所选零件已符合要求')
 if(stock)for(const item of changed){
  const matches=(c:string)=>c.toLowerCase()===item.color.toLowerCase()
  if(doc.instances.filter(i=>i.partId===item.partId&&matches(i.color)).length>(stock[item.partId]?.filter(matches).length??0))
    throw Error('套装没有足够的该颜色零件')
 }
 doc.id=crypto.randomUUID()
 return {doc:validateAssembly(doc),count:changed.length}
}
