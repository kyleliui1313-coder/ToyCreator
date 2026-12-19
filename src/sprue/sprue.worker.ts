import Manifold from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import {generateSprue} from './geometry';
import type {SprueMessage,SprueRequest} from './types';

function send(message:SprueMessage,transfer:Transferable[]=[]){
  self.postMessage(message,{transfer});
}

self.addEventListener('message',async (event:MessageEvent<SprueRequest>)=>{
  try{
    const api=await Manifold({locateFile:()=>wasmUrl});
    api.setup();
    const boards=await generateSprue(api,event.data,label=>send({kind:'progress',label}));
    send({kind:'result',boards},boards.map(board=>board.stl));
  }catch(error){
    send({kind:'error',message:error instanceof Error?error.message:'流道板生成失败。'});
  }
});
