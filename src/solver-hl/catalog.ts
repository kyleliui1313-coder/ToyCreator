/**
 * Verified ToyCreator LDraw Part Primitive Catalog for the Universal HL Solver.
 *
 * Every entry maps 1-to-1 to a real shipped LDraw part in `public/ldraw-vehicles/`
 * and `src/ldraw-vehicle-ports.json`, carrying exact local-origin transforms,
 * 2x2x2 sub-voxel occupancy masks (for true slope/curve/inverted-slope fidelity),
 * stud/tube clutch footprints, and surface normal metadata.
 */

import {
  assemblyConnectivity,
  compatible,
  createDocument,
  portWorld,
  type AssemblyDocument,
  type Mate,
  type PartInstance,
  type Vec3,
} from '../assembly';
import {portsForPart, type ConnectionPort} from '../connection-catalog';

export const STUD_MM = 8.0;
export const PLATE_MM = 3.2;

export type PartKind = 'brick' | 'plate' | 'tile' | 'slope' | 'curved_slope' | 'inv_slope';

export type CatalogPartDef = {
  /** Real ToyCreator / LDraw part ID (exists in catalog.json & ldraw-vehicle-ports.json). */
  partId: string;
  name: string;
  kind: PartKind;
  /** Canonical grid extents in (studs_x, plates_y, studs_z) at rotation [0, 0, 0]. */
  sx: number;
  sy: number;
  sz: number;
  /** 'top' => local y=0 is at (gy+sy)*3.2; 'bottom' => local y=0 is at gy*3.2. */
  yOrigin: 'top' | 'bottom';
  /** Local-frame offset (mm) from grid footprint center to part local origin (X, Z). */
  originOffsetXZ: [number, number];
  /** Distinct 90-deg Y-rotations to consider. */
  rotations: readonly (0 | 90 | 180 | 270)[];
  /**
   * Canonical cells occupied on the coarse (sx, sy, sz) grid as flat booleans [dx, dy, dz].
   * For standard bricks/plates/tiles/slopes all cells are true; for stepped curved slopes
   * (11477/15068) the raised underside cell is false so it naturally straddles a 1-plate step.
   */
  cellMask: Uint8Array;
  /** High-resolution 2x2x2 sub-voxel occupancy [2*sx * 2*sy * 2*sz] for true slope/curve IoU. */
  subOcc: Uint8Array;
  /** Local (dx, dz) cells exposing top studs at y = gy + sy. */
  topStudCells: readonly [number, number][];
  /** Local (dx, dz, dyBottom) cells exposing bottom stud-holes at y = gy + dyBottom. */
  bottomHoleCells: readonly [number, number, number][];
  /** Dominant sloped/exterior face outward unit normal in canonical orientation (rot=0). */
  faceNormalLocal: Vec3;
};

export type RotatedVariant = {
  def: CatalogPartDef;
  rotDeg: 0 | 90 | 180 | 270;
  /** Grid extents after Y-rotation: (rx, ry, rz). */
  rx: number;
  ry: number;
  rz: number;
  /** World-frame offset (mm) from footprint center to instance.position (X, Z). */
  worldOriginOffsetXZ: [number, number];
  /** Occupied coarse cells as [dx, dy, dz] tuples within [0..rx-1, 0..ry-1, 0..rz-1]. */
  cells: readonly [number, number, number][];
  /** High-res 2x2x2 sub-voxel occupancy [2*rx, 2*ry, 2*rz] flattened in (x, y, z) order. */
  subOcc: Uint8Array;
  /** Count of true sub-voxels inside subOcc. */
  subVolume: number;
  /** Exposed top stud offsets [dx, dz] at layer gy + ry. */
  topStuds: readonly [number, number][];
  /** Exposed bottom hole offsets [dx, dz, dyBottom] at layer gy + dyBottom. */
  bottomHoles: readonly [number, number, number][];
  /** Rotated outward face normal. */
  faceNormal: Vec3;
};

export function rotateXZ(x: number, z: number, rotDeg: 0 | 90 | 180 | 270): [number, number] {
  if (rotDeg === 0) return [x, z];
  if (rotDeg === 90) return [z, -x];
  if (rotDeg === 180) return [-x, -z];
  return [-z, x];
}

