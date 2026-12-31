import {version} from '../package.json'
import {lazy,Suspense,useEffect,useRef,useState} from 'react'
import {ArrowUp,ArrowUpRight,Boxes,Check,CheckCircle2,ChevronDown,Expand,Film,Focus,FolderOpen,
 Grid3X3,ImagePlus,LayoutGrid,Layers2,List,LoaderCircle,Magnet,MousePointer2,Puzzle,Redo2,Save,Sparkles,Undo2,Wrench,X} from 'lucide-react'
import Plugins from './Plugins'
import AssemblyPanel from './AssemblyPanel'
import StagePill from './StagePill'
import DesktopWindowControls from './DesktopWindowControls'
import {desktopRuntime,invoke} from './desktop-runtime'
import {useTheme,ThemeToggle} from './theme'
import {listProjects,persistProject} from './project-store'
import {CreatorViewport} from './CreatorViewport'
import inventory42036 from './stock.json'
import {editRegion,expandRegion,editPart,localEdit,beamOptions,buildModel,localPlan,names,palette,parsePlan,partsList,repaint,type Plan} from './creator'
import {validateForSave,type ValidationIssue} from './save-validation'
import type {Part,ViewName} from './types'
import {createDocument,freePorts,preferredSource,type AssemblyDocument,type Mate,type PartInstance,type Vec3} from './assembly'
import {portsForPart} from './connection-catalog'
import {relocateRigid,removeGroupMembers,rotateRigid} from './fixed-groups'
import {connectCoincident} from './placement'
import {assemblyParts,mirrorInstance} from './mirror'
import './creator.css'

