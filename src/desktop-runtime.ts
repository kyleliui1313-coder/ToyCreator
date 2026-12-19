import {invoke as nativeInvoke, isTauri, type InvokeArgs, type InvokeOptions} from '@tauri-apps/api/core';

export const desktopRuntime=()=>typeof window!=='undefined'&&isTauri();
export async function invoke<T>(command:string,args?:InvokeArgs,options?:InvokeOptions){
  try{return await nativeInvoke<T>(command,args,options)}
  catch(error){throw error instanceof Error?error:new Error(String(error))}
}