function makeFullSubOcc(sx: number, sy: number, sz: number): Uint8Array {
  const arr = new Uint8Array(sx * 2 * sy * 2 * sz * 2);
  arr.fill(1);
  return arr;
}

function makeFullCellMask(sx: number, sy: number, sz: number): Uint8Array {
  const arr = new Uint8Array(sx * sy * sz);
  arr.fill(1);
  return arr;
}

function allGridXZ(sx: number, sz: number): [number, number][] {
  const out: [number, number][] = [];
  for (let x = 0; x < sx; x++) {
    for (let z = 0; z < sz; z++) out.push([x, z]);
  }
  return out;
}

function allBottomHoles(sx: number, sz: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let x = 0; x < sx; x++) {
    for (let z = 0; z < sz; z++) out.push([x, z, 0]);
  }
  return out;
}

function buildSlopeSubOcc(
  sx: number,
  sy: number,
  sz: number,
  heightFn: (uZ: number) => [number, number],
): Uint8Array {
  // uZ in [0, 1] along canonical +Z (0 = -Z back/high end, 1 = +Z front/low end)
  const nx = sx * 2, ny = sy * 2, nz = sz * 2;
  const arr = new Uint8Array(nx * ny * nz);
  for (let ix = 0; ix < nx; ix++) {
    for (let iz = 0; iz < nz; iz++) {
      const uZ = (iz + 0.5) / nz;
      const [yLo, yHi] = heightFn(uZ);
      for (let iy = 0; iy < ny; iy++) {
        const uY = (iy + 0.5) / ny;
        if (uY >= yLo && uY <= yHi) {
          arr[(ix * ny + iy) * nz + iz] = 1;
        }
      }
    }
  }
  return arr;
}

function makeRectPart(
  partId: string,
  name: string,
  kind: 'brick' | 'plate' | 'tile',
  sx: number,
  sz: number,
): CatalogPartDef {
  const sy = kind === 'brick' ? 3 : 1;
  return {
    partId,
    name,
    kind,
    sx,
    sy,
    sz,
    yOrigin: 'top',
    originOffsetXZ: [0, 0],
    rotations: sx === sz ? [0] : [0, 90],
    cellMask: makeFullCellMask(sx, sy, sz),
    subOcc: makeFullSubOcc(sx, sy, sz),
    topStudCells: kind === 'tile' ? [] : allGridXZ(sx, sz),
    bottomHoleCells: allBottomHoles(sx, sz),
    faceNormalLocal: [0, 1, 0],
  };
}

