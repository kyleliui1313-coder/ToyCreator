import {Mesh,Vector3} from 'three';
import type {AssemblyDocument,Vec3} from '../assembly';
import {bodyScaleKey} from '../body-scale';
import {disposeInstanceAsset,loadInstanceAsset} from '../instance-asset';
import {partCode,type Part} from '../types';
import type {SprueSource} from './types';

export const verifiedParts=new Set(['tcx-std-bm-15','tcx-std-bm-07','tcx-std-bm-11','tcx-std-bm-05','tcx-std-bm-03','tcx-std-pn-2l','tcx-std-pn-3l','tcx-std-bm-02','tcx-std-ax-14l','tcx-std-gr-24t','tcx-std-ax-6l','tcx-std-gr-8t','tcx-std-bs-1l','tcx-std-wh-f1','tcx-std-tr-f1','tcx-std-bs-half','tcx-std-pn-perp','ap1-f1-front-wing','ap1-f1-nose-cone','tcx-std-ax-2l','ap1-f1-sidepod-l','ap1-f1-sidepod-r','ap1-f1-bargeboard-l','ap1-f1-bargeboard-r','ap1-f1-cockpit-halo','ap1-f1-engine-cover','ap1-f1-rear-wing','ap1-f1-rear-diffuser','ap1-f1-wheel-cover','ap1-f1-aero-winglet','40490','41239','10928','12799','15100','2780','32062','32123b','32278','32316','32523','32524','32525',
  '3648b','3708','3713','43857','44309','55978','56145','6558']);
export type StockGroup={key:string; part:Part; scale?:Vec3; ids:string[]; visibleIds:string[]};

export function projectStock(doc:AssemblyDocument,parts:Part[]){
  const catalog=new Map(parts.map(part=>[part.id,part])),groups=new Map<string,StockGroup>();
  let excluded=0;
  for(const instance of doc.instances){
    const part=catalog.get(instance.partId);
    if(!part||part.referenceModel){excluded++;continue}
    const key=JSON.stringify([part.id,bodyScaleKey(instance.bodyScale)]);
    let group=groups.get(key);
    if(!group){
      group={key,part,scale:instance.bodyScale,ids:[],visibleIds:[]};
      groups.set(key,group);
    }
    group.ids.push(instance.id);
    if(instance.visible)group.visibleIds.push(instance.id);
  }
  return {groups:[...groups.values()],excluded};
}

export async function prepareStock(group:StockGroup,quantity:number):Promise<SprueSource>{
  const {part,scale}=group;
  const label=part.name+' · '+partCode(part);
  if(!scale&&!part.mirrorX&&part.sourceType==='ldraw'&&verifiedParts.has(part.id)
    &&part.model===`/models/parts/${part.id}.mpd`)return {label,quantity,repairedId:part.id};
  const asset=await loadInstanceAsset(part,scale);
  try{
    const meshes:Float32Array[]=[],point=new Vector3();
    asset.traverse(object=>{
      if(!(object instanceof Mesh))return;
      const {geometry,matrixWorld}=object,position=geometry.getAttribute('position'),index=geometry.getIndex();
      const count=index?.count??position?.count??0;
      if(!count)return;
      const vertices=new Float32Array(count*3);
      const winding=matrixWorld.determinant()<0?[0,2,1]:[0,1,2];
      for(let i=0;i+2<count;i+=3){
        for(let corner=0;corner<3;corner++){
          const at=i+winding[corner];
          point.fromBufferAttribute(position,index?index.getX(at):at).applyMatrix4(matrixWorld);
          point.toArray(vertices,(i+corner)*3);
        }
      }
      meshes.push(vertices);
    });
    if(!meshes.length)throw Error(label+' 没有可打印网格。');
    return {label,quantity,meshes};
  }finally{disposeInstanceAsset(asset)}
}
