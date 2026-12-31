import {useEffect,useMemo,useRef,useState} from 'react';
import {Download,LoaderCircle,X} from 'lucide-react';
import type {AssemblyDocument} from '../assembly';
import {partCode,type Part} from '../types';
import {exportBlob,exportMessage} from '../file-export';
import {prepareStock,projectStock,verifiedParts} from './project-stock';
import SpruePreview from './SpruePreview';
import {sprueFields,type SprueBoard,type SprueMessage,type SprueOptions,type SprueSource} from './types';
import './sprue.css';

type Props={
  document:AssemblyDocument;parts:Part[];selectedIds:string[];
  onClose:()=>void;
};

export default function SprueDialog({document,parts,selectedIds,onClose}:Props){
  const {groups,excluded}=useMemo(()=>projectStock(document,parts),[document,parts]);
  const printable=groups.filter(g=>verifiedParts.has(g.part.id)); const unavailable=groups.filter(g=>!verifiedParts.has(g.part.id)).reduce((n,g)=>n+g.ids.length,0);
  const printableIds=useMemo(()=>new Set(printable.flatMap(g=>g.ids)),[printable]);
  const [included,setIncluded]=useState(()=>{
    const filtered=selectedIds.filter(id=>printableIds.has(id));
    return new Set(filtered.length?filtered:printable.flatMap(group=>group.visibleIds));
  });
  const [values,setValues]=useState(()=>Object.fromEntries(sprueFields.map(field=>[field.key,String(field.initial)])));
  const [progress,setProgress]=useState(''),[error,setError]=useState('');
  const [exporting,setExporting]=useState(false),[exportStatus,setExportStatus]=useState('');
  const [boards,setBoards]=useState<SprueBoard[]>([]),[active,setActive]=useState(0);
  const job=useRef<{worker?:Worker}|null>(null);
  useEffect(()=>()=>{
    const current=job.current;job.current=null;current?.worker?.terminate();
  },[]);
  const quantity=groups.reduce((total,group)=>total+group.ids.filter(id=>included.has(id)).length,0);
  const board=boards[active];

  function clearResult(){
    setBoards([]);setActive(0);setError('');setExportStatus('');
  }
  function toggle(ids:string[],value:boolean){
    setIncluded(current=>{
      const next=new Set(current);
      for(const id of ids){if(value)next.add(id);else next.delete(id)}
      return next;
    });
    clearResult();
  }
  function stop(){
    const current=job.current;job.current=null;current?.worker?.terminate();setProgress('');
  }
  async function generate(){
    clearResult();
    const options={} as SprueOptions;
    for(const {key,min,max,label} of sprueFields){
      const value=Number(values[key]);
      if(!Number.isFinite(value)||value<min||value>max){setError(`${label}须为 ${min}–${max} mm。`);return}
      options[key]=value;
    }
    const current:{worker?:Worker}={};
    job.current=current;
    try{
      const sources:SprueSource[]=[];
      for(const group of groups){
        const count=group.ids.filter(id=>included.has(id)).length;
        if(!count)continue;
        setProgress(group.part.name);
        const source=await prepareStock(group,count);
        if(job.current!==current)return;
        sources.push(source);
      }
      setProgress('正在排板…');
      const worker=new Worker(new URL('./sprue.worker.ts',import.meta.url),{type:'module'});
      current.worker=worker;
      worker.onmessage=(event:MessageEvent<SprueMessage>)=>{
        if(job.current!==current)return;
        const message=event.data;
        if(message.kind==='progress'){setProgress(message.label);return}
        stop();
        if(message.kind==='result'){setBoards(message.boards);requestAnimationFrame(()=>window.document.querySelector('.sprue-actions')?.scrollIntoView({block:'nearest'}))}
        else setError(message.message);
      };
      worker.onerror=worker.onmessageerror=()=>{
        if(job.current!==current)return;
        stop();setError('无法启动流道板几何引擎。');
      };
      worker.postMessage({sources,options},sources.flatMap(source=>source.meshes?.map(mesh=>mesh.buffer)??[]));
    }catch(cause){
      if(job.current!==current)return;
      stop();setError(cause instanceof Error?cause.message:'零件网格读取失败。');
    }
  }

  async function downloadBoard(){
    if(!board||exporting)return;
    setExporting(true);setError('');setExportStatus('');
    try{
      const result=await exportBlob(new Blob([board.stl],{type:'model/stl'}),document.name+'-流道板-'+(active+1)+'.stl');
      setExportStatus(exportMessage(result));
    }catch(error){setError(error instanceof Error?error.message:'导出失败')}
    finally{setExporting(false)}
  }

  return <div className="modal-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)onClose()}}>
    <section className="modal sprue-dialog" role="dialog" aria-modal="true" aria-labelledby="sprue-title"
      onKeyDown={event=>{if(event.key==='Escape')onClose()}}>
      <header className="modal-heading">
        <h2 id="sprue-title">流道板生成</h2>
        <button type="button" className="icon-button close-modal" autoFocus aria-label="关闭流道板生成" onClick={onClose}><X size={19}/></button>
      </header>
      {unavailable>0&&<p role="status">仅排入可用零件，{unavailable} 件缺少封闭打印模型，已排除。</p>}
      {groups.some(g=>['40490','41239'].includes(g.part.id))&&<p><small>9 孔和 13 孔梁使用 TCX 标准梁，打印前请先试配。</small></p>}
      <div className="sprue-controls">
        <form id="sprue-form" className="sprue-fields" onSubmit={event=>{event.preventDefault();void generate()}}>
          {sprueFields.map(({key,label,min,max,step})=><label key={key}>
            <span>{label}</span>
            <span className="sprue-unit">
              <input aria-label={label} type="number" min={min} max={max} step={step} required disabled={!!progress}
                value={values[key]} onChange={event=>{setValues({...values,[key]:event.target.value});clearResult()}}/>
              <span>mm</span>
            </span>
          </label>)}
        </form>
        <section className="sprue-stock" aria-labelledby="sprue-stock-title">
          <div className="sprue-stock-heading">
            <h3 id="sprue-stock-title">零件 <span>{quantity}</span></h3>
            {groups.length>0&&<div>
              <button type="button" className="button" disabled={!!progress} onClick={()=>toggle(printable.flatMap(group=>group.ids),true)}>全选</button>
              <button type="button" className="button" disabled={!!progress||!quantity} onClick={()=>toggle([...included],false)}>清空</button>
            </div>}
          </div>
          {excluded>0&&<p role="status">{excluded} 个整车参考或缺失模型已排除</p>}
          {!groups.length&&<p>没有可排板的零件</p>}
          <div className="sprue-stock-list">
            {groups.map(({key,ids,part})=>{
              const count=ids.filter(id=>included.has(id)).length;
              return <label key={key} title={partCode(part)}>
                <input type="checkbox" checked={count===ids.length} ref={input=>{if(input)input.indeterminate=count>0&&count<ids.length}}
                  disabled={!!progress||!verifiedParts.has(part.id)} onChange={event=>toggle(ids,event.target.checked)}/>
                <span>{part.name}{!verifiedParts.has(part.id)?' · 暂不支持':''}</span><span>{count===ids.length?ids.length:`${count} / ${ids.length}`}</span>
              </label>;
            })}
          </div>
        </section>
      </div>
      {!!progress&&<div className="sprue-status" role="status"><LoaderCircle size={16} className="spin"/>{progress}</div>}
      {exportStatus&&<p className="sprue-status" role="status">{exportStatus}</p>}
      {error&&<p className="import-error" role="alert">{error}</p>}
      {board&&<section className="sprue-result" aria-label="流道板预览">
        <div className="sprue-result-toolbar">
          <label>板次 <select aria-label="板次" value={active} onChange={event=>setActive(Number(event.target.value))}>
            {boards.map((_,index)=><option key={index} value={index}>第 {index+1} / {boards.length} 板</option>)}
          </select></label>
          <span>{board.quantity} 个零件 · {[board.width,board.depth,board.height].map(value=>Number(value.toFixed(1))).join(' × ')} mm</span>
        </div>
        <SpruePreview board={board}/>
      </section>}
      <footer className="sprue-actions">
        {progress&&<button type="button" className="button" onClick={stop}>取消生成</button>}
        <button type="submit" form="sprue-form" className={'button '+(board?'':'sprue-primary')}
          disabled={!quantity||!!progress}>生成流道板</button>
        {board&&<button type="button" className="button sprue-primary" disabled={exporting} onClick={()=>void downloadBoard()}><Download size={17}/>导出当前板 STL</button>}
      </footer>
    </section>
  </div>;
}
