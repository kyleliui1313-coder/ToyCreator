import type {Mate} from '../assembly';
import type {AssemblySymmetry} from '../assembly-symmetry';

type Branch={start:number;join?:number};
export type AssemblyShot={
  branch:Branch;
  joining:Branch[];
  connected:ReadonlySet<string>;
  // Omitted for the common case where the entire prefix is connected.
  visible?:ReadonlySet<string>;
  hold?:boolean;
  standalone:boolean;
  mirrorStep?:number;
  pairSide?:1|2;
  pair?:{side:1|2;axis:0|2};
};

// Each shot shows just the component the viewer is working on. A subassembly
// comes back into the main shot only when the active part actually connects it.
// Snapshot membership so seeking and recording never depend on playback history.
export function assemblyShots(ids:string[],connections:Pick<Mate,'a'|'b'>[],symmetry?:AssemblySymmetry):AssemblyShot[]{
  const neighbors=new Map(ids.map(id=>[id,new Set<string>()]));
  for(const {a,b} of connections){
    neighbors.get(a.instanceId)?.add(b.instanceId);
    neighbors.get(b.instanceId)?.add(a.instanceId);
  }
  type Group={branch:Branch;members:Set<string>};
  const installed=new Map<string,Group>();
  const shots:AssemblyShot[]=[];
  for(const [index,id] of ids.entries()){
    const step=index+1;
    const links=new Set<Group>();
    const connected=new Set<string>();
    for(const other of neighbors.get(id)!){
      const group=installed.get(other);
      if(group){links.add(group);connected.add(other)}
    }
    const [base,...others]=[...links].sort((a,b)=>a.branch.start-b.branch.start);
    const group:Group=base??{branch:{start:step},members:new Set<string>()};
    for(const other of others){
      other.branch.join=step;
      for(const member of other.members){
        group.members.add(member);
        installed.set(member,group);
      }
    }
    group.members.add(id);
    installed.set(id,group);
    shots.push({
      connected,
      branch:group.branch,joining:others.map(other=>other.branch),
      visible:group.members.size===step?undefined:new Set(group.members),
      standalone:!base&&index>0,
    });
  }
  // A loose gear or cover held for one step should stay in context so the
  // viewer can see exactly where to support it while the shaft or pin enters.
  for(const [i,shot] of shots.entries()){
    const next=shots[i+1];
    if(shot.standalone&&shot.branch.join===i+2&&next.joining.length===1){
      shot.hold=true;
      shot.standalone=false;
      shot.visible=next.visible&&new Set([...next.visible].filter(id=>id!==ids[i+1]));
    }
  }
  if(symmetry){
    const steps=new Map(ids.map((id,i)=>[id,i+1]));
    for(const [i,id] of ids.entries()){
      const other=symmetry.partner.get(id);
      if(!other)continue;
      const paired=steps.get(other);
      if(!paired)continue;
      shots[i].mirrorStep=paired;
      if(paired===i+2)shots[i].pairSide=1;
      if(paired===i)shots[i].pairSide=2;
    }
    for(let i=1;i<shots.length;i++){
      const a=shots[i-1],b=shots[i];
      if(a.branch!==b.branch||a.hold||b.hold||a.standalone||b.standalone||a.joining.length||b.joining.length)continue;
      if(symmetry.partner.get(ids[i-1])!==ids[i])continue;
      a.pair={side:1,axis:symmetry.axis};
      b.pair={side:2,axis:symmetry.axis};
    }
  }
  return shots;
}

export function shotCaption(shot:AssemblyShot){
  if(shot.hold)return '扶住定位 · 下一步固定';
  const {branch,joining}=shot;
  if(joining.length){
    return '合装第 '+joining.map(b=>b.start).join('、')+' 步的组件';
  }
  if(branch.start===1)return '';
  if(!branch.join)return '独立组件 · 未连接到主体';
  return '预装组件（第 '+branch.start+' 步）· 第 '+branch.join+' 步合装';
}
