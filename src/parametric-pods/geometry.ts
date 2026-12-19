import * as THREE from 'three';
import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import { computePodLayout, normalizeParametricSpec, type ParametricPodSpec } from './types';

const BORE_R = 2.44;
const RELIEF_R = 3.05;
const RELIEF_D = 0.85;
const LUG_R = 3.8;
const LUG_T = 7.8;

function disposeAll(list: Manifold[]) {
  for (const item of list) {
    try { item.delete(); } catch { /* ignore already deleted */ }
  }
}

function makeBox(api: ManifoldToplevel, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): Manifold {
  const lx = Math.max(0.05, x1 - x0);
  const ly = Math.max(0.05, y1 - y0);
  const lz = Math.max(0.05, z1 - z0);
  const raw = api.Manifold.cube([lx, ly, lz], true);
  try {
    return raw.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  } finally {
    raw.delete();
  }
}

function makeCyl(api: ManifoldToplevel, cx: number, cy: number, cz: number, axis: 0 | 1 | 2, radius: number, span: number, segments = 28): Manifold {
  const raw = api.Manifold.cylinder(span, radius, radius, segments, true);
  let oriented = raw;
  try {
    if (axis === 0) {
      oriented = raw.rotate(0, 90, 0);
      raw.delete();
    } else if (axis === 1) {
      oriented = raw.rotate(90, 0, 0);
      raw.delete();
    }
    const moved = oriented.translate(cx, cy, cz);
    oriented.delete();
    return moved;
  } catch (e) {
    try { oriented.delete(); } catch { /* ignore */ }
    throw e;
  }
}

function makePinBore(api: ManifoldToplevel, cx: number, cy: number, cz: number, axis: 1 | 2, depth = LUG_T): Manifold {
  const parts: Manifold[] = [];
  try {
    parts.push(makeCyl(api, cx, cy, cz, axis, BORE_R, depth + 1.2, 24));
    for (const s of [-1, 1]) {
      const off = s * (depth / 2 - RELIEF_D / 2);
      const px = cx;
      const py = axis === 1 ? cy + off : cy;
      const pz = axis === 2 ? cz + off : cz;
      parts.push(makeCyl(api, px, py, pz, axis, RELIEF_R, RELIEF_D + 0.16, 24));
    }
    return api.Manifold.union(parts);
  } finally {
    disposeAll(parts);
  }
}

function makeAxleBoreCross(api: ManifoldToplevel, cx: number, cy: number, cz: number, axis: 1 | 2, depth = 8.0): Manifold {
  const w = 1.96;
  const span = 4.92;
  const d = depth + 0.8;
  const parts: Manifold[] = [];
  try {
    if (axis === 1) {
      parts.push(makeBox(api, cx - span / 2, cx + span / 2, cy - d / 2, cy + d / 2, cz - w / 2, cz + w / 2));
      parts.push(makeBox(api, cx - w / 2, cx + w / 2, cy - d / 2, cy + d / 2, cz - span / 2, cz + span / 2));
      parts.push(makeCyl(api, cx, cy, cz, 1, 1.22, d, 18));
    } else {
      parts.push(makeBox(api, cx - span / 2, cx + span / 2, cy - w / 2, cy + w / 2, cz - d / 2, cz + d / 2));
      parts.push(makeBox(api, cx - w / 2, cx + w / 2, cy - span / 2, cy + span / 2, cz - d / 2, cz + d / 2));
      parts.push(makeCyl(api, cx, cy, cz, 2, 1.22, d, 18));
    }
    return api.Manifold.union(parts);
  } finally {
    disposeAll(parts);
  }
}

