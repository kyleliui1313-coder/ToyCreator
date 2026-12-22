import {useRef,useState} from 'react'
import {CheckCircle2,CircleAlert,Cpu,Download,FileJson,ImagePlus,LoaderCircle,RefreshCw,Sparkles,X} from 'lucide-react'
import type {AssemblyDocument} from './assembly'
import type {ExternalPlugin} from './external-plugins'
import type {Part} from './types'
import {runOfflineCreator1,type Creator1Progress} from './creator1/client'
import type {Creator1Preset} from './creator1/solver'

type ModelConfig = {endpoint:string;modelPath:string}

const presets:readonly {id:Creator1Preset;label:string;width:'auto'|6|8;prompt:string}[] = [
 {id:'free',label:'自由生成',width:'auto',prompt:''},
 {id:'gt',label:'GT 超跑',width:8,prompt:'橙白配色、低趴、带尾翼的 8 格超跑'},
 {id:'rally',label:'拉力赛车',width:8,prompt:'白橙涂装、带斜风挡和拉力前灯的 8 格拉力车'},
 {id:'spyder',label:'敞篷 Spyder',width:8,prompt:'珊瑚红双色、低趴无顶敞篷 8 格跑车'},
 {id:'coupe6',label:'6 格复古',width:6,prompt:'经典蓝色、双黄前灯的 6 格紧凑跑车'},
]

const partPresets:readonly {label:string;min:string;max:string}[] = [
 {label:'自动',min:'',max:''},
 {label:'精简 90~130',min:'90',max:'130'},
 {label:'标准 130~180',min:'130',max:'180'},
 {label:'精细 180~250',min:'180',max:'250'},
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
 const [cfg,setCfg]=useState<ModelConfig>(()=>readCfg(plugin))
 const [preset,setPreset]=useState<Creator1Preset>('gt')
 const [width,setWidth]=useState<'auto'|6|8>(8)
 const [seed,setSeed]=useState(()=>Math.floor(Math.random()*900)+100)
 const [prompt,setPrompt]=useState(presets[1].prompt)
 const [minPartsText,setMinPartsText]=useState('')
 const [maxPartsText,setMaxPartsText]=useState('')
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
   const parsedMin=minPartsText.trim()?Number(minPartsText.trim()):undefined
   const parsedMax=maxPartsText.trim()?Number(maxPartsText.trim()):undefined
   const minParts=parsedMin&&Number.isFinite(parsedMin)&&parsedMin>0?parsedMin:undefined
   const maxParts=parsedMax&&Number.isFinite(parsedMax)&&parsedMax>0?parsedMax:undefined
   if(embedded){
    const out=await runOfflineCreator1(
     {
      prompt:prompt.trim(),
      preset,
      width,
      seed,
      imageColor:refImg?.color,
      minParts,
      maxParts,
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
     width:width==='auto'?undefined:width,
     seed,
     minParts,
     maxParts,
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
 const title=embedded?'AI 造车 · Creator 1':plugin!.name

 return <div className="shade" onClick={e=>{if(e.currentTarget===e.target&&!busy)onClose()}}>
  <section role="dialog" aria-label={title} className="cm-panel">
   <header className="cm-head">
    <div>
     <h1>
      {title}
      {embedded?<span className="cm-badge"><Cpu size={12}/>内置离线 · v1.1 · 零碰撞</span>:<small>v{plugin!.version}</small>}
     </h1>
    </div>
    <button type="button" className="button" aria-label="关闭面板" disabled={busy} onClick={onClose}><X size={16}/></button>
   </header>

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
     <strong>车型预设与参数</strong>
     <div className="cm-inline">
      <select aria-label="车宽" className="button" value={width} disabled={busy} onChange={e=>{const v=e.target.value;setWidth(v==='auto'?'auto':Number(v) as 6|8)}}>
       <option value="auto">自动车宽</option>
       <option value={8}>8 格宽体</option>
       <option value={6}>6 格紧凑</option>
      </select>
      <button type="button" className="button" disabled={busy} title="切换随机种子以变化细节" onClick={()=>setSeed(Math.floor(Math.random()*900)+100)}>
       <RefreshCw size={14}/>#{seed}
      </button>
     </div>
    </div>
    <div className="cm-presets">
     {presets.map(p=><button key={p.id} type="button" className={'button'+(preset===p.id?' is-active':'')} disabled={busy}
      onClick={()=>{setPreset(p.id);setWidth(p.width);setPrompt(p.prompt)}}>{p.label}</button>)}
    </div>

    <div className="cm-range-row">
     <span className="cm-range-label">零件数范围</span>
     <div className="cm-presets">
      {partPresets.map(pp=>{
       const active=minPartsText===pp.min&&maxPartsText===pp.max
       return <button key={pp.label} type="button" className={'button cm-chip-btn'+(active?' is-active':'')} disabled={busy}
        onClick={()=>{setMinPartsText(pp.min);setMaxPartsText(pp.max)}}>{pp.label}</button>
      })}
     </div>
     <div className="cm-range-inputs">
      <input type="number" min={60} max={310} step={10} placeholder="最小" aria-label="最小零件数" value={minPartsText} disabled={busy} onChange={e=>setMinPartsText(e.target.value)}/>
      <span>~</span>
      <input type="number" min={75} max={310} step={10} placeholder="最大" aria-label="最大零件数" value={maxPartsText} disabled={busy} onChange={e=>setMaxPartsText(e.target.value)}/>
     </div>
    </div>

    <label className="cm-field">
     <span>设计对话描述{preset==='free'?'（可留空，仅靠随机种子自由生成）':''}</span>
     <textarea rows={3} value={prompt} disabled={busy} maxLength={1200}
      placeholder={preset==='free'?'可完全留空只调种子，或输入关键词：如 红黑双拼、低趴、敞篷、大尾翼、气泡风挡、160件…':'描述车型、颜色、车宽、是否敞篷或尾翼…'}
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
