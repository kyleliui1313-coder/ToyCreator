import {useRef,useState} from 'react'
import {CheckCircle2,CircleAlert,Cpu,Download,FileJson,ImagePlus,LoaderCircle,RefreshCw,Sparkles,X} from 'lucide-react'
import type {AssemblyDocument} from './assembly'
import type {ExternalPlugin} from './external-plugins'
import type {Part} from './types'
import {runOfflineCreator1,type Creator1Progress} from './creator1/client'
import type {Creator1Preset} from './creator1/solver'
import {
 EVOLVED_HL_PARAMS,
 GOLDEN_SPECS,
 buildTargetFromSpec,
 matchPromptToTargetSpec,
 recolorTargetSpec,
 solveAdaptive,
 solveTargetToAssembly,
} from './solver-hl'

type ModelConfig = {endpoint:string;modelPath:string}
type EmbeddedEngine = 'creator1' | 'hl-universal'

const presets:readonly {id:Creator1Preset;label:string;width:6|8;prompt:string}[] = [
 {id:'gt',label:'GT 超跑',width:8,prompt:'橙白配色、低趴、带尾翼的 8 格超跑'},
 {id:'rally',label:'拉力赛车',width:8,prompt:'白橙涂装、带斜风挡和拉力前灯的 8 格拉力车'},
 {id:'spyder',label:'敞篷 Spyder',width:8,prompt:'珊瑚红双色、低趴无顶敞篷 8 格跑车'},
 {id:'coupe6',label:'6 格复古',width:6,prompt:'经典蓝色、双黄前灯的 6 格紧凑跑车'},
]

function readCfg(plugin?:ExternalPlugin):ModelConfig{
 if(!plugin)return {endpoint:'http://127.0.0.1:8765',modelPath:''}
 try{
  const saved=JSON.parse(localStorage.getItem('toycreator-creator-model-cfg-v1:'+plugin.id)??'null')
  if(saved&&typeof saved.endpoint==='string'&&typeof saved.modelPath==='string')return saved
 }catch{}
 return {endpoint:plugin.endpoint||'http://127.0.0.1:8765',modelPath:plugin.modelFile||''}
}

function writeCfg(plugin:ExternalPlugin,cfg:ModelConfig){
 try{localStorage.setItem('toycreator-creator-model-cfg-v1:'+plugin.id,JSON.stringify(cfg))}catch{}
}

async function readRefImage(file:File){
 if(file.size>10_000_000)throw Error('请选择 10 MB 以内的图片')
 const bitmap=await createImageBitmap(file)
 const canvas=document.createElement('canvas')
 const ratio=Math.min(1,768/Math.max(bitmap.width,bitmap.height))
 canvas.width=Math.max(1,Math.round(bitmap.width*ratio))
 canvas.height=Math.max(1,Math.round(bitmap.height*ratio))
 const ctx=canvas.getContext('2d')!
 ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height)
 ctx.drawImage(bitmap,0,0,canvas.width,canvas.height)
 bitmap.close()
 const image=canvas.toDataURL('image/jpeg',.85)
 const data=ctx.getImageData(0,0,canvas.width,canvas.height).data
 const buckets=new Map<string,number>()
 for(let i=0;i<data.length;i+=16){
  const rgb=[data[i],data[i+1],data[i+2]]
  const color='#'+rgb.map(v=>(Math.floor(v/32)*32+16).toString(16).padStart(2,'0')).join('')
  const weight=1+Math.max(...rgb)-Math.min(...rgb)
  buckets.set(color,(buckets.get(color)??0)+weight)
 }
 return {image,name:file.name,color:[...buckets].sort((a,b)=>b[1]-a[1])[0][0]}
}