function makeStripLugX(api: ManifoldToplevel, x0: number, x1: number, y: number, z: number, axis: 1 | 2): Manifold {
  const parts: Manifold[] = [];
  try {
    parts.push(makeCyl(api, x0, y, z, axis, LUG_R, LUG_T, 24));
    if (Math.abs(x1 - x0) > 0.1) {
      parts.push(makeCyl(api, x1, y, z, axis, LUG_R, LUG_T, 24));
      const a = Math.min(x0, x1), b = Math.max(x0, x1);
      if (axis === 2) {
        parts.push(makeBox(api, a, b, y - LUG_R, y + LUG_R, z - LUG_T / 2, z + LUG_T / 2));
      } else {
        parts.push(makeBox(api, a, b, y - LUG_T / 2, y + LUG_T / 2, z - LUG_R, z + LUG_R));
      }
    }
    return api.Manifold.union(parts);
  } finally {
    disposeAll(parts);
  }
}

export type PodBuildOptions = {
  /** Open the closed appearance lid for interior inspection inside the pod editor preview. */
  openLid?: boolean;
};

function buildPodShellWithRails(api: ManifoldToplevel, spec: ParametricPodSpec, options?: PodBuildOptions): Manifold {
  const layout = computePodLayout(spec);
  const { bodyX0, bodyX1, bodyY0, bodyY1, outerW, innerL, innerW, bodyCenterX, railHalfZ, holeXs, mountAxis, dualMount } = layout;
  const w = spec.wallThickness;
  const halfW = outerW / 2;
  const style = spec.shellStyle ?? (spec.kind === 'engine-servo' ? 'servo-cowling' : 'open-bay');
  const closedLid = !!spec.enclosureLid && !options?.openLid;
  // Keep exterior side ribs strictly clear of the 8 mm mounting rail zone at Z = ±railHalfZ.
  const sideClearance = Math.max(0, railHalfZ - (mountAxis === 2 ? LUG_T / 2 : LUG_R) - halfW - 0.6);

  const additions: Manifold[] = [];
  const cuts: Manifold[] = [];

  try {
    // 1. Main body block
    const shellTopY = closedLid ? bodyY1 - (style === 'engine-hood' || style === 'fuel-tank' ? 1.6 : 0.4) : bodyY1;
    additions.push(makeBox(api, bodyX0, bodyX1, bodyY0, shellTopY, -halfW, halfW));

    // 2. Style-specific industrial exterior accents (strictly outside inner cavity & clear of mounts)
    const ribOut = Math.min(1.0, sideClearance);
    if (style === 'engine-hood') {
      // Sculpted twin-cam engine hood crown & intake ribs
      const crownW = Math.max(4, halfW * 0.72);
      if (closedLid) {
        additions.push(makeBox(api, bodyX0 + 1.8, bodyX1 - 1.8, shellTopY - 0.4, bodyY1, -crownW, crownW));
        const ribCount = Math.min(6, Math.max(2, Math.floor((bodyX1 - bodyX0 - 8) / 7)));
        const span = Math.max(4, bodyX1 - bodyX0 - 10);
        for (let i = 0; i < ribCount; i++) {
          const rx = bodyX0 + 5 + (i + 0.5) * (span / ribCount);
          additions.push(makeBox(api, rx - 1.1, rx + 1.1, bodyY1 - 0.3, bodyY1 + 0.7, -crownW * 0.88, crownW * 0.88));
        }
      }
      for (const s of [-1, 1] as const) {
        const zA = s * Math.max(innerW / 2 + 0.2, crownW - 1.2);
        const zB = s * (halfW + Math.min(0.45, sideClearance));
        additions.push(makeBox(api, bodyX0 + 1.2, bodyX1 - 1.2, shellTopY - 2.2, shellTopY + 0.4, Math.min(zA, zB), Math.max(zA, zB)));
      }
    } else if (style === 'fuel-tank') {
      // Aerodynamic shoulder dome + transverse ribs
      const shoulderW = Math.max(4, halfW * 0.78);
      if (closedLid) {
        additions.push(makeBox(api, bodyX0 + 1.4, bodyX1 - 1.4, shellTopY - 0.4, bodyY1 - 0.3, -shoulderW, shoulderW));
        additions.push(makeBox(api, bodyX0 + 3.2, bodyX1 - 3.2, bodyY1 - 0.7, bodyY1 + 0.5, -shoulderW * 0.65, shoulderW * 0.65));
      }
      if (ribOut >= 0.4) {
        for (const s of [-1, 1] as const) {
          const z0 = s > 0 ? halfW - 0.2 : -halfW - ribOut;
          const z1 = s > 0 ? halfW + ribOut : -halfW + 0.2;
          additions.push(makeBox(api, bodyX0 + 1.6, bodyX1 - 1.6, shellTopY - 2.6, shellTopY - 0.4, z0, z1));
        }
      }
    } else if (style === 'rear-drive') {
      // Armored rear drive / motor driver housing with heat-sink fins
      if (closedLid) {
        additions.push(makeBox(api, bodyX0 + 1.0, bodyX1 - 1.0, shellTopY - 0.4, bodyY1, -halfW * 0.82, halfW * 0.82));
        const finCount = Math.min(7, Math.max(2, Math.floor((bodyX1 - bodyX0 - 6) / 5.5)));
        const span = Math.max(4, bodyX1 - bodyX0 - 6);
        for (let i = 0; i < finCount; i++) {
          const fx = bodyX0 + 3 + (i + 0.5) * (span / finCount);
          additions.push(makeBox(api, fx - 0.8, fx + 0.8, bodyY1 - 0.2, bodyY1 + 0.85, -halfW * 0.76, halfW * 0.76));
        }
      }
      if (ribOut >= 0.4) {
        const finBottom = Math.max(5.2, bodyY0 + 7.0);
        const finTop = shellTopY - 1.8;
        if (finTop - finBottom >= 3.2) {
          const finCount = Math.min(4, Math.max(2, Math.floor((finTop - finBottom) / 3.0)));
          const step = (finTop - finBottom) / finCount;
          for (let i = 0; i < finCount; i++) {
            const fy = finBottom + i * step;
            for (const s of [-1, 1] as const) {
              const z0 = s > 0 ? halfW - 0.2 : -halfW - ribOut;
              const z1 = s > 0 ? halfW + ribOut : -halfW + 0.2;
              additions.push(makeBox(api, bodyX0 + 1.8, bodyX1 - 1.8, fy, fy + 1.2, z0, z1));
            }
          }
        }
      }
    } else if (spec.kind === 'engine-servo' || style === 'servo-cowling') {
      // Twin-cam valve cover / servo cowling top ribs along X
      for (const s of [-1, 1] as const) {
        const zInner = s * (innerW / 2 + 0.15);
        const zOuter = s * (halfW + Math.min(0.45, sideClearance));
        additions.push(makeBox(api, bodyX0 + 1.2, bodyX1 - 1.2, shellTopY - 2.4, shellTopY + 0.6, Math.min(zInner, zOuter), Math.max(zInner, zOuter)));
      }
      if (closedLid) {
        additions.push(makeBox(api, bodyX0 + 1.2, bodyX1 - 1.2, shellTopY - 0.4, bodyY1, -halfW * 0.84, halfW * 0.84));
      }
      // Side engine block cooling fins above the mounting rail zone (y >= 5.5 mm)
      const finBottom = Math.max(5.5, bodyY0 + 8.5);
      const finTop = shellTopY - 2.6;
      if (ribOut >= 0.4 && finTop - finBottom >= 4.0) {
        const finCount = Math.min(6, Math.max(2, Math.floor((finTop - finBottom) / 3.2)));
        const step = (finTop - finBottom) / finCount;
        for (let i = 0; i < finCount; i++) {
          const fy = finBottom + i * step;
          for (const s of [-1, 1] as const) {
            const z0 = s > 0 ? halfW - 0.2 : -halfW - ribOut;
            const z1 = s > 0 ? halfW + ribOut : -halfW + 0.2;
            additions.push(makeBox(api, bodyX0 + 2.0, bodyX1 - 2.0, fy, fy + 1.35, z0, z1));
          }
        }
      }
      // Subtle front/rear engine boss accents
      additions.push(makeBox(api, bodyX0 - 0.8, bodyX0 + 0.2, bodyY0 + 3.0, Math.min(shellTopY - 2.0, bodyY0 + 14.0), -halfW * 0.65, halfW * 0.65));
    } else {
      // Armored chassis tub: reinforced underside skid rails
      for (const s of [-1, 1] as const) {
        const zA = s * (halfW - 3.0), zB = s * (halfW - 0.4);
        additions.push(makeBox(api, bodyX0 + 1.5, bodyX1 - 1.5, bodyY0, bodyY0 + 1.4, Math.min(zA, zB), Math.max(zA, zB)));
      }
      // Upper retention lip flange around outer top perimeter
      if (ribOut >= 0.3) {
        for (const s of [-1, 1] as const) {
          const z0 = s > 0 ? halfW - 0.2 : -halfW - Math.min(0.7, ribOut);
          const z1 = s > 0 ? halfW + Math.min(0.7, ribOut) : -halfW + 0.2;
          additions.push(makeBox(api, bodyX0 + 0.8, bodyX1 - 0.8, shellTopY - 2.2, shellTopY, z0, z1));
        }
      }
    }

    // 3. Dual 8 mm integer-grid mounting rails at Y = 0, Z = ±railHalfZ + structural tie webs
    const xFirst = holeXs[0];
    const xLast = holeXs[holeXs.length - 1];
    for (const s of [-1, 1] as const) {
      const zRail = s * railHalfZ;
      additions.push(makeStripLugX(api, xFirst, xLast, 0, zRail, mountAxis));
      // Tie bridge cleanly into the outer wall (extends slightly inside wall so union is 100% solid)
      const zWall = s * (halfW - Math.min(1.2, w * 0.55));
      const zInnerEdge = s * (railHalfZ - (mountAxis === 2 ? LUG_T / 2 - 0.6 : LUG_R - 0.6));
      const bridgeX0 = Math.max(bodyX0 + 0.5, xFirst - 2.4);
      const bridgeX1 = Math.min(bodyX1 - 0.5, xLast + 2.4);
      if (bridgeX1 > bridgeX0 + 1.0) {
        additions.push(makeBox(api, bridgeX0, bridgeX1, -3.5, 3.5, Math.min(zWall, zInnerEdge), Math.max(zWall, zInnerEdge)));
      } else {
        // Fallback when a locked mount extends past a compact cavity: connect via floor-level side wings
        const spanX0 = Math.min(bodyX0 + 1.0, xFirst);
        const spanX1 = Math.max(bodyX1 - 1.0, xLast);
        additions.push(makeBox(api, spanX0, spanX1, -3.5, 2.5, Math.min(zWall, zInnerEdge), Math.max(zWall, zInnerEdge)));
      }
      // Optional upper mounting lugs at Y = +16 when dualMount
      if (dualMount && bodyY1 >= 20) {
        for (const ux of [xFirst, xLast]) {
          additions.push(makeCyl(api, ux, 16, zRail, 2, LUG_R, LUG_T, 24));
          additions.push(makeBox(api, ux - 3.2, ux + 3.2, 12.6, 19.4, Math.min(zWall, zInnerEdge), Math.max(zWall, zInnerEdge)));
        }
      }
    }

    // 4. Inner component cavity (closed roof when enclosureLid is active; open-top otherwise or in cutaway preview)
    const cavX0 = bodyCenterX - innerL / 2;
    const cavX1 = bodyCenterX + innerL / 2;
    const cavY0 = bodyY0 + w;
    const cavY1 = closedLid ? cavY0 + layout.innerH : bodyY1 + 3.0;
    const cavZ0 = -innerW / 2;
    const cavZ1 = innerW / 2;
    cuts.push(makeBox(api, cavX0, cavX1, cavY0, cavY1, cavZ0, cavZ1));

    // Engine-servo shaft clearance: open circular shaft port at X=0 when closed, or alignment notch when open
    if (spec.kind === 'engine-servo') {
      if (closedLid) {
        if (0 >= cavX0 + 2 && 0 <= cavX1 - 2) {
          cuts.push(makeCyl(api, 0, (cavY1 + bodyY1) / 2, 0, 1, Math.min(3.3, innerW * 0.36), bodyY1 - cavY1 + 4.0, 24));
        }
      } else {
        const notchHalf = Math.min(3.2, innerW * 0.35);
        if (0 >= bodyX0 + 2 && 0 <= bodyX1 - 2) {
          cuts.push(makeBox(api, -notchHalf, notchHalf, bodyY1 - 2.2, bodyY1 + 1.5, -halfW - 1.5, halfW + 1.5));
        }
      }
    }

    // 5. Wire / USB / JST cable exit slots
    const slotW = Math.min(spec.kind === 'engine-servo' ? 6.4 : 13.5, innerW * 0.58);
    const slotH = Math.min(spec.kind === 'engine-servo' ? 7.0 : 8.5, Math.max(4.5, layout.innerH * 0.65));
    const slotY0 = cavY0 + (spec.kind === 'chassis-electronics' ? 1.0 : 0.0);
    if (spec.wireSlot === 'rear' || spec.wireSlot === 'both') {
      cuts.push(makeBox(api, bodyX0 - 2.0, cavX0 + 1.2, slotY0, slotY0 + slotH, -slotW / 2, slotW / 2));
    }
    if (spec.wireSlot === 'front' || spec.wireSlot === 'both') {
      cuts.push(makeBox(api, cavX1 - 1.2, bodyX1 + 2.0, slotY0, slotY0 + slotH, -slotW / 2, slotW / 2));
    }

    // 6. Side ventilation louvers on chassis-electronics when tall enough
    if (spec.kind === 'chassis-electronics' && bodyY1 - 5.8 >= 5.2 && innerL >= 28) {
      const ventY0 = 5.6;
      const ventY1 = Math.min(bodyY1 - 2.8, ventY0 + 5.5);
      const span = innerL - 10;
      const count = Math.min(6, Math.max(2, Math.floor(span / 8)));
      const step = span / count;
      for (let i = 0; i < count; i++) {
        const vx = cavX0 + 5 + (i + 0.5) * step;
        cuts.push(makeBox(api, vx - 1.4, vx + 1.4, ventY0, ventY1, -halfW - 1.5, halfW + 1.5));
      }
    }

    // 7. Exact 8 mm Technic pin-hole bores (with dual collar reliefs!)
    for (const s of [-1, 1] as const) {
      const zRail = s * railHalfZ;
      for (const hx of holeXs) {
        cuts.push(makePinBore(api, hx, 0, zRail, mountAxis, LUG_T));
      }
      if (dualMount && bodyY1 >= 20) {
        for (const ux of [xFirst, xLast]) {
          cuts.push(makePinBore(api, ux, 16, zRail, 2, LUG_T));
        }
      }
    }

    const bodyUnion = api.Manifold.union(additions);
    try {
      const cutsUnion = api.Manifold.union(cuts);
      try {
        return bodyUnion.subtract(cutsUnion);
      } finally {
        cutsUnion.delete();
      }
    } finally {
      bodyUnion.delete();
    }
  } finally {
    disposeAll(additions);
    disposeAll(cuts);
  }
}

