import type {ConnectionPort} from './connection-catalog';
// Plain shafts only: collars, shoulders and compound crankshafts cannot slide freely.
const lengths:Record<string,number>={'3704':2,'32062':2,'4519':3,'3705':4,'32073':5,'3706':6,'44294':7,'3707':8,'60485':9,'3737':10,'23948':11,'3708':12,'tcx-std-ax-2l':2,'tcx-std-ax-6l':6,'tcx-std-ax-12l':12,'tcx-std-ax-14l':14};
export function shaftLength(id:string){return lengths[id.replace(/^mirror-x:/,'')]?lengths[id.replace(/^mirror-x:/,'')]*8:undefined}
export function shaftEngagement(id:string,p:ConnectionPort,depth=p.depth??8,slide=0):[number,number]|undefined{const plainPin=['2780','6558','tcx-std-pn-2l','tcx-std-pn-3l'].includes(id.replace(/^mirror-x:/,''))&&p.kind==='pin';if(!plainPin&&(!shaftLength(id)||p.kind!=='axle'))return;const center=p.position[0]+p.normal[0]*(slide+depth/2-(p.depth??8)/2);return[center-depth/2,center+depth/2]}
