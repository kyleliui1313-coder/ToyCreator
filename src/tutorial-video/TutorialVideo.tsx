import {videoTiming} from './motion'
import {useCallback,useEffect,useMemo,useRef,useState,type MouseEvent as ReactMouseEvent,type PointerEvent as ReactPointerEvent} from 'react';
import {
  Box,Database,Download,Film,LoaderCircle,Pause,Play,RotateCcw,SkipBack,SkipForward,Square,Trash2,X,
} from 'lucide-react';
import type {AssemblyDocument,ProjectRecord} from '../assembly';
import {exportBlob,exportMessage} from '../file-export';
import GalleryProjectImage from '../GalleryProjectImage';
import {assemblyParts} from '../mirror';

import type {Part} from '../types';
import {
  defaultTutorialVideoSettings,
  readTutorialVideoSettings,
  videoAspects,
  videoPaces,
  videoResolutions,
  videoThemes,
  writeTutorialVideoSettings,
  type TutorialVideoSettings,
  type VideoAspect,
  type VideoPace,
  type VideoResolution,
  type VideoTheme,
} from './config';
import {mountTutorialVideoStage,type TutorialPlaybackState} from './stage';
import {
  clearTutorialVideoCache,
  deleteCachedTutorialVideo,
  getCachedTutorialVideo,
  setCachedTutorialVideo,
  subscribeTutorialVideoCache,
  tutorialVideoCacheKey,
  tutorialVideoCacheStats,
} from './video-cache';
import './tutorial-video.css';

function formatTime(seconds:number){
  const s=Math.max(0,Math.floor(seconds));
  return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;
}

function formatBytes(bytes:number){
  if(bytes<1024*1024)return `${Math.max(1,Math.round(bytes/1024))} KB`;
  return `${(bytes/(1024*1024)).toFixed(1)} MB`;
}

