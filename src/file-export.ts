import {desktopRuntime,invoke} from './desktop-runtime';

export type ExportResult = {kind:'file'; path:string} | {kind:'download'} | {kind:'cancelled'};

export async function exportBlob(blob:Blob, name:string):Promise<ExportResult>{
  const dot=name.lastIndexOf('.');
  let stem=name.slice(0,dot).replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').trim().replace(/[. ]+$/,'')||'ToyCreator';
  if(/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem))stem='_'+stem;
  const filename=stem+name.slice(dot);
  if(desktopRuntime()){
    const path=await invoke<string|null>('export_desktop_file',await blob.arrayBuffer(),{
      headers:{'x-toycreator-export-name':encodeURIComponent(filename)},
    });
    return path?{kind:'file',path}:{kind:'cancelled'};
  }
  const url=URL.createObjectURL(blob);
  const anchor=document.createElement('a');
  anchor.href=url;
  anchor.download=filename;
  try{anchor.click()}finally{setTimeout(()=>URL.revokeObjectURL(url),1000)}
  return{kind:'download'};
}

export function exportMessage(result:ExportResult){
  return result.kind==='file'?'已导出到 '+result.path:result.kind==='download'?'文件已下载':'';
}