function buildServoHornManifold(api: ManifoldToplevel, spec: ParametricPodSpec): Manifold {
  const layout = computePodLayout(spec);
  const splineD = spec.splineDiameter ?? 4.8;
  const hubR = Math.max(5.6, splineD / 2 + spec.wallThickness);
  const topCenterY = layout.bodyY1 - 4.0;

  const additions: Manifold[] = [];
  const cuts: Manifold[] = [];

  try {
    // Central hub cylinder
    additions.push(makeCyl(api, 0, (layout.bodyY0 + layout.bodyY1) / 2, 0, 1, hubR, layout.outerH, 32));

    // Optional lever arms along X at upper Technic plane (y = topCenterY)
    if (layout.holeXs.length > 0) {
      const minX = Math.min(0, ...layout.holeXs);
      const maxX = Math.max(0, ...layout.holeXs);
      additions.push(makeStripLugX(api, minX, maxX, topCenterY, 0, 1));
    }

    // Upper standard Technic cruciform cross-axle bore (depth 8 mm)
    cuts.push(makeAxleBoreCross(api, 0, topCenterY, 0, 1, 8.0));

    // Lower servo spline bore (from bottom up to axle bore floor - 1.2 mm)
    const splineDepth = Math.max(3.2, layout.outerH - 8.8);
    cuts.push(makeCyl(api, 0, layout.bodyY0 + splineDepth / 2 - 0.3, 0, 1, splineD / 2 + spec.clearance, splineDepth + 0.6, 24));

    // Central M2.5 mounting screw pass-through connecting both chambers
    cuts.push(makeCyl(api, 0, (layout.bodyY0 + layout.bodyY1) / 2, 0, 1, 1.35, layout.outerH + 1.5, 18));

    // Arm pin bores
    for (const hx of layout.holeXs) {
      cuts.push(makePinBore(api, hx, topCenterY, 0, 1, LUG_T));
    }

    const bodyUnion = api.Manifold.union(additions);
    try {
      const cutsUnion = api.Manifold.union(cuts);
      try {
        return bodyUnion.subtract(cutsUnion);
      } finally {
        cutsUnion.delete();
      }
    } finally {
      bodyUnion.delete();
    }
  } finally {
    disposeAll(additions);
    disposeAll(cuts);
  }
}