export default function CreatorModelPanel({
 plugin,
 catalog,
 onClose,
 onApplyDoc,
}:{
 plugin?:ExternalPlugin;
 catalog:Part[];
 onClose:()=>void;
 onApplyDoc:(doc:AssemblyDocument,label:string,primaryColor?:string)=>Promise<void>;
}){
 const embedded=!plugin
 const [engine,setEngine]=useState<EmbeddedEngine>('creator1')
 const [cfg,setCfg]=useState<ModelConfig>(()=>readCfg(plugin))
 const [preset,setPreset]=useState<Creator1Preset>('gt')
 const [hlSceneId,setHlSceneId]=useState<string>(GOLDEN_SPECS[0].id)
 const [hlAdaptive,setHlAdaptive]=useState<boolean>(true)
 const [width,setWidth]=useState<6|8>(8)
 const [seed,setSeed]=useState(()=>Math.floor(Math.random()*900)+100)
 const [prompt,setPrompt]=useState(presets[0].prompt)
 const [refImg,setRefImg]=useState<{image:string;name:string;color:string}>()
 const [health,setHealth]=useState<{ok:boolean;text:string}>()
 const [progress,setProgress]=useState<Creator1Progress>()
 const [busy,setBusy]=useState(false)
 const [error,setError]=useState('')
 const imgInput=useRef<HTMLInputElement>(null)
 const jsonInput=useRef<HTMLInputElement>(null)
 const abortRef=useRef<AbortController|null>(null)

 function updateCfg(patch:Partial<ModelConfig>){
  if(!plugin)return
  const next={...cfg,...patch}
  setCfg(next)
  writeCfg(plugin,next)
 }

 async function checkHealth(){
  setError('');setHealth(undefined)
  const base=cfg.endpoint.replace(/\/+$/,'')
  try{
   const url=new URL(base+'/api/health')
   if(cfg.modelPath.trim())url.searchParams.set('model_path',cfg.modelPath.trim())
   const res=await fetch(url.toString(),{signal:AbortSignal.timeout(5000)})
   if(!res.ok)throw Error('服务返回 '+res.status)
   const data=await res.json() as {ok?:boolean;model_loaded?:boolean;model_name?:string;params?:string;device?:string;error?:string}
   if(data.ok&&data.model_loaded){
    setHealth({ok:true,text:`已连接 · ${data.model_name??'Creator 1'} (${data.params??'9.23M'} · ${data.device??'cpu'})`})
   }else{
    setHealth({ok:false,text:data.error||'服务已启动，请填写有效的本地模型权重路径'})
   }
  }catch(e){
   setHealth({ok:false,text:'无法连接本地推理服务，请先运行 creator1_server.py'})
   setError(e instanceof Error?e.message:'连接失败')
  }
 }

 async function handleGenerate(){
  if(busy)return
  setBusy(true);setError('');setProgress(undefined)
  const controller=new AbortController()
  abortRef.current=controller
  try{
   if(embedded&&engine==='hl-universal'){
    setProgress({stage:hlAdaptive?'HL 在线自适应多参数寻优中…':'HL 演化参数求解与零碰撞校验中…',pct:35,partCount:0})
    await new Promise(r=>setTimeout(r,10))
    const baseSpec=prompt.trim()
     ?matchPromptToTargetSpec(prompt.trim(),refImg?.color)
     :recolorTargetSpec(GOLDEN_SPECS.find(s=>s.id===hlSceneId)??GOLDEN_SPECS[0],refImg?.color)
    const target=buildTargetFromSpec(baseSpec)
    const solved=hlAdaptive
     ?solveAdaptive(target,{baseParams:EVOLVED_HL_PARAMS,budget:5,seed}).best
     :solveTargetToAssembly(target,{params:EVOLVED_HL_PARAMS,seed})
    setProgress({stage:'完成求解，正在载入画布…',pct:100,partCount:solved.stats.partCount})
    const label=`HL 求解器 · ${target.name} (${solved.stats.partCount} 件)`
    await onApplyDoc(solved.doc,label,target.primaryColor)
    onClose()
    return
   }

   if(embedded){
    const out=await runOfflineCreator1(
     {
      prompt:prompt.trim(),
      preset,
      width,
      seed,
      imageColor:refImg?.color,
     },
     catalog,
     {
      signal:controller.signal,
      onProgress:p=>setProgress(p),
     },
    )
    const label=`Creator 1 · ${prompt.trim()||presets.find(p=>p.id===preset)?.label||preset}`
    await onApplyDoc(out.doc,label,out.primaryColor)
    onClose()
    return
   }

   const base=cfg.endpoint.replace(/\/+$/,'')
   const res=await fetch(base+'/api/generate',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({
     prompt:prompt.trim(),
     preset,
     width,
     seed,
     modelPath:cfg.modelPath.trim()||undefined,
     image:refImg?.image,
     imageColor:refImg?.color,
    }),
    signal:controller.signal,
   })
   const data=await res.json() as {ok?:boolean;doc?:AssemblyDocument;error?:string;primaryColor?:string}
   if(!res.ok||!data.ok||!data.doc)throw Error(data.error||`生成失败 (${res.status})`)
   await onApplyDoc(data.doc,`${plugin!.name} · ${prompt.trim()||preset}`,data.primaryColor||refImg?.color)
   onClose()
  }catch(e){
   setError(e instanceof Error?e.message:'生成失败')
  }finally{
   abortRef.current=null
   setBusy(false)
   setProgress(undefined)
  }
 }

 async function handleImportJson(file:File){
  setBusy(true);setError('')
  try{
   const raw=JSON.parse(await file.text()) as AssemblyDocument & {assembly?:AssemblyDocument}
   const doc=Array.isArray(raw.instances)?raw:raw.assembly
   if(!doc||!Array.isArray(doc.instances)||!Array.isArray(doc.connections))throw Error('JSON 缺少有效装配 instances / connections')
   await onApplyDoc(doc,`Creator 1 · ${doc.name||file.name}`)
   onClose()
  }catch(e){
   setError(e instanceof Error?e.message:'导入 JSON 失败')
  }finally{
   setBusy(false)
  }
 }

 const downloadHref=plugin?.downloadUrl||plugin?.homepage
 const isHL=embedded&&engine==='hl-universal'
 const title=embedded?(isHL?'通用 HL 求解器 · 任意造型':'AI 造车 · Creator 1'):plugin!.name

 return <div className="shade" onClick={e=>{if(e.currentTarget===e.target&&!busy)onClose()}}>
  <section role="dialog" aria-label={title} className="cm-panel">
   <header className="cm-head">
    <div>
     <h1>
      {title}
      {embedded?<span className="cm-badge"><Cpu size={12}/>{isHL?'HL 演化参数 · 零碰撞':'内置离线 · 9.23M · 零碰撞'}</span>:<small>v{plugin!.version}</small>}
     </h1>
    </div>
    <button type="button" className="button" aria-label="关闭面板" disabled={busy} onClick={onClose}><X size={16}/></button>
   </header>

   {embedded&&<div className="cm-presets">
    <button type="button" className={'button'+(engine==='creator1'?' is-active':'')} disabled={busy}
     onClick={()=>{setEngine('creator1');setPrompt(presets.find(p=>p.id===preset)?.prompt??presets[0].prompt)}}>
     Creator 1 赛车 (9.23M)
    </button>
    <button type="button" className={'button'+(engine==='hl-universal'?' is-active':'')} disabled={busy}
     onClick={()=>{setEngine('hl-universal');const s=GOLDEN_SPECS.find(x=>x.id===hlSceneId)??GOLDEN_SPECS[0];setPrompt(s.name)}}>
     通用 HL 求解器 (12 造型)
    </button>
   </div>}

   {!embedded&&<div className="cm-section">
    <div className="cm-row-head">
     <strong>模型与本地服务</strong>
     {downloadHref&&<a className="button cm-link" href={downloadHref} target="_blank" rel="noreferrer"><Download size={14}/>下载模型</a>}
    </div>
    <div className="cm-grid">
     <label className="cm-field">
      <span>本地模型路径 (.pt)</span>
      <input type="text" value={cfg.modelPath} disabled={busy} placeholder="例如 D:\models\creator1-v1-9m.pt" onChange={e=>updateCfg({modelPath:e.target.value})}/>
     </label>
     <label className="cm-field">
      <span>本地服务地址</span>
      <div className="cm-inline">
       <input type="text" value={cfg.endpoint} disabled={busy} placeholder="http://127.0.0.1:8765" onChange={e=>updateCfg({endpoint:e.target.value})}/>
       <button type="button" className="button" disabled={busy} onClick={()=>void checkHealth()}>检查连接</button>
      </div>
     </label>
    </div>
    {health&&<div className={'cm-status '+(health.ok?'is-ok':'is-bad')} role="status">
     {health.ok?<CheckCircle2 size={14}/>:<CircleAlert size={14}/>}
     <span>{health.text}</span>
    </div>}
   </div>}

   <div className="cm-section">
    <div className="cm-row-head">
     <strong>{isHL?'通用造型与 HL 调参策略':'车型预设与参数'}</strong>
     <div className="cm-inline">
      {isHL
       ?<select aria-label="HL 调参模式" className="button" value={hlAdaptive?'adaptive':'evolved'} disabled={busy} onChange={e=>setHlAdaptive(e.target.value==='adaptive')}>
         <option value="adaptive">在线自适应 (5 组优选)</option>
         <option value="evolved">HL 演化极速 (&lt;0.1s)</option>
        </select>
       :<select aria-label="车宽" className="button" value={width} disabled={busy} onChange={e=>setWidth(Number(e.target.value) as 6|8)}>
         <option value={8}>8 格宽体</option>
         <option value={6}>6 格紧凑</option>
        </select>}
      <button type="button" className="button" disabled={busy} title="切换随机种子以变化细节" onClick={()=>setSeed(Math.floor(Math.random()*900)+100)}>
       <RefreshCw size={14}/>#{seed}
      </button>
     </div>
    </div>

    {isHL
     ?<div className="cm-presets">
       {GOLDEN_SPECS.map(s=><button key={s.id} type="button" className={'button'+(hlSceneId===s.id?' is-active':'')} disabled={busy}
        title={s.description}
        onClick={()=>{setHlSceneId(s.id);setPrompt(s.name)}}>{s.name}</button>)}
      </div>
     :<div className="cm-presets">
       {presets.map(p=><button key={p.id} type="button" className={'button'+(preset===p.id?' is-active':'')} disabled={busy}
        onClick={()=>{setPreset(p.id);setWidth(p.width);setPrompt(p.prompt)}}>{p.label}</button>)}
      </div>}

    <label className="cm-field">
     <span>设计对话描述</span>
     <textarea rows={3} value={prompt} disabled={busy} maxLength={1200}
      placeholder={isHL?'例如：蓝色拱桥、红色小黄鸭、白色星际战机、金色金字塔…':'描述车型、颜色、车宽、是否敞篷或尾翼…'}
      onChange={e=>setPrompt(e.target.value)}/>
    </label>

    <div className="cm-img-row">
     <input ref={imgInput} hidden type="file" accept="image/jpeg,image/png,image/webp" onChange={async e=>{
      const f=e.target.files?.[0];e.target.value=''
      if(f)try{setRefImg(await readRefImage(f));setError('')}catch(err){setError(err instanceof Error?err.message:'图片读取失败')}
     }}/>
     <button type="button" className="button" disabled={busy} onClick={()=>imgInput.current?.click()}><ImagePlus size={15}/>上传参考图取色</button>
     {refImg&&<div className="cm-img-chip">
      <img src={refImg.image} alt="参考图"/>
      <span className="cm-swatch" style={{background:refImg.color}} title={'提取主色 '+refImg.color}/>
      <small>{refImg.name}</small>
      <button type="button" className="button" aria-label="移除参考图" disabled={busy} onClick={()=>setRefImg(undefined)}><X size={13}/></button>
     </div>}
    </div>
   </div>

   {busy&&progress&&<div className="cm-progress" role="status">
    <div className="cm-progress-head">
     <span><LoaderCircle size={13} className="spin"/>{progress.stage}</span>
     <small>{progress.partCount>0?`已拼装 ${progress.partCount} 件 · `:''}{progress.pct}%</small>
    </div>
    <div className="cm-progress-bar"><div className="cm-progress-fill" style={{width:progress.pct+'%'}}/></div>
   </div>}

   {error&&<p className="cm-error" role="alert"><CircleAlert size={15}/>{error}</p>}

   <footer className="cm-foot">
    <input ref={jsonInput} hidden type="file" accept=".json" onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void handleImportJson(f)}}/>
    {busy
     ?<button type="button" className="button" onClick={()=>abortRef.current?.abort()}>取消生成</button>
     :<button type="button" className="button" onClick={()=>jsonInput.current?.click()}><FileJson size={15}/>导入模型 JSON</button>}
    <button type="button" className="button primary" disabled={busy} onClick={()=>void handleGenerate()}>
     {busy?<LoaderCircle size={15} className="spin"/>:<Sparkles size={15}/>}
     {busy?'离线推理并校验中…':embedded?'离线生成并载入画布':'生成并载入画布'}
    </button>
   </footer>
  </section>
 </div>
}
