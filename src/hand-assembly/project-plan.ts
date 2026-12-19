import {Vector3} from 'three';
import {compatible, mateError, portWorld, type AssemblyDocument, type PartInstance} from '../assembly';
import {shaftLength} from '../shaft';
import {portsForPart} from '../connection-catalog';

export type ProjectAssemblyStep = {
  instance: PartInstance;
  direction: Vector3;
  travel: number;
  connector?: string;
  keyed: boolean;
  quarterTurnSymmetry?: boolean;
};

export function planProjectAssembly(document: AssemblyDocument): ProjectAssemblyStep[] {
  const remaining = new Map(document.instances.map(instance => [instance.id, instance]));
  const neighbors = new Map(document.instances.map(instance => [instance.id, new Map<string, Omit<ProjectAssemblyStep, 'instance'>>()]));
  const contactCounts = new Map<string, number>();
  const steps: ProjectAssemblyStep[] = [];

  for (const mate of document.connections) {
    const a = remaining.get(mate.a.instanceId), b = remaining.get(mate.b.instanceId);
    if (!a || !b || a === b) continue;
    const aPort = portsForPart(a.partId).find(port => port.id === mate.a.portId);
    const bPort = portsForPart(b.partId).find(port => port.id === mate.b.portId);
    if (!aPort || !bPort || !compatible(aPort, bPort)) continue;
    try {
      const error = mateError(mate, [a, b]);
      if (error.distance > .03 || error.axisDot > -.999 || error.phaseError > .001) continue;
    } catch {
      continue;
    }

    const kinds = [aPort.kind, bPort.kind];
    const keyed = (kinds.includes('axle') && kinds.includes('axle-hole')) || kinds.includes('profile-plug');
    const travel = Math.max(2, Math.min(aPort.depth ?? 8, bPort.depth ?? 8, 16));
    for (const [moving, fixed, socket] of [[a, b, bPort], [b, a, aPort]] as const) {
      const links = neighbors.get(moving.id)!;
      if (!links.has(fixed.id)) {
        links.set(fixed.id, {
          direction: portWorld(socket, fixed).normal.normalize(), connector: socket.label, travel, keyed,
          quarterTurnSymmetry: keyed && !!shaftLength(moving.partId) && moving.bodyScale?.[1] === moving.bodyScale?.[2],
        });
      }
    }
  }

  while (remaining.size > 0) {
    let next: PartInstance | undefined;
    let bestContacts = -1, bestNeighbors = -1;
    for (const instance of remaining.values()) {
      const links = neighbors.get(instance.id)!;
      const attached = contactCounts.get(instance.id) ?? 0;
      if (attached < bestContacts || (attached === bestContacts && links.size <= bestNeighbors)) continue;
      next = instance;
      bestContacts = attached;
      bestNeighbors = links.size;
    }

    // Only the chosen part needs its first installed interface. Cache counts
    // for the other candidates instead of materializing their links on every pass.
    let nextLink: Omit<ProjectAssemblyStep, 'instance'> | undefined;
    for (const [id, link] of neighbors.get(next!.id)!) {
      if (remaining.has(id)) contactCounts.set(id, (contactCounts.get(id) ?? 0) + 1);
      else nextLink ??= link;
    }
    steps.push({instance: next!, ...(nextLink ?? {direction: new Vector3(0, 1, 0), travel: 0, keyed: false})});
    remaining.delete(next!.id);
  }
  return steps;
}
