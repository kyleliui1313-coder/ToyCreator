import {Vector3} from 'three';
import {compatible, pinApproach, pinFitPenalty, mateOccupancy, matingWorld, occupancyOverlaps, type Mate, type Occupancy, type PartInstance, type Vec3} from './assembly';
import {portsForPart, type ConnectionPort} from './connection-catalog';
import {shaftEngagement} from './shaft';

export type SnapTarget = {instance: PartInstance; port: ConnectionPort; source: ConnectionPort};
type IndexedPort = Omit<SnapTarget, 'source'> & {point: Vector3; order: number};
const radius = 10;
const cell = (coordinate: number) => Math.floor(coordinate / radius);
const key = (x: number, y: number, z: number) => `${x},${y},${z}`;

export function prepareDragSnap(instance: PartInstance, memberIds: Set<string>, instances: PartInstance[], connections: Mate[]) {
  const occupied = new Map<string, Occupancy[]>();
  for (const mate of connections) {
    if (memberIds.has(mate.a.instanceId) !== memberIds.has(mate.b.instanceId)) continue;
    for (const entry of mateOccupancy(mate, instances)) {
      const ports = occupied.get(entry.instanceId) ?? [];
      ports.push(entry);
      occupied.set(entry.instanceId, ports);
    }
  }
  function openPorts(part: PartInstance) {
    const used = occupied.get(part.id);
    return portsForPart(part.partId).filter(port => {
      const candidate: Occupancy = {instanceId: part.id, group: port.group, bar: port.kind==='bar'&&port.family==='bar-3.2'?port:undefined, range: shaftEngagement(part.partId, port)};
      return !used?.some(entry => occupancyOverlaps(entry, candidate));
    });
  }
  const approaches=new Map<ConnectionPort,ReturnType<typeof pinApproach>>();
  function approach(port:ConnectionPort,id:string){
    let side=approaches.get(port);
    if(!side){
      side=pinApproach(port,portsForPart(id),id);
      approaches.set(port,side);
    }
    return side;
  }
  const atOrigin: PartInstance = {...instance, position: [0, 0, 0]};
  const sources = openPorts(instance).map(port => ({port, anchor: matingWorld(port, atOrigin)}));
  const cells = new Map<string, IndexedPort[]>();
  let order = 0;
  for (const target of instances) {
    if (memberIds.has(target.id) || !target.visible) continue;
    for (const port of openPorts(target)) {
      if (!sources.some(source => compatible(source.port, port))) continue;
      const point = matingWorld(port, target), id = key(cell(point.x), cell(point.y), cell(point.z));
      const bucket = cells.get(id) ?? [];
      bucket.push({instance: target, port, point, order: order++});
      cells.set(id, bucket);
    }
  }
  const point = new Vector3();
  function candidates(position:Vec3){
    const hits:{target:SnapTarget;distance:number;order:number;penalty:number}[]=[];
    for (const {port: source, anchor} of sources) {
      point.set(...position).add(anchor);
      for (let x = cell(point.x - radius); x <= cell(point.x + radius); x++) {
        for (let y = cell(point.y - radius); y <= cell(point.y + radius); y++) {
          for (let z = cell(point.z - radius); z <= cell(point.z + radius); z++) {
            for (const target of cells.get(key(x, y, z)) ?? []) {
              const distance = point.distanceTo(target.point);
              if(distance>=radius||!compatible(source,target.port))continue;
              const side=source.kind==='pin'?approach(target.port,target.instance.partId):
                target.port.kind==='pin'?approach(source,instance.partId):'open';
              const penalty=pinFitPenalty(source,target.port,side);
              if(!Number.isFinite(penalty))continue;
              hits.push({penalty,target:{instance:target.instance,port:target.port,source},distance,order:target.order});
            }
          }
        }
      }
    }
    return hits.sort((a,b)=>a.distance-b.distance||a.penalty-b.penalty||a.order-b.order).map(h=>h.target);
  }
  return Object.assign((position:Vec3):SnapTarget|null=>candidates(position)[0]??null,{candidates});
}
