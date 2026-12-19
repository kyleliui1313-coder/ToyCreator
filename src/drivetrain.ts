import {Vector3} from 'three';
import {matingWorld,portWorld,type AssemblyDocument,type Endpoint,type PartInstance} from './assembly';
import {portsForPart,type ConnectionPort} from './connection-catalog';
import type {DrivetrainConfig} from './drivetrain-config';

export type DriveRotor = {
  axis: Vector3;
  pivot: Vector3;
  members: PartInstance[];
  rpm: number;
};
type DrivePlan = {rotors: DriveRotor[]; error?: never} | {error: string; rotors?: never};

export function driveAxisPorts(partId: string) {
  return portsForPart(partId).filter(port => port.kind === 'axle' || port.kind === 'axle-hole');
}

function portAxis(port: ConnectionPort, instance: PartInstance) {
  return {axis: portWorld(port, instance).normal.normalize(), pivot: matingWorld(port, instance)};
}

function coaxial(a: ReturnType<typeof portAxis>, b: ReturnType<typeof portAxis>) {
  return Math.abs(a.axis.dot(b.axis)) >= .999
    && b.pivot.clone().sub(a.pivot).cross(a.axis).length() <= .05;
}

export function planDrivetrain(doc: AssemblyDocument, config: DrivetrainConfig): DrivePlan {
  if (!config.input) return {error: '请选择输入旋转轴'};
  if (config.gear && !config.gear.output) return {error: '请选择输出旋转轴'};

  const parts = new Map(doc.instances.map(instance => [instance.id, instance]));
  const ports = new Map([...new Set(doc.instances.map(instance => instance.partId))]
    .map(partId => [partId, new Map(portsForPart(partId).map(port => [port.id, port]))]));
  function resolve(endpoint: Endpoint) {
    const instance = parts.get(endpoint.instanceId);
    const port = instance && ports.get(instance.partId)?.get(endpoint.portId);
    return instance && port ? {instance, port} : undefined;
  }
  const neighbors = new Map(doc.instances.map(instance => [instance.id, new Set<string>()]));
  function join(a: string, b: string) {
    neighbors.get(a)?.add(b);
    neighbors.get(b)?.add(a);
  }
  for (const group of doc.groups ?? []) {
    for (const id of group.memberIds.slice(1)) join(group.memberIds[0], id);
  }

  const universalJoints = new Map<string, PartInstance[]>();
  for (const mate of doc.connections) {
    const a = resolve(mate.a), b = resolve(mate.b);
    if (!a || !b) continue;
    const kinds = [a.port.kind, b.port.kind];
    if ((kinds.includes('axle') && kinds.includes('axle-hole'))
      || (kinds.includes('rim') && kinds.includes('tire'))) {
      join(a.instance.id, b.instance.id);
    }
    if (a.port.family === 'universal-3l' && b.port.family === 'universal-3l') {
      const [core, yoke] = a.instance.partId === '62519' ? [a.instance, b.instance] : [b.instance, a.instance];
      const yokes = universalJoints.get(core.id) ?? [];
      yokes.push(yoke);
      universalJoints.set(core.id, yokes);
    }
  }
  // At the straight nominal pose, both yokes and the cross turn as one rotor.
  for (const [core, yokes] of universalJoints) {
    if (yokes.length !== 2) continue;
    const [a, b] = yokes;
    const aPort = driveAxisPorts(a.partId).find(port => port.kind === 'axle-hole');
    const bPort = driveAxisPorts(b.partId).find(port => port.kind === 'axle-hole');
    if (aPort && bPort && coaxial(portAxis(aPort, a), portAxis(bPort, b))) {
      join(core, a.id);
      join(core, b.id);
    }
  }

  function rotor(endpoint: Endpoint, rpm: number): DriveRotor | undefined {
    const resolved = resolve(endpoint);
    if (!resolved || !['axle', 'axle-hole'].includes(resolved.port.kind)) return;
    const ids = new Set([resolved.instance.id]);
    for (const id of ids) for (const neighbor of neighbors.get(id) ?? []) ids.add(neighbor);
    return {...portAxis(resolved.port, resolved.instance), rpm, members: [...ids].map(id => parts.get(id)!)};
  }

  const input = rotor(config.input, config.rpm * config.direction);
  if (!input) return {error: '输入轴接口已不存在，请重新选择'};
  const rotors = [input];
  const gear = config.gear;
  if (gear?.output) {
    const output = rotor(gear.output, input.rpm * gear.inputTeeth / gear.outputTeeth * gear.direction);
    if (!output) return {error: '输出轴接口已不存在，请重新选择'};
    const inputMembers = new Set(input.members.map(member => member.id));
    if (output.members.some(member => inputMembers.has(member.id))) {
      return {error: '输入轴与输出轴属于同一组同转零件，请选择另一根轴'};
    }
    rotors.push(output);
  }

  for (const moving of rotors) {
    const ids = new Set(moving.members.map(member => member.id));
    for (const mate of doc.connections) {
      if (ids.has(mate.a.instanceId) === ids.has(mate.b.instanceId)) continue;
      const [movingEnd, fixedEnd] = ids.has(mate.a.instanceId) ? [mate.a, mate.b] : [mate.b, mate.a];
      const a = resolve(movingEnd), b = resolve(fixedEnd);
      if (!a || !b || !coaxial(moving, portAxis(a.port, a.instance))
        || !coaxial(moving, portAxis(b.port, b.instance))) {
        return {error: '旋转轴与装配连接不共轴，请检查所选接口或固定组合'};
      }
    }
  }
  return {rotors};
}