const Sprue=lazy(()=>import('./sprue/SprueDialog'))
const Video=lazy(()=>import('./tutorial-video/TutorialVideo'))
const CreatorModelPanel=lazy(()=>import('./CreatorModelPanel'))
type Result={doc:AssemblyDocument,plan:Plan,text:string,limited:boolean}
async function photo(file:File){
 if(file.size>10000000)throw Error('请选择 10 MB 以内的图片')
 const bitmap=await createImageBitmap(file)
 const canvas=document.createElement('canvas'),ratio=Math.min(1,1024/Math.max(bitmap.width,bitmap.height))
 canvas.width=Math.max(1,Math.round(bitmap.width*ratio));canvas.height=Math.max(1,Math.round(bitmap.height*ratio))
 const ctx=canvas.getContext('2d')!
 ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close()
 const image=canvas.toDataURL('image/jpeg',.85)
 const data=ctx.getImageData(0,0,canvas.width,canvas.height).data
 const buckets=new Map<string,number>()
 for(let i=0;i<data.length;i+=16){
  const rgb=[data[i],data[i+1],data[i+2]]
  const color='#'+rgb.map(v=>(Math.floor(v/32)*32+16).toString(16)).join('')
  const weight=1+Math.max(...rgb)-Math.min(...rgb)
  buckets.set(color,(buckets.get(color)??0)+weight)
 }
 return {image,color:[...buckets].sort((a,b)=>b[1]-a[1])[0][0]}
}
export default function Creator({onReady}:{onReady:(failed?:boolean)=>void}){
 const host=useRef<HTMLDivElement>(null),engine=useRef<CreatorViewport|null>(null),input=useRef<HTMLInputElement>(null)
 const conversation=useRef<HTMLDivElement>(null)
 const [future,setFuture]=useState<Result[]>([])
 const [catalog,setCatalog]=useState<Part[]>([]),[online,setOnline]=useState(false)
 const [limited,setLimited]=useState(false),[text,setText]=useState(''),[attachment,setAttachment]=useState<Awaited<ReturnType<typeof photo>>>()
 const [result,setResult]=useState<Result>(),[history,setHistory]=useState<Result[]>([])
 const [status,setStatus]=useState('正在加载零件…'),[error,setError]=useState(''),[list,setList]=useState(false)
 const [saving,setSaving]=useState(false),[saved,setSaved]=useState('')
 const [outlined,setOutlined]=useState(true)
 const [camPulse,setCamPulse]=useState({undo:0,redo:0,fit:0})
 const job=useRef<AbortController|null>(null),intent=useRef<Plan|undefined>(undefined)
 const [tool,setTool]=useState<'sprue'|'tutorial'|'plugins'|'creator-model'>()
 const [activeModelPlugin,setActiveModelPlugin]=useState<import('./external-plugins').ExternalPlugin>()
 const close=()=>setTool(undefined)
 const pending=useRef('')
 const [selection,setSelection]=useState<string[]>([])
 const [activePortId,setActivePortId]=useState<string|null>(null)
 const [picking,setPicking]=useState(false)
 const [preview,setPreview]=useState<{next:Result,ids:string[],count:number,original:boolean}>()
 const [buildMode,setBuildMode]=useState(false)
 const [snapEnabled,setSnapEnabled]=useState(true)
 const [showGrid,setShowGrid]=useState(true)
 const [gridSize,setGridSize]=useState(8)
 const [explodeView,setExplodeView]=useState(false)
 const [hoverHint,setHoverHint]=useState<string|null>(null)
 const [buildIssues,setBuildIssues]=useState<ValidationIssue[]>([])
 const [checkingIssues,setCheckingIssues]=useState(false)
 const dragPartRef=useRef<Part|null>(null)
 const resultRef=useRef<Result|undefined>(undefined)
 const catalogRef=useRef<Part[]>([])
 const onMoveRef=useRef<(moved:PartInstance,connection?:Mate,memberIds?:string[])=>void>(()=>{})
 resultRef.current=result
 catalogRef.current=catalog
 const target=selection[0]??null
 const multi=selection.length>1
 const [dimensions,setDimensions]=useState<Record<string,string>>({})
 const selected=result?.doc.instances.find(i=>i.id===target)
 const busy=!!status||saving||!!preview
 const booting=useRef(true)
 const color=multi&&result?.doc.instances.some(i=>selection.includes(i.id)&&i.color!==selected?.color)?undefined:(selected?.color??result?.plan.color)?.toLowerCase()
 const paintLabel=multi?'选区配色':selected?'零件配色':result?.plan.kind==='f1r'?'车身配色':'主体配色'
 const partName=(id:string)=>catalog.find(c=>c.id===id)?.name??id
 function remember(next:Result){
  if(result)setHistory(h=>[...h.slice(-9),result])
  setFuture([])
  setResult(next)
  intent.current=next.plan
 }
 function selectTarget(id:string|null){
  if(id!==null)setList(false)
  if(!id)setPicking(false)
  engine.current?.selectInstance(id)
 }
 function openTool(next:'sprue'|'tutorial'){
  selectTarget(null)
  setList(false)
  setTool(next)
 }
 function openList(){
  if(list){setList(false);return}
  selectTarget(null)
  const sizes:Record<string,string>={}
  for(const i of result?.doc.instances??[]){
   sizes[i.partId]??=engine.current?.partDimensions(i.id)??''
  }
  setDimensions(sizes);setList(true)
 }
 useEffect(()=>{
  const controller=new AbortController(),signal=controller.signal
  if(desktopRuntime())void invoke<boolean>('configured').then(setOnline).catch(()=>{})
  try{
   engine.current=new CreatorViewport(host.current!)
   engine.current.onSelection=(id,portId,ids)=>{
    setSelection(id?[id,...(ids??[]).filter(i=>i!==id)]:[])
    setActivePortId(portId??null)
    if(!id)setPicking(false)
   }
   engine.current.onHoverTarget=label=>setHoverHint(label)
   engine.current.onMove=(moved,connection,memberIds)=>onMoveRef.current(moved,connection,memberIds)
  }
  catch{setError('请启用 WebGL 以使用三维画布');setStatus('');return}
  fetch('/catalog.json',{signal}).then(r=>r.json()).then(parts=>{
   if(signal.aborted)return
   if(!Array.isArray(parts)||!parts.length)throw Error('零件库为空')
   setCatalog(parts)
   void generate(names.f1r,parts,true,true)
  }).catch(()=>{if(!signal.aborted){setStatus('');setError('零件加载失败，请刷新重试')}})
  return ()=>{controller.abort();job.current?.abort();engine.current?.dispose();engine.current=null}
 },[])
 useEffect(()=>{
  if(booting.current&&!status){
   booting.current=false
   onReady(!!error)
  }
 },[status,error,onReady])
 useEffect(()=>{
  const el=conversation.current
  if(el)el.scrollTop=el.scrollHeight
 },[result])

 useEffect(()=>{
  if(engine.current){
   engine.current.regionPicking=picking&&!buildMode
   engine.current.selectionEnabled=!preview
  }
 },[picking,preview,buildMode])

 useEffect(()=>{
  const viewer=engine.current
  if(!viewer)return
  viewer.setMode(buildMode?(explodeView?'explode':'build'):'view')
  viewer.setGrid(buildMode&&showGrid,gridSize)
  viewer.setMoveOptions(showGrid,gridSize,snapEnabled)
  if(!buildMode){
   setExplodeView(false)
   setHoverHint(null)
   setBuildIssues([])
   viewer.setProblemIssues([])
  }
 },[buildMode,explodeView,showGrid,gridSize,snapEnabled])

 async function previewRegion(prompt:string,patch:ReturnType<typeof localEdit>){
  const viewer=engine.current
  if(!viewer||!result||busy)return
  setError('');setStatus('正在检查选区…')
  try{
   const {doc,count}=editRegion(result.doc,selection,patch,result.limited?inventory42036:undefined)
   if(patch.holes!==undefined){
    const {issues}=await validateForSave(doc)
    if(issues.length)throw Error(issues[0].message)
   }
   if(!await viewer.sync(doc,catalog))return
   selectTarget(null)
   setPreview({next:{...result,doc,text:'局部修改 '+count+' 件 · '+prompt},ids:selection,count,original:false})
  }catch(e){
   setError((e as Error).message)
   await viewer.sync(result.doc,catalog)
   viewer.selectRegion(selection)
  }finally{setStatus('')}
 }

 async function review(action:'compare'|'apply'|'cancel'){
  const viewer=engine.current
  if(!viewer||!preview||!result||status)return
  const original=action==='compare'?!preview.original:action==='cancel'
  setStatus('正在更新预览…')
  try{
   if(original!==preview.original&&!await viewer.sync(original?result.doc:preview.next.doc,catalog))return
   if(action==='compare'){setPreview({...preview,original});return}
   if(action==='apply'){
    remember(preview.next);setText('');setAttachment(undefined)
   }else viewer.selectRegion(preview.ids)
   setPreview(undefined)
  }catch(e){setError((e as Error).message)}
  finally{setStatus('')}
 }

 async function applyPaint(label:string,paint:string){
  const viewer=engine.current
  if(!result||!viewer||busy||limited||result.limited||paint===color)return
  if(multi)return previewRegion(label,{color:paint})
  setError('')
  setStatus('正在换色…')
  try{
   const doc=selected?editPart(result.doc,selected.id,{color:paint}):repaint(result.doc,result.plan,paint)
   const plan=selected?result.plan:{...result.plan,color:paint}
   // No geometry changed. The existing validation remains applicable; save rechecks the document.
   if(!await viewer.sync(doc,catalog))return
   remember({...result,doc,plan,text:(selected?partName(selected.partId):paintLabel)+' · '+label})
   setList(false)
  }catch(e){setError((e as Error).message)}
  finally{setStatus('')}
 }
 async function modify(prompt:string){
  const viewer=engine.current
  if(!viewer||!result||!selected||busy)return
  if(multi)return previewRegion(prompt,{...localEdit(prompt),...(attachment?{color:attachment.color}:{})})
  job.current?.abort()
  const controller=job.current=new AbortController()
  const {signal}=controller
  setError('');setStatus('正在修改所选零件…')
  const reference=attachment
  try{
   const patch=online?await invoke('design',{request:{
    mode:'editPart',text:prompt,part:{name:partName(selected.partId),partId:selected.partId,color:selected.color},
    allowedHoles:beamOptions(selected.partId),image:attachment?.image
   }}):{...localEdit(prompt),...(reference?{color:reference.color}:{})}
   if(signal.aborted)return
   const doc=editPart(result.doc,selected.id,patch,result.limited?inventory42036:undefined)
   const {issues}=await validateForSave(doc)
   if(signal.aborted)return
   if(issues.length)throw Error(issues[0].message)
   if(!await viewer.sync(doc,catalog)||signal.aborted)return
   remember({...result,doc,text:partName(selected.partId)+' · '+prompt})
   setText('');setAttachment(undefined);setList(false)
   selectTarget(selected.id)
  }catch(e){
   if(!signal.aborted){
    setError((e as Error).message)
    await viewer.sync(result.doc,catalog)
   }
  }finally{if(!signal.aborted)setStatus('')}
 }
 async function generate(prompt:string,parts=catalog,initial=false,example=false){
  const viewer=engine.current
  if(!viewer||!parts.length||saving)return
  job.current?.abort()
  const controller=job.current=new AbortController(),signal=controller.signal
  selectTarget(null);setList(false);setError('');setStatus(example?'正在载入 TCX F1-R…':'正在设计…')
  const previous=intent.current??result?.plan
  const image=initial||example?undefined:attachment
  if(!initial){setText('');setAttachment(undefined)}
  let candidate:unknown=previous,problem=''
  const ai=online&&!initial&&!example&&!/f1[ -]?r/i.test(prompt)
  const context=pending.current
  if(ai)pending.current=[context,prompt].filter(Boolean).join('\n').slice(-2400)
  try{
   const inventory=limited&&!example?inventory42036:undefined
   for(let attempt=0;attempt<(ai?3:1);attempt++){
    if(ai){
     candidate=await invoke('design',{request:{text:prompt,pending:context,previous:candidate,image:image?.image,error:problem,
      stock:inventory&&Object.fromEntries(Object.entries(inventory).map(([id,c])=>[id,c.length]))}})
    }else candidate=localPlan(prompt,previous,image?.color)
    if(signal.aborted)return
    try{
     const plan=parsePlan(candidate)
     intent.current=plan
     const doc=buildModel(plan,inventory)
     setStatus('正在检查连接和碰撞…')
     const synced=await viewer.sync(doc,parts)
     if(signal.aborted)return
     if(!synced){setStatus('');return}
     if(initial)viewer.fit()
     else viewer.fitSmooth()
     const {issues}=await validateForSave(doc)
     if(signal.aborted)return
     if(issues.length)throw Error(issues.slice(0,3).map(i=>i.message).join('，'))
     if(example)setLimited(false)
     remember({doc,plan,limited:!!inventory,text:initial?'':prompt||'参考图片'})
     pending.current='';setStatus('');return
    }catch(e){
     if(signal.aborted)return
     problem=(e as Error).message
     if(!ai||attempt===2)throw e
     setStatus('正在修复结构 · '+(attempt+1)+'/2')
    }
   }
  }catch(e){
   if(signal.aborted)return
   pending.current=''
   intent.current=result?.plan
   if(result){await viewer.sync(result.doc,parts);if(signal.aborted)return;viewer.fit()}
   setError((e as Error).message);setStatus('')
   if(!initial){setText(t=>t||prompt);if(image)setAttachment(a=>a??image)}
  }
 }
 async function stepHistory(redo=false){
  const next=(redo?future:history).at(-1),viewer=engine.current
  if(!next||!result||!viewer||busy)return
  selectTarget(null);setList(false);setError('');setStatus(redo?'正在重做…':'正在撤销…')
  try{
   if(!await viewer.sync(next.doc,assemblyParts(catalog,next.doc)))return
   if(next.plan.kind!==result.plan.kind||next.plan.kind==='custom')viewer.fitSmooth()
   setHistory(redo?[...history,result]:history.slice(0,-1))
   setFuture(redo?future.slice(0,-1):[...future,result])
   setResult(next);setLimited(next.limited);intent.current=next.plan
  }catch(e){setError((e as Error).message)}
  finally{setStatus('')}
 }
 async function save(){
  if(!result)return
  if(multi)selectTarget(null)
  setSaving(true)
  try{const {doc,...meta}=result;localStorage.setItem('design-'+doc.id,JSON.stringify(meta));await persistProject(result.doc,true,engine.current?.screenshot());setSaved(result.doc.id)}
  catch(e){setError((e as Error).message)}
  finally{setSaving(false)}
 }
 const {theme,toggleTheme}=useTheme()
 const [projects,setProjects]=useState<Awaited<ReturnType<typeof listProjects>>>()
 async function openProject(doc:AssemblyDocument){
  if(!engine.current)return
  job.current?.abort()
  setProjects(undefined);setError('');setStatus('正在打开…')
  try{
   const meta=JSON.parse(localStorage.getItem('design-'+doc.id)??'null')
   if(!meta)throw Error('缺少设计记录')
   selectTarget(null);setList(false)
   if(await engine.current.sync(doc,catalog)){
    engine.current.fitSmooth();intent.current=meta.plan;setResult({...meta,doc});setLimited(meta.limited);setSaved(doc.id);setHistory([]);setFuture([])
   }
  }catch(e){
   setError((e as Error).message)
   if(result)await engine.current.sync(result.doc,catalog)
  }finally{setStatus('')}
 }
 function openF1(){
  setProjects(undefined)
  void generate(names.f1r,catalog,false,true)
 }
 async function loadExternalDoc(doc:AssemblyDocument,label:string,primaryColor?:string){
  const viewer=engine.current
  if(!viewer||!catalog.length)return
  job.current?.abort()
  selectTarget(null);setList(false);setError('');setStatus('正在载入并校验模型…')
  try{
   if(!await viewer.sync(doc,assemblyParts(catalog,doc)))return
   viewer.fitSmooth()
   const {issues}=await validateForSave(doc)
   if(issues.length)throw Error(issues.slice(0,3).map(i=>i.message).join('，'))
   const nextPlan:Plan={kind:'custom',color:primaryColor||'#ff7919'}
   intent.current=nextPlan
   setLimited(false)
   remember({doc,plan:nextPlan,limited:false,text:label})
  }catch(e){
   setError(e instanceof Error?e.message:'模型载入失败')
   if(result)await viewer.sync(result.doc,assemblyParts(catalog,result.doc))
   throw e
  }finally{setStatus('')}
 }

 async function commitBuildDoc(nextDoc:AssemblyDocument,label:string,selectId?:string|null){
  const viewer=engine.current
  const parts=catalogRef.current
  if(!viewer||!parts.length)return
  const current=resultRef.current
  setError('')
  try{
   const synced=await viewer.sync(nextDoc,assemblyParts(parts,nextDoc))
   if(!synced)return
   setBuildIssues([])
   viewer.setProblemIssues([])
   const nextPlan:Plan={kind:'custom',color:current?.plan.color||'#ff7919'}
   remember({doc:nextDoc,plan:nextPlan,limited:false,text:label})
   if(selectId!==undefined)viewer.selectInstance(selectId)
  }catch(e){
   setError(e instanceof Error?e.message:'装配更新失败')
   if(current)await viewer.sync(current.doc,assemblyParts(parts,current.doc))
  }
 }

 onMoveRef.current=(moved,connection,memberIds)=>{
  const current=resultRef.current
  if(!current)return
  const ids=memberIds?.length?memberIds:[moved.id]
  try{
   let nextDoc=relocateRigid(current.doc,moved,ids,connection)
   const updated=nextDoc.instances.find(i=>i.id===moved.id)
   if(updated)nextDoc=connectCoincident(nextDoc,updated)
   void commitBuildDoc(nextDoc,'自主装配 · 移动零件',moved.id)
  }catch(e){
   setError(e instanceof Error?e.message:'移动失败')
   if(engine.current)void engine.current.sync(current.doc,assemblyParts(catalogRef.current,current.doc))
  }
 }

 async function placePartAt(part:Part,x:number,y:number,explicitPort?:string){
  const viewer=engine.current
  const current=resultRef.current
  if(!viewer||!current||busy)return
  if(explodeView)setExplodeView(false)
  viewer.setPlacementBusy(true)
  setError('')
  try{
   const {instance,connection}=await viewer.place(part,x,y,gridSize,snapEnabled,explicitPort)
   let nextDoc:AssemblyDocument={
    ...current.doc,
    instances:[...current.doc.instances,instance],
    connections:[...current.doc.connections,...(connection?[connection]:[])],
   }
   nextDoc=connectCoincident(nextDoc,instance)
   await commitBuildDoc(nextDoc,'自主装配 · 添加 '+part.name,instance.id)
  }catch(e){
   setError(e instanceof Error?e.message:'放置零件失败')
  }finally{
   viewer.setPlacementBusy(false)
  }
 }

 function handleQuickPlace(part:Part){
  const viewer=engine.current
  const current=resultRef.current
  const canvas=host.current?.querySelector('canvas')
  if(!viewer||!current||!canvas||busy)return
  const rect=canvas.getBoundingClientRect()
  const cx=rect.left+rect.width/2,cy=rect.top+rect.height/2
  let targetPort:string|undefined
  if(selected&&snapEnabled){
   const free=freePorts(selected,current.doc.instances,current.doc.connections)
   const partPorts=portsForPart(part.id)
   const sibPorts=portsForPart(selected.partId)
   if(activePortId){
    const p=free.find(fp=>fp.id===activePortId)
    if(p&&preferredSource(partPorts,p,sibPorts,part.id,selected.partId))targetPort=p.id
   }
   if(!targetPort){
    const compat=free.find(fp=>preferredSource(partPorts,fp,sibPorts,part.id,selected.partId))
    if(compat)targetPort=compat.id
   }
  }
  void placePartAt(part,cx,cy,targetPort)
 }

 async function handleNewBlank(){
  if(busy)return
  if(result?.doc.instances.length&&!window.confirm('清空当前画布并新建空白装配？'))return
  setExplodeView(false)
  const blank=createDocument('自建作品')
  await commitBuildDoc(blank,'新建空白装配',null)
  engine.current?.fit('perspective')
 }

 async function handleValidateBuild(){
  if(!result||checkingIssues)return
  setCheckingIssues(true);setError('')
  try{
   const {issues}=await validateForSave(result.doc)
   setBuildIssues(issues)
   engine.current?.setProblemIssues(issues)
   if(!issues.length)setError('')
  }catch(e){
   setError(e instanceof Error?e.message:'校验失败')
  }finally{
   setCheckingIssues(false)
  }
 }

 function handleRotateBuild(axis:0|1|2,deltaDeg:number){
  if(!result||!selected||busy)return
  const pivot=(selection.length>1?engine.current?.membersCenter(selection):undefined)??selected.position
  const nextVal=((selected.rotation[axis]+deltaDeg)%360+360)%360
  try{
   let nextDoc=rotateRigid(result.doc,selected.id,selection,axis,nextVal,pivot)
   for(const id of selection){
    const inst=nextDoc.instances.find(i=>i.id===id)
    if(inst)nextDoc=connectCoincident(nextDoc,inst)
   }
   void commitBuildDoc(nextDoc,'自主装配 · 旋转零件',selected.id)
  }catch(e){setError(e instanceof Error?e.message:'旋转失败')}
 }

 function handleSetTransformBuild(axis:0|1|2,value:number,kind:'position'|'rotation'){
  if(!result||!selected||busy)return
  try{
   let nextDoc:AssemblyDocument
   if(kind==='position'){
    const position=[...selected.position] as Vec3
    position[axis]=value
    nextDoc=relocateRigid(result.doc,{...selected,position},selection)
   }else{
    const pivot=(selection.length>1?engine.current?.membersCenter(selection):undefined)??selected.position
    nextDoc=rotateRigid(result.doc,selected.id,selection,axis,value,pivot)
   }
   const updated=nextDoc.instances.find(i=>i.id===selected.id)
   if(updated)nextDoc=connectCoincident(nextDoc,updated)
   void commitBuildDoc(nextDoc,'自主装配 · 调整位姿',selected.id)
  }catch(e){setError(e instanceof Error?e.message:'调整失败')}
 }

 function handleDuplicateBuild(){
  if(!result||!selection.length||busy)return
  const idSet=new Set(selection)
  const idMap=new Map<string,string>()
  const clones:PartInstance[]=result.doc.instances.filter(i=>idSet.has(i.id)).map(i=>{
   const id=crypto.randomUUID()
   idMap.set(i.id,id)
   return {...i,id,position:[i.position[0]+gridSize,i.position[1],i.position[2]] as Vec3}
  })
  const internalMates:Mate[]=result.doc.connections
   .filter(m=>idSet.has(m.a.instanceId)&&idSet.has(m.b.instanceId))
   .map(m=>({...m,id:crypto.randomUUID(),a:{...m.a,instanceId:idMap.get(m.a.instanceId)!},b:{...m.b,instanceId:idMap.get(m.b.instanceId)!}}))
  let nextDoc:AssemblyDocument={
   ...result.doc,
   instances:[...result.doc.instances,...clones],
   connections:[...result.doc.connections,...internalMates],
  }
  for(const c of clones)nextDoc=connectCoincident(nextDoc,c)
  void commitBuildDoc(nextDoc,'自主装配 · 复制 '+clones.length+' 件',clones[0]?.id??null)
 }

 function handleMirrorBuild(){
  if(!result||!selection.length||busy)return
  const idSet=new Set(selection)
  const mirrored=result.doc.instances.filter(i=>idSet.has(i.id)).map(i=>mirrorInstance(i,0,0))
  let nextDoc:AssemblyDocument={
   ...result.doc,
   instances:[...result.doc.instances,...mirrored],
  }
  for(const m of mirrored)nextDoc=connectCoincident(nextDoc,m)
  void commitBuildDoc(nextDoc,'自主装配 · 镜像 '+mirrored.length+' 件',mirrored[0]?.id??null)
 }

 function handleDisconnectBuild(){
  if(!result||!selection.length||busy)return
  const idSet=new Set(selection)
  const nextDoc:AssemblyDocument={
   ...result.doc,
   connections:result.doc.connections.filter(m=>!idSet.has(m.a.instanceId)&&!idSet.has(m.b.instanceId)),
  }
  void commitBuildDoc(nextDoc,'自主装配 · 断开连接',selected?.id??null)
 }

 function handleDeleteBuild(){
  if(!result||!selection.length||busy)return
  const nextDoc=removeGroupMembers(result.doc,selection)
  void commitBuildDoc(nextDoc,'自主装配 · 删除 '+selection.length+' 件',null)
 }

 function handleColorBuild(label:string,hex:string){
  if(!result||!selection.length||busy)return
  const idSet=new Set(selection)
  const nextDoc:AssemblyDocument={
   ...result.doc,
   instances:result.doc.instances.map(i=>idSet.has(i.id)?{...i,color:hex}:i),
  }
  void commitBuildDoc(nextDoc,'自主装配 · 换色 '+label,selected?.id??null)
 }

 function setCameraView(view:ViewName){
  engine.current?.fitSmooth(view)
 }
 const done=result&&saved===result.doc.id
 useEffect(()=>{
  function onKey(e:KeyboardEvent){
   if(e.defaultPrevented||e.isComposing||tool)return
   if(preview&&e.key==='Escape'){void review('cancel');return}
   if(busy)return
   if(e.key==='Escape'){
    if(projects)setProjects(undefined)
    else if(list)setList(false)
    else if(target!==null)selectTarget(null)
    return
   }
   if(projects)return
   const typing=e.target instanceof HTMLTextAreaElement||e.target instanceof HTMLInputElement||e.target instanceof HTMLSelectElement
   const key=e.key.toLowerCase()
   if((e.ctrlKey||e.metaKey)&&!e.altKey){
    if(key==='s'){
     e.preventDefault()
     if(!done)void save()
    }else if((key==='z'||key==='y')&&!typing){
     e.preventDefault()
     void stepHistory(key==='y'||e.shiftKey)
    }else if(buildMode&&key==='d'&&!typing&&selection.length){
     e.preventDefault()
     handleDuplicateBuild()
    }
    return
   }
   if(buildMode&&!typing&&!e.altKey){
    if(key==='r'&&selected){
     e.preventDefault()
     handleRotateBuild(e.shiftKey?0:1,90)
    }else if((e.key==='Delete'||e.key==='Backspace')&&selection.length){
     e.preventDefault()
     handleDeleteBuild()
    }else if(key==='g'){
     e.preventDefault()
     setSnapEnabled(s=>!s)
    }
   }
  }
  window.addEventListener('keydown',onKey)
  return ()=>window.removeEventListener('keydown',onKey)
 })
 return <main className="workbench-ui">
  <header className="workbench-header" data-tauri-drag-region>
   <span className="workbench-wordmark" data-tauri-drag-region>ToyCreator <small className="tc-version">{version}</small></span>
   <button className="button" disabled={busy} onClick={()=>void listProjects().then(setProjects).catch(e=>setError(e.message))}><FolderOpen size={16}/>我的作品</button>
   <button className="button" aria-label="AI 造车" title="内置离线 AI 造车（Creator 1）" disabled={busy||!catalog.length} onClick={()=>{selectTarget(null);setList(false);setActiveModelPlugin(undefined);setTool('creator-model')}}><Sparkles size={16}/>AI 造车</button>
   <button className={'button'+(buildMode?' is-active':'')} aria-label="自主装配" aria-pressed={buildMode} title="切换到自主装配模式，自由添加、拖拽吸附和修改零件" disabled={busy||!catalog.length} onClick={()=>{setList(false);setBuildMode(m=>!m)}}><Wrench size={16}/>自主装配</button>
   <span className="project" data-tauri-drag-region/>
   <button className="button" aria-label="插件" title="插件" disabled={busy} onClick={()=>setTool('plugins')}><Puzzle size={16}/>插件</button>
   <ThemeToggle theme={theme} onToggle={toggleTheme}/>
   <button className="button primary save-btn" data-saved={done||undefined} title="保存作品 (Ctrl+S)" disabled={!result||busy||done} onClick={save}>{done?<Check key="saved" size={16}/>:<Save key="save" size={16}/>}{saving?'保存中':done?'已保存':'保存作品'}</button>
   {desktopRuntime()&&<DesktopWindowControls onClose={async()=>{if(saving)throw Error('请等待保存完成')}} onError={setError}/>}
  </header>
  <div className="studio" inert={!!projects||!!tool}>
   {buildMode?<AssemblyPanel
    catalog={catalog}
    doc={result?.doc}
    selection={selection}
    activePortId={activePortId}
    busy={busy}
    error={error}
    issues={buildIssues}
    checking={checkingIssues}
    onClearError={()=>setError('')}
    onNewBlank={()=>void handleNewBlank()}
    onValidate={()=>void handleValidateBuild()}
    onFocusIssue={ids=>engine.current?.focusInstances(ids)}
    onQuickPlace={handleQuickPlace}
    onDragStartPart={part=>{dragPartRef.current=part;void engine.current?.beginDrag(part)}}
    onDragEndPart={()=>{dragPartRef.current=null;engine.current?.endDrag()}}
    onSelectPort={portId=>{if(selected)engine.current?.selectInstance(selected.id,portId)}}
    onSelectInstance={id=>selectTarget(id)}
    onRotate={handleRotateBuild}
    onSetTransform={handleSetTransformBuild}
    onColor={handleColorBuild}
    onDuplicate={handleDuplicateBuild}
    onMirror={handleMirrorBuild}
    onDisconnect={handleDisconnectBuild}
    onDelete={handleDeleteBuild}
   />:<section className="brief" inert={!!preview}>
    <div className="brief-head">
     <h1>创作</h1>
     <button className="mode-info" popoverTarget="mode-details">{online?'AI 已配置':'本地试搭'}<ChevronDown size={14}/></button>
     <div popover="auto" id="mode-details">{online?'发送时，描述和参考图将交给已配置的模型处理。':'支持赛车、摩托车、飞机、机器人和小狗。输入名称即可搭建，参考图只在本机提取配色。'}</div>
    </div>
    <nav><button className="button f1-example" title="打开新的 TCX F1-R 示例" disabled={busy||!catalog.length||limited} onClick={openF1}>
     <img src="/models/f1r/cover.webp" alt=""/><span>TCX F1-R<small>示例作品 · 180 件</small></span><ArrowUpRight size={17}/>
    </button></nav>
    <div className="conversation" ref={conversation}>
     {history.concat(result?[result]:[]).filter(r=>r.text).map(r=><article key={r.doc.id}><p>{r.text}</p><span><Check size={15}/>{r.doc.name} · {r.doc.instances.length} 件</span></article>)}
    </div>
    {result&&!limited&&!result.limited&&<section className="paints" aria-label={paintLabel}>
     <h2><span key={paintLabel} className="paint-title">{paintLabel}</span><small key={paintLabel+(color??'multi')}>{palette.find(([,hex])=>hex===color)?.[0]??color?.toUpperCase()??'多色'}</small></h2>
     <div>{palette.map(([label,hex])=><button key={hex} disabled={busy} title={label} aria-label={label}
      aria-pressed={color===hex} onClick={()=>void applyPaint(label,hex)}>
      <span style={{background:hex}}>{color===hex&&<Check size={15} strokeWidth={3}/>}</span>
     </button>)}</div>
    </section>}
    {error&&<div role="alert">{error}</div>}
    <form onSubmit={e=>{e.preventDefault();if((!busy||pending.current)&&(text.trim()||attachment))void (target!==null?modify(text.trim()):generate(text.trim()))}}>
     {target!==null&&result&&<>
      <div className="region-actions">
       <strong aria-live="polite">已选 {selection.length} 件</strong>
       <button type="button" className="button" disabled={busy} aria-pressed={picking} onClick={()=>setPicking(!picking)}>多选 / 框选</button>
       <button type="button" className="button" disabled={busy} onClick={()=>{
        const ids=expandRegion(result.doc,selection)
        if(ids.length===selection.length){setError('没有更多相连零件');return}
        setError('');engine.current?.selectRegion(ids)
       }}>扩选相连件</button>
      </div>
      <small className="region-hint">{picking?'点选增减零件，拖框重选。关闭多选可旋转。':'按住 Shift 点选增减零件，拖动框选。'}</small>
      <div className="edit-target">
      <select aria-label="修改目标" disabled={!!status} value={picking||multi?'':target} onChange={e=>engine.current?.selectInstance(e.target.value,null,picking||multi)}>
       {(picking||multi)&&<option disabled value="">从清单增减零件</option>}
       {result.doc.instances.map((i,n)=><option key={i.id} value={i.id}>{(picking||multi)&&selection.includes(i.id)?'✓ ':''}{n+1} · {partName(i.partId)} · {i.partId}</option>)}
      </select>
      <button type="button" className="button" disabled={!!status} onClick={()=>selectTarget(null)} aria-label="退出局部修改"><X size={14}/></button>
     </div></>}
     {attachment&&<button className="button attached" type="button" aria-label="移除图片" onClick={()=>setAttachment(undefined)}><img src={attachment.image} alt="参考图"/><X size={14}/></button>}
     <textarea readOnly={!!status&&!!selected} aria-label="描述作品" maxLength={1200} value={text} onChange={e=>setText(e.target.value)} placeholder={multi?'选区换色或调整直梁，例如「改成蓝色」':selected?'只改选中件，例如「换成蓝色」'+(beamOptions(selected.partId).length?'或「换成 5 孔梁」':''):result?.text?'描述你想做的修改…':limited?'试试「搭一架飞机」':'试试「搭一辆蓝色摩托车」'} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();e.currentTarget.form?.requestSubmit()}}}/>
     <div className="actions">
      <input type="file" hidden accept="image/jpeg,image/png,image/webp" ref={input} onChange={async e=>{const file=e.target.files?.[0];e.target.value='';if(file)try{setAttachment(await photo(file));setError('')}catch{setError('无法读取图片，请使用 10 MB 以内的 JPG、PNG 或 WebP')}}}/>
      <button className="button" type="button" aria-label="上传参考图" title={online?'上传参考图':'参考图取色（仅本机）'} onClick={()=>input.current?.click()} disabled={!!status||(!online&&limited)}><ImagePlus size={18}/></button>
      {target===null?<select className="button" aria-label="零件范围" value={limited?'42036':'all'} onChange={e=>{setLimited(e.target.value==='42036');setError('');if(!online)setAttachment(undefined)}}>
       <option value="all">自由搭建</option><option value="42036">套装 42036</option>
      </select>:<small>{multi?'本地批量预览':'仅修改选中件'}</small>}
      <button className="button primary send" aria-label="发送" disabled={(busy&&!pending.current)||!catalog.length||(!text.trim()&&!attachment)}><ArrowUp size={22}/></button>
     </div>
    </form>
    {(limited||online||attachment)&&<small>{limited&&'按 42036 参考模型的可用梁、销和原色搭建。'}{online?'发送时，参考图将交给已配置的模型处理。':attachment&&'参考图仅在本机提取配色。'}</small>}
   </section>}
   <section className="stage">
    <div
     ref={host}
     className={picking&&!buildMode?"model-view picking":"model-view"}
     inert={!!status||saving||list}
     onDragOver={e=>{
      if(!buildMode||!dragPartRef.current)return
      e.preventDefault()
      e.dataTransfer.dropEffect='copy'
      engine.current?.previewDrop(dragPartRef.current,e.clientX,e.clientY,gridSize,snapEnabled)
     }}
     onDrop={e=>{
      if(!buildMode||!dragPartRef.current)return
      e.preventDefault()
      const part=dragPartRef.current
      dragPartRef.current=null
      void placePartAt(part,e.clientX,e.clientY)
     }}
    />
    {buildMode&&hoverHint&&<div className="asm-hover-hint" role="status">{hoverHint}</div>}
    <div className="model-info"><div><b key={result?.doc.name??'preview'}>{result?.doc.name??'搭建预览'}</b>{result&&<span>{result.doc.instances.length} 件</span>}</div>
    <small key={status?'busy':'ready'} className={status?'is-busy':'is-ready'} role="status">{status?<><LoaderCircle className="spin" size={14}/>{status}</>:buildMode?<><Wrench size={14}/>自主装配模式 · {result?.doc.connections.length??0} 处连接</>:result?<><CheckCircle2 size={15}/>连接与碰撞检查通过 · 未实拼</>:null}</small></div>
    <div className="camera" role="group" aria-label="画布操作">
     <button className="button cam-undo" title="撤销 (Ctrl+Z)" aria-label="撤销" disabled={!history.length||busy} onClick={()=>{setCamPulse(c=>({...c,undo:c.undo+1}));void stepHistory()}}><Undo2 key={camPulse.undo} className={camPulse.undo?'cam-pulse-undo':undefined} size={18}/></button>
     <button className="button cam-redo" title="重做 (Ctrl+Y)" aria-label="重做" disabled={!future.length||busy} onClick={()=>{setCamPulse(c=>({...c,redo:c.redo+1}));void stepHistory(true)}}><Redo2 key={camPulse.redo} className={camPulse.redo?'cam-pulse-redo':undefined} size={18}/></button>
     <button className="button cam-outline" aria-label="零件描边" title={outlined?'关闭零件描边':'开启零件描边'} aria-pressed={outlined} onClick={()=>{engine.current?.setOutlines(!outlined);setOutlined(!outlined)}}><Layers2 size={18}/></button>
     <button className="button cam-fit" title="居中" aria-label="居中" onClick={()=>{setCamPulse(c=>({...c,fit:c.fit+1}));engine.current?.fitSmooth()}}><Focus key={camPulse.fit} className={camPulse.fit?'cam-pulse-fit':undefined} size={18}/></button>
    </div>
    {preview&&<div className="stage-bottom region-preview" role="group" aria-label="选区预览">
     <strong>{preview.original?'原效果':'修改预览'} · {preview.count} 件</strong>
     <button className="button" disabled={!!status} onClick={()=>void review('compare')}>{preview.original?'看修改':'看原效果'}</button>
     <button className="button" disabled={!!status} onClick={()=>void review('cancel')}>取消</button>
     <button className="button primary" disabled={!!status} onClick={()=>void review('apply')}>应用修改</button>
    </div>}
    {result&&!preview&&buildMode&&<div className="stage-bottom asm-stage-bar" role="group" aria-label="装配工具">
     <button className="button" aria-pressed={snapEnabled} title="磁吸连接点 (G)" onClick={()=>setSnapEnabled(s=>!s)}><Magnet size={16}/>磁吸</button>
     <button className="button" aria-pressed={showGrid} title="显示/隐藏参考网格" onClick={()=>setShowGrid(g=>!g)}><Grid3X3 size={16}/>网格</button>
     <select className="button asm-grid-select" aria-label="网格步进" value={gridSize} onChange={e=>setGridSize(Number(e.target.value))}>
      <option value={8}>8mm</option>
      <option value={4}>4mm</option>
      <option value={1}>1mm</option>
     </select>
     <button className="button" aria-pressed={explodeView} title="爆炸检视连接关系" disabled={!result.doc.instances.length} onClick={()=>setExplodeView(v=>!v)}><Expand size={16}/>爆炸</button>
     <div className="asm-view-btns" role="group" aria-label="视角切换">
      <button className="button" onClick={()=>setCameraView('perspective')}>透视</button>
      <button className="button" onClick={()=>setCameraView('front')}>前</button>
      <button className="button" onClick={()=>setCameraView('right')}>右</button>
      <button className="button" onClick={()=>setCameraView('top')}>顶</button>
     </div>
     <button className="button" disabled={!!status} aria-expanded={list} onClick={openList}><List size={16}/>清单</button>
     <button className="button" disabled={!!status} aria-expanded={tool==='sprue'} onClick={()=>openTool('sprue')}><LayoutGrid size={16}/>流道板</button>
     <button className="button" disabled={!!status} aria-expanded={tool==='tutorial'} onClick={()=>openTool('tutorial')}><Film size={16}/>教程</button>
    </div>}
    {result&&!preview&&!buildMode&&<div className="stage-bottom" role="group" aria-label="作品工具">
     <StagePill activeKey={tool??(list?'list':target!==null?'edit':'')}/>
     <button className="button" disabled={busy||!result.doc.instances.length} aria-pressed={target!==null} onClick={()=>selectTarget(target===null?(result.doc.instances[0]?.id??null):null)}><MousePointer2 size={16}/>局部修改</button>
     <button className="button" disabled={!!status} aria-expanded={list} onClick={openList}><List size={17}/>零件清单</button>
     <button className="button" disabled={!!status} aria-expanded={tool==='sprue'} onClick={()=>openTool('sprue')}><LayoutGrid size={16}/>流道板</button>
     <button className="button" disabled={!!status} aria-expanded={tool==='tutorial'} onClick={()=>openTool('tutorial')}><Film size={16}/>视频教程</button>
    </div>}
    {list&&result&&<section className="bom" aria-label="零件清单"><div><Boxes/>零件清单<button className="button" autoFocus aria-label="关闭清单" onClick={()=>setList(false)}><X/></button></div>
     <p>{result.limited?'按 42036 OMR 模型统计，未核对包装清单。':'配色为预览色，采购前请核对实际可售颜色。'}尺寸按模型外包尺寸估算，未验证强度及搭建顺序。</p>
     {partsList(result.doc).map(p=><div key={p.partId+p.color}><i style={{background:p.color}}/><span>{catalog.find(c=>c.id===p.partId)?.name} · {p.partId}<small className="part-size">约 {dimensions[p.partId]}</small></span><b>× {p.count}</b></div>)}
     <small>42036 参考模型 © Philippe Hurbain (Philo) · <a href="https://library.ldraw.org/omr/sets/47">LDraw OMR</a> · CC BY 2.0</small>
    </section>}
   </section>
  </div>
  {projects&&<div className="shade" onClick={e=>{if(e.currentTarget===e.target)setProjects(undefined)}}><section role="dialog" aria-label="我的作品" className="gallery"><h1>我的作品<button autoFocus className="button" aria-label="关闭作品" onClick={()=>setProjects(undefined)}><X size={16}/></button></h1>
   <button aria-label="打开 TCX F1-R 范例" onClick={openF1}><img src="/models/f1r/cover.webp" alt=""/>TCX F1-R<small>内置范例 · 180 件</small></button>
   {!projects.length&&<p>还没有保存的作品</p>}
   {projects.map(p=><button key={p.id} onClick={()=>void openProject(p.draft)}><img src={p.thumbnail} alt=""/>{p.draft.name}<small>{p.draft.instances.length} 件</small></button>)}
  </section></div>}
  {tool==='plugins'&&<Plugins close={close} use={item=>{
   if(item.action==='creator-model'){setActiveModelPlugin(item);selectTarget(null);setList(false);setTool('creator-model')}
   else if(item.action)openTool(item.action)
   else if(item.prompt){setText(item.prompt);close();requestAnimationFrame(()=>document.querySelector('textarea')?.focus())}
  }}/>}
  {tool==='creator-model'&&<Suspense fallback={<div className="shade" role="status">加载中…</div>}>
   <CreatorModelPanel plugin={activeModelPlugin} catalog={catalog} onClose={close} onApplyDoc={loadExternalDoc}/>
  </Suspense>}
  {result&&<Suspense fallback={<div className="shade" role="status">加载中…</div>}>
   {tool==='sprue'&&<Sprue document={result.doc} parts={catalog} selectedIds={[]} onClose={close}/>}
   {tool==='tutorial'&&<Video catalog={catalog} document={result.doc} onClose={close}/>}
  </Suspense>}
 </main>
}
