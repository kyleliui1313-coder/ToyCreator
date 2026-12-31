import type {ConnectionPort} from './connection-catalog';
// Plain shafts only: collars, shoulders and compound crankshafts cannot slide freely.
const lengths:Record<string,number>={
  '50451':16,
  '3704':2,'32062':2,'4519':3,'3705':4,'32073':5,'3706':6,'44294':7,'3707':8,'60485':9,'3737':10,'23948':11,'3708':12,
  'tcx-std-ax-2l':2,'tcx-std-ax-3l':3,'tcx-std-ax-4l':4,'tcx-std-ax-5l':5,'tcx-std-ax-6l':6,'tcx-std-ax-7l':7,
  'tcx-std-ax-8l':8,'tcx-std-ax-9l':9,'tcx-std-ax-10l':10,'tcx-std-ax-12l':12,'tcx-std-ax-14l':14,'tcx-std-ax-16l':16,
};
export function shaftLength(id:string){
  const length=lengths[id.replace(/^mirror-x:/,'')];
  return length?length*8:undefined;
}
export function shaftEngagement(id:string,p:ConnectionPort,depth=p.depth??8,slide=0):[number,number]|undefined{
  if(p.kind==='pin'){
    const base=id.replace(/^mirror-x:/,'');
    if(!['2780','6558','42924','4459','61332','tcx-std-pn-2l','tcx-std-pn-3l','tcx-std-pn-2l-sm','tcx-std-pn-3l-sm'].includes(base))return;
  }else if(p.kind!=='axle'||!shaftLength(id))return;
  const center=p.position[0]+p.normal[0]*(slide+depth/2-(p.depth??8)/2);
  return [center-depth/2,center+depth/2];
}