/** Complete verified ToyCreator part catalog for general 3D assembly solving. */
export const HL_CATALOG_DEFS: readonly CatalogPartDef[] = [
  // --- Standard Bricks (h = 3 plates = 9.6 mm) ---
  makeRectPart('3005', '砖 1x1', 'brick', 1, 1),
  makeRectPart('3004', '砖 1x2', 'brick', 2, 1),
  makeRectPart('3622', '砖 1x3', 'brick', 3, 1),
  makeRectPart('3010', '砖 1x4', 'brick', 4, 1),
  makeRectPart('3009', '砖 1x6', 'brick', 6, 1),
  makeRectPart('3003', '砖 2x2', 'brick', 2, 2),
  makeRectPart('3002', '砖 2x3', 'brick', 3, 2),
  makeRectPart('3001', '砖 2x4', 'brick', 4, 2),
  makeRectPart('2456', '砖 2x6', 'brick', 6, 2),

  // --- Standard Plates (h = 1 plate = 3.2 mm) ---
  makeRectPart('3024', '板 1x1', 'plate', 1, 1),
  makeRectPart('3023b', '板 1x2', 'plate', 2, 1),
  makeRectPart('3623', '板 1x3', 'plate', 3, 1),
  makeRectPart('3710', '板 1x4', 'plate', 4, 1),
  makeRectPart('3666', '板 1x6', 'plate', 6, 1),
  makeRectPart('3022', '板 2x2', 'plate', 2, 2),
  makeRectPart('3021', '板 2x3', 'plate', 3, 2),
  makeRectPart('3020', '板 2x4', 'plate', 4, 2),
  makeRectPart('3795', '板 2x6', 'plate', 6, 2),
  makeRectPart('3031', '板 4x4', 'plate', 4, 4),
  makeRectPart('3032', '板 4x6', 'plate', 6, 4),

  // --- Smooth Tiles (h = 1 plate, studless top finish) ---
  makeRectPart('3070b', '光面板 1x1', 'tile', 1, 1),
  makeRectPart('3069b', '光面板 1x2', 'tile', 2, 1),
  makeRectPart('63864', '光面板 1x3', 'tile', 3, 1),
  makeRectPart('2431', '光面板 1x4', 'tile', 4, 1),
  makeRectPart('6636', '光面板 1x6', 'tile', 6, 1),
  makeRectPart('3068b', '光面板 2x2', 'tile', 2, 2),
  makeRectPart('87079', '光面板 2x4', 'tile', 4, 2),

  // --- Cheese Slopes (31 deg, h = 2 plates, bottom origin at y=0, high -Z -> low +Z) ---
  {
    partId: '54200',
    name: '斜坡砖 31° 1x1x2/3',
    kind: 'slope',
    sx: 1,
    sy: 2,
    sz: 1,
    yOrigin: 'bottom',
    originOffsetXZ: [0, 0],
    rotations: [0, 90, 180, 270],
    cellMask: makeFullCellMask(1, 2, 1),
    subOcc: buildSlopeSubOcc(1, 2, 1, uZ => [0.0, 1.0 - 0.72 * uZ]),
    topStudCells: [],
    bottomHoleCells: [[0, 0, 0]],
    faceNormalLocal: [0, 0.857, 0.515],
  },
  {
    partId: '85984',
    name: '斜坡砖 31° 1x2x2/3',
    kind: 'slope',
    sx: 2,
    sy: 2,
    sz: 1,
    yOrigin: 'bottom',
    originOffsetXZ: [0, 0],
    rotations: [0, 90, 180, 270],
    cellMask: makeFullCellMask(2, 2, 1),
    subOcc: buildSlopeSubOcc(2, 2, 1, uZ => [0.0, 1.0 - 0.72 * uZ]),
    topStudCells: [],
    bottomHoleCells: [[0, 0, 0], [1, 0, 0]],
    faceNormalLocal: [0, 0.857, 0.515],
  },

  // --- 45° Standard Slopes (h = 3 plates, top origin at y=0, high stud at dz=0 -> slopes down to dz=1) ---
  {
    partId: '3040b',
    name: '斜面砖 45° 1x2',
    kind: 'slope',
    sx: 1,
    sy: 3,
    sz: 2,
    yOrigin: 'top',
    originOffsetXZ: [0, -4.0],
    rotations: [0, 90, 180, 270],
    cellMask: makeFullCellMask(1, 3, 2),
    subOcc: buildSlopeSubOcc(1, 3, 2, uZ => [0.0, uZ <= 0.5 ? 1.0 : Math.max(0.22, 1.0 - (uZ - 0.5) * 1.56)]),
    topStudCells: [[0, 0]],
    bottomHoleCells: [[0, 1, 0]],
    faceNormalLocal: [0, 0.707, 0.707],
  },
  {
    partId: '3039',
    name: '斜面砖 45° 2x2',
    kind: 'slope',
    sx: 2,
    sy: 3,
    sz: 2,
    yOrigin: 'top',
    originOffsetXZ: [0, -4.0],
    rotations: [0, 90, 180, 270],
    cellMask: makeFullCellMask(2, 3, 2),
    subOcc: buildSlopeSubOcc(2, 3, 2, uZ => [0.0, uZ <= 0.5 ? 1.0 : Math.max(0.22, 1.0 - (uZ - 0.5) * 1.56)]),
    topStudCells: [[0, 0], [1, 0]],
    bottomHoleCells: [[0, 1, 0], [1, 1, 0]],
    faceNormalLocal: [0, 0.707, 0.707],
  },

  // --- Curved Slopes (h = 2 plates, bottom origin at y=0; dz=0 has 1-plate cutout underside, dz=1 sits at gy) ---
  {
    partId: '11477',
    name: '弧面斜砖 1x2x2/3',
    kind: 'curved_slope',
    sx: 1,
    sy: 2,
    sz: 2,
    yOrigin: 'bottom',
    originOffsetXZ: [0, 0],
    rotations: [0, 90, 180, 270],
    cellMask: new Uint8Array([
      // dx=0, dy=0: dz=0 cutout (0), dz=1 solid (1); dy=1: dz=0 solid (1), dz=1 solid (1)
      0, 1, 1, 1,
    ]),
    subOcc: buildSlopeSubOcc(1, 2, 2, uZ => [
      uZ < 0.5 ? 0.5 : 0.0,
      Math.max(0.30, Math.sqrt(Math.max(0.0, 1.0 - uZ * uZ * 0.86))),
    ]),
    topStudCells: [],
    bottomHoleCells: [[0, 1, 0], [0, 0, 1]],
    faceNormalLocal: [0, 0.78, 0.625],
  },
  {
    partId: '15068',
    name: '弧面斜砖 2x2x2/3',
    kind: 'curved_slope',
    sx: 2,
    sy: 2,
    sz: 2,
    yOrigin: 'bottom',
    originOffsetXZ: [0, 0],
    rotations: [0, 90, 180, 270],
    cellMask: new Uint8Array([
      // dx=0: (dy=0,dz=0)=0, (dy=0,dz=1)=1, (dy=1,dz=0)=1, (dy=1,dz=1)=1
      // dx=1: same
      0, 1, 1, 1,
      0, 1, 1, 1,
    ]),
    subOcc: buildSlopeSubOcc(2, 2, 2, uZ => [
      uZ < 0.5 ? 0.5 : 0.0,
      Math.max(0.30, Math.sqrt(Math.max(0.0, 1.0 - uZ * uZ * 0.86))),
    ]),
    topStudCells: [],
    bottomHoleCells: [[0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1]],
    faceNormalLocal: [0, 0.78, 0.625],
  },

  // --- Inverted 45° Slopes (h = 3 plates, top origin at y=0, mates upward via top studs at dz=0,1) ---
  {
    partId: '3665a',
    name: '倒置斜面砖 45° 1x2',
    kind: 'inv_slope',
    sx: 1,
    sy: 3,
    sz: 2,
    yOrigin: 'top',
    originOffsetXZ: [0, -4.0],
    rotations: [0, 90, 180, 270],
    cellMask: makeFullCellMask(1, 3, 2),
    subOcc: buildSlopeSubOcc(1, 3, 2, uZ => [uZ <= 0.5 ? 0.0 : Math.min(0.75, (uZ - 0.5) * 1.5), 1.0]),
    topStudCells: [[0, 0], [0, 1]],
    bottomHoleCells: [],
    faceNormalLocal: [0, -0.707, 0.707],
  },
  {
    partId: '3660a',
    name: '倒置斜面砖 45° 2x2',
    kind: 'inv_slope',
    sx: 2,
    sy: 3,
    sz: 2,
    yOrigin: 'top',
    originOffsetXZ: [0, -4.0],
    rotations: [0, 90, 180, 270],
    cellMask: makeFullCellMask(2, 3, 2),
    subOcc: buildSlopeSubOcc(2, 3, 2, uZ => [uZ <= 0.5 ? 0.0 : Math.min(0.75, (uZ - 0.5) * 1.5), 1.0]),
    topStudCells: [[0, 0], [1, 0], [0, 1], [1, 1]],
    bottomHoleCells: [],
    faceNormalLocal: [0, -0.707, 0.707],
  },
];

