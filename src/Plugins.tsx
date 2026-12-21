import {useRef,useState} from 'react'
import {X,Trash2,FolderOpen,GitBranch,LoaderCircle,CheckCircle2,CircleAlert} from 'lucide-react'
import {unzipSync} from 'three/addons/libs/fflate.module.js'
import {readExternalPlugins,upsertExternalPlugin,removeExternalPlugin,toggleExternalPlugin,normalizeManifest,parseGitHubInput,type ExternalPlugin} from './external-plugins'

const limit=128*1024
function parse(text:string,ref:string,github=false){
 if(text.length>limit)throw Error('插件清单过大')
 let data
 try{data=JSON.parse(text)}catch{throw Error('插件清单不是有效 JSON')}
 if(!data||typeof data.name!=='string'||!data.name.trim())throw Error('清单缺少插件名称 name')
 const plugin=normalizeManifest(data,{id:ref,name:data.name,sourceType:github?'github':'local',sourceRef:ref})
 if(!plugin.action&&!plugin.prompt)throw Error('仅支持带 prompt 或 action（sprue、tutorial、creator-model）的插件清单')
 return plugin
}
export async function fromFile(file:File){
 if(file.size>20*1024*1024)throw Error('文件不能超过 20 MB')
 if(file.name.endsWith('.json')&&file.size<=limit)return parse(await file.text(),file.name)
 if(!/\.zip$/i.test(file.name))throw Error('请选择 JSON 清单（最多 128 KB）或 ZIP 插件包')
 let found=false
 const files=unzipSync(new Uint8Array(await file.arrayBuffer()),{filter:item=>{
  if(found||item.originalSize>limit||!/(^|\/)(toycreator-plugin|plugin)\.json$/i.test(item.name))return false
  return found=true
 }})
 const manifest=Object.values(files)[0]
 if(!manifest)throw Error('ZIP 中找不到有效的 toycreator-plugin.json 或 plugin.json')
 return parse(new TextDecoder().decode(manifest),file.name)
}
export async function fromGitHub(input:string){
 const target=parseGitHubInput(input)
 if(!target)throw Error('请输入 GitHub 仓库或清单地址')
 const {owner,repo,rawManifestUrl}=target
 const urls=rawManifestUrl?[rawManifestUrl]:['toycreator-plugin.json','plugin.json'].map(name=>'https://raw.githubusercontent.com/'+owner+'/'+repo+'/HEAD/'+name)
 for(const url of urls){
  if(new URL(url).origin!=='https://raw.githubusercontent.com')throw Error('请使用 GitHub HTTPS 地址')
  const res=await fetch(url,{signal:AbortSignal.timeout(10000),credentials:'omit',redirect:'error'})
  if(res.status===404)continue
  if(!res.ok)throw Error('GitHub 读取失败 '+res.status)
  if(Number(res.headers.get('content-length'))>limit)throw Error('插件清单过大')
  return parse(await res.text(),owner+'/'+repo,true)
 }
 throw Error('仓库根目录没有 toycreator-plugin.json 或 plugin.json')
}
export default function Plugins({close,use}:{close:()=>void,use:(item:ExternalPlugin)=>void}){
 const [items,setItems]=useState(readExternalPlugins),[url,setUrl]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 const [added,setAdded]=useState('')
 const file=useRef<HTMLInputElement>(null)
 async function add(plugin:Promise<ExternalPlugin>){
  setBusy(true);setError('');setAdded('')
  try{
   const item=await plugin
   if(items.some(i=>i.id===item.id)&&!window.confirm('替换已安装的同名插件？'))return
   setItems(upsertExternalPlugin(item));setUrl('');setAdded(item.id)
  }catch(e){setError((e as Error).message)}finally{setBusy(false)}
 }
 return <div className="shade"><section role="dialog" aria-label="插件" className="plugins gallery">
  <h1>插件<button className="button" aria-label="关闭插件" onClick={close}><X size={16}/></button></h1>
  <form className="actions" onSubmit={e=>{e.preventDefault();if(!busy&&url.trim())void add(fromGitHub(url))}}>
   <label className="repo-field">
    <GitBranch size={16} aria-hidden="true"/>
    <input aria-label="GitHub 仓库" placeholder="owner/repo" readOnly={busy} value={url} onChange={e=>{setUrl(e.target.value);setError('');setAdded('')}}/>
   </label>
   <button disabled={busy||!url.trim()} className="button primary">{busy?<><LoaderCircle size={14} aria-hidden="true"/>读取中</>:'获取'}</button>
   <button type="button" disabled={busy} className="button" onClick={()=>file.current?.click()}><FolderOpen size={15}/>本地导入</button>
   <input hidden ref={file} type="file" accept=".json,.zip" onChange={e=>{const f=e.target.files?.[0];if(f)void add(fromFile(f));e.target.value=''}}/>
  </form>
  <small>支持 GitHub 仓库、JSON 和 ZIP。仅载入提示词和工具快捷方式，不运行外部脚本。</small>
  {error&&<p role="alert"><CircleAlert size={16} aria-hidden="true"/>{error}</p>}
  {items.map(item=><div className="actions plugin-row" key={item.id}>
   <div title={item.description}><b>{item.name}</b>{added===item.id&&<span role="status"><CheckCircle2 size={14} aria-hidden="true"/>已导入</span>}<br/><small>{item.sourceType==='github'?'GitHub · ':''}{item.sourceRef}</small></div>
   <label><input type="checkbox" checked={item.enabled} onChange={e=>setItems(toggleExternalPlugin(item.id,e.target.checked))}/>启用</label>
   <button className="button" disabled={!item.enabled} onClick={()=>use(item)}>使用</button>
   <button className="button" aria-label={'移除'+item.name} onClick={()=>{setItems(removeExternalPlugin(item.id));setAdded('')}}><Trash2 size={15}/></button>
  </div>)}
 </section></div>
}