export function buildParametricPodManifold(api: ManifoldToplevel, rawSpec: ParametricPodSpec, options?: PodBuildOptions): Manifold {
  const spec = normalizeParametricSpec(rawSpec);
  const solid = spec.kind === 'servo-horn'
    ? buildServoHornManifold(api, spec)
    : buildPodShellWithRails(api, spec, options);
  if (solid.status() !== 'NoError' || solid.isEmpty()) {
    solid.delete();
    throw Error('参数化舱体实体生成失败，请检查尺寸参数');
  }
  return solid;
}

export function manifoldToThreeGroup(solid: Manifold, color: string): THREE.Group {
  const mesh = solid.getMesh();
  const { vertProperties, triVerts, numProp } = mesh;
  const triCount = triVerts.length;
  const positions = new Float32Array(triCount * 3);
  for (let i = 0; i < triCount; i++) {
    const idx = triVerts[i] * numProp;
    positions[i * 3] = vertProperties[idx];
    positions[i * 3 + 1] = vertProperties[idx + 1];
    positions[i * 3 + 2] = vertProperties[idx + 2];
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(color || '#373e47'),
    roughness: 0.44,
    metalness: 0.08,
  });
  const threeMesh = new THREE.Mesh(geometry, material);
  threeMesh.castShadow = true;
  threeMesh.receiveShadow = true;
  const group = new THREE.Group();
  group.add(threeMesh);
  return group;
}

export async function buildParametricPodGroup(rawSpec: ParametricPodSpec, color: string, externalApi?: ManifoldToplevel, options?: PodBuildOptions): Promise<THREE.Group> {
  const api = externalApi ?? await (await import('./manifold-loader')).getManifoldApi();
  const solid = buildParametricPodManifold(api, rawSpec, options);
  try {
    return manifoldToThreeGroup(solid, color);
  } finally {
    solid.delete();
  }
}