function buildRotatedVariant(def: CatalogPartDef, rotDeg: 0 | 90 | 180 | 270): RotatedVariant {
  const swap = rotDeg === 90 || rotDeg === 270;
  const rx = swap ? def.sz : def.sx;
  const ry = def.sy;
  const rz = swap ? def.sx : def.sz;

  const mapCellXZ = (dx: number, dz: number): [number, number] => {
    const cx = dx - (def.sx - 1) * 0.5;
    const cz = dz - (def.sz - 1) * 0.5;
    const [nx, nz] = rotateXZ(cx, cz, rotDeg);
    return [Math.round(nx + (rx - 1) * 0.5), Math.round(nz + (rz - 1) * 0.5)];
  };

  const cells: [number, number, number][] = [];
  for (let dx = 0; dx < def.sx; dx++) {
    for (let dy = 0; dy < def.sy; dy++) {
      for (let dz = 0; dz < def.sz; dz++) {
        if (def.cellMask[(dx * def.sy + dy) * def.sz + dz]) {
          const [mx, mz] = mapCellXZ(dx, dz);
          cells.push([mx, dy, mz]);
        }
      }
    }
  }

  const rnx = rx * 2, rny = ry * 2, rnz = rz * 2;
  const snx = def.sx * 2, sny = def.sy * 2, snz = def.sz * 2;
  const subOcc = new Uint8Array(rnx * rny * rnz);
  let subVolume = 0;
  for (let ix = 0; ix < snx; ix++) {
    for (let iy = 0; iy < sny; iy++) {
      for (let iz = 0; iz < snz; iz++) {
        if (!def.subOcc[(ix * sny + iy) * snz + iz]) continue;
        const cx = ix - (snx - 1) * 0.5;
        const cz = iz - (snz - 1) * 0.5;
        const [nx, nz] = rotateXZ(cx, cz, rotDeg);
        const rix = Math.round(nx + (rnx - 1) * 0.5);
        const riz = Math.round(nz + (rnz - 1) * 0.5);
        if (rix >= 0 && rix < rnx && riz >= 0 && riz < rnz) {
          subOcc[(rix * rny + iy) * rnz + riz] = 1;
          subVolume++;
        }
      }
    }
  }

  const topStuds = def.topStudCells.map(([dx, dz]) => mapCellXZ(dx, dz));
  const bottomHoles: [number, number, number][] = def.bottomHoleCells.map(([dx, dz, dy]) => {
    const [mx, mz] = mapCellXZ(dx, dz);
    return [mx, mz, dy];
  });

  const worldOriginOffsetXZ = rotateXZ(def.originOffsetXZ[0], def.originOffsetXZ[1], rotDeg);
  const [fnx, fnz] = rotateXZ(def.faceNormalLocal[0], def.faceNormalLocal[2], rotDeg);
  const faceNormal: Vec3 = [fnx, def.faceNormalLocal[1], fnz];

  return {
    def,
    rotDeg,
    rx,
    ry,
    rz,
    worldOriginOffsetXZ,
    cells,
    subOcc,
    subVolume,
    topStuds,
    bottomHoles,
    faceNormal,
  };
}