export default function TutorialVideo({
  catalog,
  projects,
  document:fixedDoc,
  onClose,
}:{
  catalog:Part[];
  projects?:ProjectRecord[];
  document?:AssemblyDocument;
  onClose?:()=>void;
}){
  const ordered=useMemo(()=>[...(projects??[])].sort((a,b)=>b.updatedAt-a.updatedAt),[projects]);
  const [selectedId,setSelectedId]=useState<string>(()=>ordered.find(p=>p.draft.instances.length)?.id??ordered[0]?.id??'');
  const selectedRecord=ordered.find(p=>p.id===selectedId);
  const activeDoc=fixedDoc??selectedRecord?.draft;
  const [started,setStarted]=useState(false);
  const [forceLive,setForceLive]=useState(!!fixedDoc);
  const [settings,setSettings]=useState<TutorialVideoSettings>(readTutorialVideoSettings);
  const [cacheRevision,setCacheRevision]=useState(0);
  const [playback,setPlayback]=useState<TutorialPlaybackState>({
    phase:'loading',playing:true,recording:false,recordProgress:0,
    currentTime:0,totalDuration:0,stepIndex:-1,stepCount:0,verifiedCount:0,stepCollisionFree:true,partName:'',
  });
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const [offset,setOffset]=useState({x:0,y:0});
  const [dragging,setDragging]=useState(false);
  const offsetRef=useRef(offset);
  offsetRef.current=offset;
  const shellRef=useRef<HTMLDivElement>(null);
  const headerRef=useRef<HTMLElement>(null);
  const dragRef=useRef<{
    pointerId:number;startX:number;startY:number;baseX:number;baseY:number;
    minX:number;maxX:number;minY:number;maxY:number;
  }|null>(null);
  const canvasRef=useRef<HTMLCanvasElement>(null);
  const stageRef=useRef<ReturnType<typeof mountTutorialVideoStage>|null>(null);

  const dragBounds=useCallback((cur:{x:number;y:number})=>{
    const shell=shellRef.current;
    if(!shell)return null;
    const rect=shell.getBoundingClientRect();
    const headerH=headerRef.current?.getBoundingClientRect().height??56;
    const baseLeft=rect.left-cur.x;
    const baseTop=rect.top-cur.y;
    const keepX=Math.min(180,Math.max(80,rect.width*0.35));
    const minX=keepX-rect.width-baseLeft;
    const maxX=window.innerWidth-keepX-baseLeft;
    const minY=8-baseTop;
    const maxY=Math.max(minY,window.innerHeight-headerH-8-baseTop);
    return {minX,maxX,minY,maxY};
  },[]);

  useEffect(()=>{
    if(!onClose)return;
    const onResize=()=>{
      const cur=offsetRef.current;
      if(!cur.x&&!cur.y)return;
      const b=dragBounds(cur);
      if(!b)return;
      const nx=Math.min(Math.max(cur.x,b.minX),b.maxX);
      const ny=Math.min(Math.max(cur.y,b.minY),b.maxY);
      if(nx!==cur.x||ny!==cur.y)setOffset({x:nx,y:ny});
    };
    window.addEventListener('resize',onResize);
    return()=>window.removeEventListener('resize',onResize);
  },[onClose,dragBounds]);

  function onHeaderPointerDown(e:ReactPointerEvent<HTMLElement>){
    if(!onClose||e.button!==0)return;
    const target=e.target as HTMLElement|null;
    if(target?.closest('button,select,input,textarea,a,[role=button]'))return;
    const cur=offsetRef.current;
    const b=dragBounds(cur);
    if(!b)return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current={pointerId:e.pointerId,startX:e.clientX,startY:e.clientY,baseX:cur.x,baseY:cur.y,...b};
    setDragging(true);
  }

  function onHeaderPointerMove(e:ReactPointerEvent<HTMLElement>){
    const d=dragRef.current;
    if(!d||d.pointerId!==e.pointerId)return;
    const x=Math.min(Math.max(d.baseX+(e.clientX-d.startX),d.minX),d.maxX);
    const y=Math.min(Math.max(d.baseY+(e.clientY-d.startY),d.minY),d.maxY);
    setOffset({x,y});
  }

  function endDrag(e:ReactPointerEvent<HTMLElement>){
    const d=dragRef.current;
    if(!d||d.pointerId!==e.pointerId)return;
    dragRef.current=null;
    if(e.currentTarget.hasPointerCapture(e.pointerId)){
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragging(false);
  }

  function onHeaderDoubleClick(e:ReactMouseEvent<HTMLElement>){
    if(!onClose)return;
    const target=e.target as HTMLElement|null;
    if(target?.closest('button,select,input,textarea,a,[role=button]'))return;
    setOffset({x:0,y:0});
  }

  useEffect(()=>subscribeTutorialVideoCache(()=>setCacheRevision(n=>n+1)),[]);

  const cacheKey=useMemo(
    ()=>activeDoc&&activeDoc.instances.length?tutorialVideoCacheKey(activeDoc,settings):'',
    [activeDoc,settings],
  );
  const cachedVideo=useMemo(
    ()=>(settings.cacheSessionVideo&&cacheKey?getCachedTutorialVideo(cacheKey):undefined),
    [settings.cacheSessionVideo,cacheKey,cacheRevision],
  );
  const cacheStats=useMemo(()=>tutorialVideoCacheStats(),[cacheRevision]);

  // Reset live override whenever project or config key changes so matching cached videos play immediately.
  useEffect(()=>{
    setForceLive(!!fixedDoc);
  },[cacheKey,fixedDoc]);

  const showingCached=!!cachedVideo&&!forceLive&&!playback.recording;
  const liveActive=started&&!showingCached;

  const parts=useMemo(
    ()=>liveActive&&activeDoc?assemblyParts(catalog,activeDoc):[],
    [liveActive,catalog,activeDoc],
  );

  const estimatedDuration=useMemo(()=>{
    const count=activeDoc?.instances.length??0;
    if(!count)return 0;
    return videoTiming(count,settings).total;
  },[activeDoc,settings]);

  function updateSettings(patch:Partial<TutorialVideoSettings>){
    const next={...settings,...patch};
    setSettings(next);
    try{writeTutorialVideoSettings(next)}catch{}
    if(patch.cacheSessionVideo===false){
      clearTutorialVideoCache();
    }
    stageRef.current?.updateSettings(next);
  }

  function resetSettings(){
    const next={...defaultTutorialVideoSettings};
    setSettings(next);
    try{writeTutorialVideoSettings(next)}catch{}
    stageRef.current?.updateSettings(next);
  }

  function selectProject(id:string){
    stageRef.current?.cancelRecord();
    setStarted(false);
    setForceLive(false);
    setSelectedId(id);
    setNotice('');
    setError('');
  }

  useEffect(()=>{
    if(!liveActive||!activeDoc||!activeDoc.instances.length||!canvasRef.current){
      stageRef.current=null;
      return;
    }
    setNotice('');
    setError('');
    setPlayback({
      phase:'loading',playing:true,recording:false,recordProgress:0,
      currentTime:0,totalDuration:0,stepIndex:-1,stepCount:activeDoc.instances.length,verifiedCount:0,stepCollisionFree:true,partName:'',
    });
    const stage=mountTutorialVideoStage(canvasRef.current,activeDoc,parts,readTutorialVideoSettings(),setPlayback);
    stageRef.current=stage;
    return()=>{
      stageRef.current=null;
      stage.dispose();
    };
  },[liveActive,activeDoc,parts]);

  async function saveVideoBlob(blob:Blob,ext:string,cachedNotice?:string){
    if(!activeDoc)return;
    const safeName=(activeDoc.name||'拼装教程').replace(/[\\/:*?"<>|]/g,'_');
    const result=await exportBlob(blob,`${safeName}-拼装教程.${ext}`);
    const message=exportMessage(result);
    if(result.kind==='cancelled'&&cachedNotice){
      setNotice(cachedNotice);
    }else{
      setNotice(cachedNotice?`${message}（${cachedNotice}）`:message);
    }
  }

  async function handleExport(){
    if(!stageRef.current||!activeDoc||playback.recording)return;
    setError('');
    setNotice('正在逐帧渲染并录制教程视频，请保持当前窗口可见…');
    try{
      const {blob,ext}=await stageRef.current.exportVideo();
      let cachedMsg='';
      if(settings.cacheSessionVideo&&cacheKey){
        setCachedTutorialVideo(cacheKey,{
          projectId:activeDoc.id,
          projectName:activeDoc.name||'未命名项目',
          blob,
          ext,
          duration:playback.totalDuration||estimatedDuration,
        });
        setForceLive(false);
        cachedMsg='已缓存至本次会话，下次可直接观看';
      }
      await saveVideoBlob(blob,ext,cachedMsg);
    }catch(err){
      const msg=err instanceof Error?err.message:'视频导出失败';
      if(msg==='已取消视频导出')setNotice(msg);
      else setError(msg);
    }
  }

  async function handleSaveCached(){
    if(!cachedVideo)return;
    setError('');
    try{
      await saveVideoBlob(cachedVideo.blob,cachedVideo.ext);
    }catch(err){
      setError(err instanceof Error?err.message:'视频保存失败');
    }
  }

  const hasParts=!!activeDoc?.instances.length;
  const [pauseEach,setPauseEach]=useState(false);
  useEffect(()=>{stageRef.current?.setPauseEach(pauseEach)},[pauseEach,liveActive,activeDoc,parts]);
  useEffect(()=>{
    if(!onClose||playback.recording)return;
    function escape(event:KeyboardEvent){
      if(event.key!=='Escape'||event.defaultPrevented||event.isComposing||event.repeat)return;
      if(liveActive&&playback.phase==='loading')setStarted(false);
      else onClose?.();
    }
    window.addEventListener('keydown',escape);
    return()=>window.removeEventListener('keydown',escape);
  },[onClose,liveActive,playback.phase,playback.recording]);
  const busy=!liveActive||playback.phase!=='ready'||playback.recording;
  const content=<div ref={shellRef}
    className={'tutorial-video-shell'+(onClose?' is-modal':'')+(dragging?' is-dragging':'')}
    style={onClose&&(offset.x||offset.y)?{transform:`translate3d(${offset.x}px, ${offset.y}px, 0)`}:undefined}>
    <header ref={headerRef}
      className={'tutorial-video-header'+(onClose?' is-draggable':'')}
      title={onClose?'按住拖动窗口位置，双击居中':undefined}
      onPointerDown={onHeaderPointerDown}
      onPointerMove={onHeaderPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={onHeaderDoubleClick}>
      <div className="tutorial-video-title">
        <Film size={20}/>
        <div>
          <h2>拼装教程视频</h2>
          <p>{activeDoc
            ?showingCached
              ?`${activeDoc.name||'未命名项目'} · ${activeDoc.instances.length} 个零件 · 已命中本次会话缓存（${formatBytes(cachedVideo.sizeBytes)}）`
              :`${activeDoc.name||'未命名项目'} · ${activeDoc.instances.length} 个零件${liveActive&&playback.phase==='ready'?` · 碰撞路径校验 ${playback.verifiedCount}/${playback.stepCount}`:` · 预计时长 ${formatTime(estimatedDuration)}`}`
            :'先在右侧选好项目与视频参数，再点击开始生成'}</p>
        </div>
      </div>
      <div className="tutorial-video-header-actions">
        {!fixedDoc&&ordered.length>0&&<select className="tutorial-video-project-select" aria-label="选择教程项目"
          value={selectedId} disabled={playback.recording}
          onChange={e=>selectProject(e.target.value)}>
          {ordered.map(p=><option key={p.id} value={p.id}>
            {p.draft.name||'未命名项目'}（{p.draft.instances.length} 个零件）
          </option>)}
        </select>}
        {showingCached
          ?<>
            <button type="button" className="button gallery-secondary"
              onClick={()=>{setForceLive(true);setStarted(true);setNotice('')}}>
              <RotateCcw size={14}/>重新实时预览
            </button>
            <button type="button" className="button gallery-primary"
              onClick={()=>void handleSaveCached()}>
              <Download size={15}/>直接保存视频
            </button>
          </>
          :!started
            ?null
            :playback.phase!=='ready'
              ?<button type="button" className="button gallery-secondary" onClick={()=>setStarted(false)}>
                {playback.phase==='loading'?'取消预览':'返回设置'}
              </button>
              :playback.recording
              ?<button type="button" className="button gallery-secondary" onClick={()=>stageRef.current?.cancelRecord()}>
                <Square size={14}/>取消录制（{Math.round(playback.recordProgress*100)}%）
              </button>
              :<button type="button" className="button gallery-primary" disabled={!hasParts}
                onClick={()=>void handleExport()}>
                <Download size={15}/>一键导出教程视频
              </button>}
        {onClose&&<button type="button" className="icon-button" aria-label="关闭教程视频"
          onClick={()=>{stageRef.current?.cancelRecord();onClose()}}>
          <X size={18}/>
        </button>}
      </div>
    </header>

    <div className="tutorial-video-body">
      <div className="tutorial-video-stage-col">
        <div className="tutorial-video-stage">
          {showingCached&&cachedVideo
            ?<>
              <video key={cachedVideo.url} className="tutorial-video-player" src={cachedVideo.url}
                controls autoPlay loop playsInline/>
              <div className="tutorial-video-cache-badge" role="status">
                <Database size={13}/>本次会话缓存 · 关闭软件后清除
              </div>
            </>
            :liveActive&&hasParts
              ?<>
                <canvas ref={canvasRef} className="tutorial-video-canvas"/>
                {playback.phase==='loading'&&<div className="tutorial-video-overlay-msg" role="status">
                  <LoaderCircle size={20} className="spin"/>{playback.checking?`正在校验拼装路径 · ${playback.checking.done} / ${playback.checking.total}`:'正在载入 3D 零件…'}
                </div>}
                {playback.phase==='error'&&<div className="tutorial-video-overlay-msg is-error" role="alert">
                  {playback.error||'无法生成教程预览'}
                </div>}
                {playback.recording&&<div className="tutorial-video-rec-badge" role="status">
                  <span className="tutorial-video-rec-dot"/>REC {Math.round(playback.recordProgress*100)}%
                </div>}
              </>
              :<div className="tutorial-video-standby">
                {selectedRecord?.thumbnail
                  ?<div className="tutorial-video-standby-thumb"><GalleryProjectImage src={selectedRecord.thumbnail}/></div>
                  :<div className="tutorial-video-standby-icon"><Box size={40}/></div>}
                <h3>{activeDoc?activeDoc.name||'未命名项目':'暂无可用项目'}</h3>
                <p>{hasParts
                  ?'开始预览后将校验拼装路径，可随时取消。'
                  :ordered.length?'当前选中的项目还没有零件，请切换其他项目或在工作台添加零件。':'请先创建或打开一个装配项目。'}</p>
                <button type="button" className="button gallery-primary" disabled={!hasParts}
                  onClick={()=>{setForceLive(true);setStarted(true)}}>
                  <Play size={16}/>开始预览
                </button>
              </div>}
        </div>

        {liveActive&&playback.phase==='ready'&&playback.verifiedCount<playback.stepCount&&<div className="tutorial-video-deadlock-warn" role="alert">
          检测到 {playback.stepCount-playback.verifiedCount} 步存在物理卡死/挡环干涉（现实中无法无穿模装入），视频中已标红提醒；若这是之前保存的示例旧副本，建议从「示例项目」重新打开最新版。
        </div>}

        {showingCached&&cachedVideo
          ?<div className="tutorial-video-cache-bar">
            <span>同项目与同配置已直接命中会话缓存（{formatBytes(cachedVideo.sizeBytes)}），无需重新渲染，关闭软件后自动清除。</span>
            <button type="button" className="button gallery-secondary" onClick={()=>{deleteCachedTutorialVideo(cachedVideo.key);setNotice('已清除当前视频缓存')}}>
              <Trash2 size={13}/>清除此缓存
            </button>
          </div>
          :liveActive&&playback.phase==='ready'&&<div className="tutorial-video-transport">
            <div className="tutorial-video-transport-btns">
              <button type="button" className="button gallery-secondary" disabled={busy} aria-label="上一步"
                onClick={()=>stageRef.current?.jumpStep(-1)}><SkipBack size={15}/></button>
              <button type="button" className="button gallery-secondary" disabled={busy}
                onClick={()=>stageRef.current?.togglePlay()}>
                {playback.playing?<><Pause size={15}/>暂停</>:<><Play size={15}/>播放</>}
              </button>
              <button type="button" className="button gallery-secondary" disabled={busy} aria-label="下一步"
                onClick={()=>stageRef.current?.jumpStep(1)}><SkipForward size={15}/></button>
            </div>
            <input type="range" className="tutorial-video-scrubber" aria-label="视频进度"
              min="0" max={Math.max(.1,liveActive?playback.totalDuration:estimatedDuration)} step="0.02"
              value={liveActive?Math.min(playback.currentTime,playback.totalDuration):0}
              disabled={busy}
              aria-valuetext={playback.detail?`第 ${playback.stepIndex+1} 步，${playback.partName}`:undefined}
              onKeyDown={e=>{
                if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return
                e.preventDefault()
                stageRef.current?.jumpStep(e.key==='ArrowRight'||e.key==='ArrowUp'?1:-1)
              }}
              onChange={e=>stageRef.current?.seek(Number(e.target.value))}/>
            <span className="tutorial-video-time">
              {formatTime(liveActive?playback.currentTime:0)} / {formatTime(liveActive?playback.totalDuration:estimatedDuration)}
            </span>
          </div>}
        {(notice||error)&&<p className={'tutorial-video-status'+(error?' is-error':'')} role={error?'alert':'status'}>
          {error||notice}
        </p>}
      </div>

      <aside className="tutorial-video-sidebar" aria-label="视频参数设置">
        {liveActive&&<div className="tutorial-video-checks">
          {playback.phase==='ready'&&<label className="tutorial-video-field">
            <select aria-label="定位零件" value={playback.labels?.[playback.stepIndex]?playback.stepIndex:''} disabled={busy}
              onChange={e=>stageRef.current?.selectStep(Number(e.target.value))}>
              <option disabled value="">按步骤定位零件</option>
              {playback.labels?.map((label,i)=><option key={i} value={i}>{label}</option>)}
            </select>
          </label>}
          <strong>{playback.phase!=='ready'?'逐步教学':playback.stepIndex>=0&&playback.stepIndex<playback.stepCount
            ?`第 ${playback.stepIndex+1} / ${playback.stepCount} 步 · ${playback.partId}`
            :playback.currentTime<videoTiming(playback.stepCount,settings).intro?'片头':'成品展示'}</strong>
          {playback.detail&&<span><i className="tutorial-part-color" title={playback.color} style={{backgroundColor:playback.color}}/>{playback.detail}</span>}
          <div className="tutorial-step-actions">
          <button type="button" className="button gallery-secondary" disabled={busy}
            onClick={()=>stageRef.current?.restart()}>从头播放</button>
          <button type="button" className="button gallery-secondary" disabled={busy}
            onClick={()=>stageRef.current?.replayStep()}><RotateCcw size={14}/>重播这一步</button>
          </div>
          <label><input type="checkbox" checked={settings.highlight} disabled={busy}
            onChange={e=>updateSettings({highlight:e.target.checked})}/>高亮当前零件和连接件</label>
          {settings.highlight&&<small>橙光标出当前件，蓝光标出与它直接相连的已装零件。</small>}
          <label><input type="checkbox" checked={pauseEach} disabled={busy}
            onChange={e=>setPauseEach(e.target.checked)}/>每步拼完暂停（仅预览）</label>
        </div>}
        <label className="tutorial-video-field">
          <span>画幅比例</span>
          <select value={settings.aspect} disabled={playback.recording}
            onChange={e=>updateSettings({aspect:e.target.value as VideoAspect})}>
            {Object.entries(videoAspects).map(([id,item])=><option key={id} value={id}>{item.name}</option>)}
          </select>
        </label>
        <label className="tutorial-video-field">
          <span>导出清晰度</span>
          <select value={settings.resolution} disabled={playback.recording}
            onChange={e=>updateSettings({resolution:e.target.value as VideoResolution})}>
            {Object.entries(videoResolutions).map(([id,item])=><option key={id} value={id}>{item.name}</option>)}
          </select>
        </label>
        <label className="tutorial-video-field">
          <span>演示节奏</span>
          <select value={settings.pace} disabled={playback.recording}
            onChange={e=>updateSettings({pace:e.target.value as VideoPace})}>
            {Object.entries(videoPaces).map(([id,item])=><option key={id} value={id}>{item.name}</option>)}
          </select>
        </label>
        <label className="tutorial-video-field">
          <span>画面风格</span>
          <select value={settings.theme} disabled={playback.recording}
            onChange={e=>updateSettings({theme:e.target.value as VideoTheme})}>
            {Object.entries(videoThemes).map(([id,item])=><option key={id} value={id}>{item.name}</option>)}
          </select>
        </label>

        <details><summary>更多设置</summary><h3>画面元素</h3>
        <div className="tutorial-video-checks">
          <label><input type="checkbox" checked={settings.showCaptions} disabled={playback.recording}
            onChange={e=>updateSettings({showCaptions:e.target.checked})}/>步骤编号与零件字幕</label>
          <label><input type="checkbox" checked={settings.showGuideArrow} disabled={playback.recording}
            onChange={e=>updateSettings({showGuideArrow:e.target.checked})}/>装配轨迹引导箭头</label>
          <label><input type="checkbox" checked={settings.showIntroOutro} disabled={playback.recording}
            onChange={e=>updateSettings({showIntroOutro:e.target.checked})}/>片头标题与 360° 片尾展示</label>
          <label><input type="checkbox" checked={settings.soundEffects} disabled={playback.recording}
            onChange={e=>updateSettings({soundEffects:e.target.checked})}/>卡入提示音效（同步录进视频）</label>
        </div>

        <h3>缓存设置</h3>
        <div className="tutorial-video-checks">
          <label><input type="checkbox" checked={settings.cacheSessionVideo} disabled={playback.recording}
            onChange={e=>updateSettings({cacheSessionVideo:e.target.checked})}/>会话期间缓存已生成的视频（同配置直接观看，关闭软件清除）</label>
        </div>
        {cacheStats.count>0&&<div className="tutorial-video-cache-summary">
          <span>本次已缓存 {cacheStats.count} 个（{formatBytes(cacheStats.totalBytes)}）</span>
          <button type="button" className="tutorial-video-link-btn" disabled={playback.recording}
            onClick={()=>{clearTutorialVideoCache();setNotice('已清空本次会话的全部视频缓存')}}>
            清空
          </button>
        </div>}

        <button type="button" className="button gallery-secondary tutorial-video-reset"
          disabled={playback.recording} onClick={resetSettings}>
          <RotateCcw size={14}/>恢复默认参数
        </button>
      </details></aside>
    </div>
  </div>;

  if(onClose){
    return <div className="tutorial-video-backdrop" role="dialog" aria-modal="true" aria-label="拼装教程视频">
      {content}
    </div>;
  }
  return content;
}
