import type {PartInstance} from './assembly';
import {mirroredPartId} from './mirror';

export type AssemblySymmetry={
  axis:0|2;
  plane:number;
  partner:Map<string,string>;
};

function normalizeHandedName(name:string){
  const trimmed=name.trim().replace(/\s*·\s*镜像$/,'');
  const latin=trimmed.replace(/([\s_-])([FRfr]?)[LRlr]$/,'$1$2*');
  if(latin!==trimmed)return latin;
  const zh=trimmed.replace(/[左右]/g,'*');
  if(zh!==trimmed)return zh;
  return undefined;
}

function family(part:PartInstance,partNames?:ReadonlyMap<string,string>){
  const id=part.partId.replace(/^mirror-x:/,'');
  const other=mirroredPartId(id);
  const base=other.startsWith('mirror-x:')?id:[id,other].sort()[0];
  let key=base.replace(/-([fr]?)[lr]$/i,'-$1*');
  // Custom / kit parts often carry unique UUID partIds while sharing handed names (e.g. "D02 终传盒 RL" / "D02 终传盒 RR").
  if(key===id&&partNames){
    const name=partNames.get(part.partId);
    const handed=name&&normalizeHandedName(name);
    if(handed)key='name:'+handed;
  }
  return key+':'+(part.bodyScale??[1,1,1]).join(',');
}

// Vote for a single vertical mirror plane. Part origins are stable even on
// handed meshes with asymmetric bounds. Ignore ambiguous coincident copies.
export function assemblySymmetry(
  instances:PartInstance[],
  partNames?:ReadonlyMap<string,string>,
):AssemblySymmetry|undefined{
  const parts=instances.map(p=>({id:p.id,key:family(p,partNames),pos:p.position.map(v=>Math.round(v*100))}));
  let best:AssemblySymmetry|undefined;
  for(const axis of [2,0] as const){
    const rows=new Map<string,Map<number,string|null>>();
    let min=Infinity,max=-Infinity;
    for(const {id,key,pos} of parts){
      const rowKey=key+':'+pos[1]+':'+pos[2-axis];
      let row=rows.get(rowKey);
      if(!row){row=new Map();rows.set(rowKey,row);}
      const x=pos[axis];
      min=Math.min(x,min);max=Math.max(x,max);
      row.set(x,row.has(x)?null:id);
    }
    const votes=new Map<number,number>();
    for(const row of rows.values()){
      for(const [x,a] of row)for(const [y,b] of row){
        if(a&&b&&x<y)votes.set(x+y,(votes.get(x+y)??0)+1);
      }
    }
    let sum=0,count=0;
    for(const [candidate,n] of votes){
      if(n>count||(n===count&&Math.abs(candidate-min-max)<Math.abs(sum-min-max))){
        sum=candidate;count=n;
      }
    }
    // A few repeated pins in an otherwise unrelated build are weak evidence.
    if(count*2<instances.length*.15||count*2<=(best?.partner.size??0))continue;
    const partner=new Map<string,string>();
    for(const row of rows.values()){
      for(const [x,a] of row){
        const b=row.get(sum-x);
        if(a&&b&&a!==b)partner.set(a,b);
      }
    }
    best={axis,plane:sum/200,partner};
  }
  return best;
}