export const HL_VARIANTS: readonly RotatedVariant[] = HL_CATALOG_DEFS.flatMap(def =>
  def.rotations.map(rotDeg => buildRotatedVariant(def, rotDeg)),
);

export const HL_CORE_VARIANTS: readonly RotatedVariant[] = HL_VARIANTS.filter(
  v => v.def.kind === 'brick' || v.def.kind === 'plate',
);

export const HL_SURFACE_VARIANTS: readonly RotatedVariant[] = HL_VARIANTS.filter(
  v => v.def.kind === 'tile' || v.def.kind === 'slope' || v.def.kind === 'curved_slope' || v.def.kind === 'inv_slope',
);

export const HL_DEF_BY_ID: ReadonlyMap<string, CatalogPartDef> = new Map(
  HL_CATALOG_DEFS.map(d => [d.partId, d]),
);

/** Compute exact ToyCreator world-frame PartInstance from a grid placement. */
export function placementToPartInstance(
  id: string,
  variant: RotatedVariant,
  gx: number,
  gy: number,
  gz: number,
  gridNx: number,
  gridNz: number,
  color: string,
): PartInstance {
  const centerX = (gx + variant.rx * 0.5 - gridNx * 0.5) * STUD_MM;
  const centerZ = (gz + variant.rz * 0.5 - gridNz * 0.5) * STUD_MM;
  const posX = Math.round((centerX + variant.worldOriginOffsetXZ[0]) * 1000) / 1000;
  const posZ = Math.round((centerZ + variant.worldOriginOffsetXZ[1]) * 1000) / 1000;
  const posY = Math.round(
    (variant.def.yOrigin === 'top' ? (gy + variant.ry) * PLATE_MM : gy * PLATE_MM) * 1000,
  ) / 1000;
  return {
    id,
    partId: variant.def.partId,
    position: [posX, posY, posZ],
    rotation: [0, variant.rotDeg, 0],
    color,
    visible: true,
  };
}

