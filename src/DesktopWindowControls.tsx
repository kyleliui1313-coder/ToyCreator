import {useEffect,useState} from 'react';
import {getCurrentWindow} from '@tauri-apps/api/window';
import {Copy,Minus,Square,X} from 'lucide-react';

export default function DesktopWindowControls({onClose,onError}:{
  onClose:()=>Promise<void>;onError:(message:string)=>void;
}){
  const [maximized,setMaximized]=useState(false);
  useEffect(()=>{
    const window=getCurrentWindow();
    let active=true;
    function refresh(){
      void window.isMaximized().then(value=>{if(active)setMaximized(value)}).catch(()=>{});
    }
    refresh();
    const listener=window.onResized(refresh).catch(()=>undefined);
    return()=>{active=false;void listener.then(unlisten=>unlisten?.())};
  },[]);

  function run(action:'minimize'|'toggleMaximize'|'close'){
    void (async()=>{
      if(action==='close')await onClose();
      await getCurrentWindow()[action]();
    })().catch(error=>onError(error instanceof Error?error.message:String(error)));
  }

  const maximizeLabel=maximized?'还原窗口':'最大化窗口';
  return <div className="desktop-window-controls" role="group" aria-label="窗口操作">
    <button type="button" aria-label="最小化窗口" title="最小化窗口" onClick={()=>run('minimize')}><Minus size={16}/></button>
    <button type="button" aria-label={maximizeLabel} title={maximizeLabel} onClick={()=>run('toggleMaximize')}>
      {maximized?<Copy size={14}/>:<Square size={14}/>}
    </button>
    <button type="button" className="desktop-window-close" aria-label="关闭窗口" title="关闭窗口" onClick={()=>run('close')}><X size={17}/></button>
  </div>;
}