/**
 * Connect all coincident vertical stud <-> stud-hole ports across instances into exact
 * ToyCreator `Mate[]` records (spatial-hashed O(P) instead of O(P^2)).
 */
export function buildDocumentWithMates(name: string, instances: PartInstance[]): AssemblyDocument {
  const doc = createDocument(name);
  doc.instances = instances;
  type PortEntry = {inst: PartInstance; port: ConnectionPort; x: number; y: number; z: number; nx: number; ny: number; nz: number};
  const studBuckets = new Map<string, PortEntry[]>();
  const holes: PortEntry[] = [];

  const keyOf = (x: number, y: number, z: number) =>
    `${Math.round(x / 4.0)},${Math.round(y / 1.6)},${Math.round(z / 4.0)}`;

  for (const inst of instances) {
    const ports = portsForPart(inst.partId);
    for (const port of ports) {
      if (port.kind !== 'stud' && port.kind !== 'stud-hole') continue;
      const w = portWorld(port, inst);
      const entry: PortEntry = {
        inst,
        port,
        x: w.position.x,
        y: w.position.y,
        z: w.position.z,
        nx: w.normal.x,
        ny: w.normal.y,
        nz: w.normal.z,
      };
      if (port.kind === 'stud') {
        const k = keyOf(entry.x, entry.y, entry.z);
        let arr = studBuckets.get(k);
        if (!arr) { arr = []; studBuckets.set(k, arr); }
        arr.push(entry);
      } else {
        holes.push(entry);
      }
    }
  }

  const usedGroups = new Set<string>();
  const rawPairs: {aInst: string; aPort: string; bInst: string; bPort: string; pairKey: string}[] = [];

  for (const h of holes) {
    const hKey = `${h.inst.id}|${h.port.group}`;
    if (usedGroups.has(hKey)) continue;
    const bx = Math.round(h.x / 4.0);
    const by = Math.round(h.y / 1.6);
    const bz = Math.round(h.z / 4.0);
    let best: PortEntry | null = null;
    let bestDist = 0.6;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const arr = studBuckets.get(`${bx + dx},${by + dy},${bz + dz}`);
          if (!arr) continue;
          for (const s of arr) {
            if (s.inst.id === h.inst.id) continue;
            if (!compatible(h.port, s.port)) continue;
            const sKey = `${s.inst.id}|${s.port.group}`;
            if (usedGroups.has(sKey)) continue;
            const dist = Math.hypot(h.x - s.x, h.y - s.y, h.z - s.z);
            if (dist >= bestDist) continue;
            const dot = h.nx * s.nx + h.ny * s.ny + h.nz * s.nz;
            if (dot > -0.9) continue;
            bestDist = dist;
            best = s;
          }
        }
      }
    }
    if (best) {
      usedGroups.add(hKey);
      usedGroups.add(`${best.inst.id}|${best.port.group}`);
      const pairKey = h.inst.id < best.inst.id ? `${h.inst.id}|${best.inst.id}` : `${best.inst.id}|${h.inst.id}`;
      rawPairs.push({
        aInst: h.inst.id,
        aPort: h.port.id,
        bInst: best.inst.id,
        bPort: best.port.id,
        pairKey,
      });
    }
  }

  // Emit every coincident vertical stud <-> stud-hole mate (required by ToyCreator's inspectInterfaces).
  const mates: Mate[] = rawPairs.map((r, mateSeq) => ({
    id: `hl-m-${mateSeq}`,
    a: {instanceId: r.aInst, portId: r.aPort},
    b: {instanceId: r.bInst, portId: r.bPort},
  }));

  doc.connections = mates;
  return doc;
}

export function countDocumentComponents(doc: AssemblyDocument): number {
  return assemblyConnectivity(doc.instances, doc.connections).groups.length;
}
