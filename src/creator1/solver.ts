/**
 * Offline MODEL-Creator-1 (9.23M V3) Discrete CAD Vehicle Solver in pure TypeScript.
 *
 * Runs 100% locally inside ToyCreator (zero Python, zero network):
 *   1. Level-1 `planner.onnx` predicts 3.2 mm Top Heightmap H(x,z) & Side Profile W(x,y)
 *   2. 5-Phase structural-to-skinning CAD search with exact Z-mirror symmetry & 6-dir SNOT
 *   3. Level-2 `ranker.onnx` scores all legal candidates in one batch
 *   4. Live `0.05 mm` mesh + interface check via TC's native `validation-core.ts`
 *   5. Post-assembly redundancy pruning + guaranteed zero-issue final document
 */

import {Matrix4,Vector3} from 'three';
import {
  assemblyConnectivity,
  compatible,
  createDocument,
  portWorld,
  quaternion,
  solveMate,
  type AssemblyDocument,
  type Mate,
  type PartInstance,
  type Vec3,
} from '../assembly';
import {portsForPart,type ConnectionPort} from '../connection-catalog';
import {inspectInterfaces} from '../validation-core';

// Multi-View 3.2 mm Surface Grid Constants (exact match to src/v3/dataset.py)
const MV_NX = 48;
const MV_NY = 24;
const MV_NZ = 24;
const MV_X_MIN = -96.0;
const MV_Y_MIN = 0.0;
const MV_Z_MIN = -48.0;
const MV_DX = 4.0;
const MV_DY = 3.2;
const MV_DZ = 4.0;

// Discrete 3D LEGO Grid Constants (exact match to src/brickgpt/grid_dataset.py)
const STEP_X_MM = 4.0;
const STEP_Y_MM = 3.2;
const STEP_Z_MM = 4.0;
const GRID_X_SIZE = 80;
const GRID_Y_SIZE = 32;
const GRID_Z_SIZE = 56;
const CENTER_IX = 40;
const CENTER_IZ = 28;

const WHEEL_CHASSIS_PARTS = new Set([
  '18976','18977','55982','58090','3706','3707','3705','3701',
  '18974','62361','3788','44674','55981','30648','50951','51719',
]);
const CANOPY_PARTS = new Set(['4176','41751','62360','3823','92583','65633','2437']);
const SNOT_HOST_PARTS = new Set(['44728','99207','99780','99781','99206','2436a','36840','4070','87087','30414']);
const SMOOTH_SKIN_PARTS = new Set([
  '3069b','3068b','3070b','2431','6636','63864','4162','2412b','98138',
  '11477','15068','93606','50950','93273','85984','54200','3040b','3039',
  '3068bp81','3068bp87',
]);
const SEAT_PARTS = new Set(['4079']);
const LONGITUDINAL_CURVED = new Set(['11477','15068','93606','50950','93273','54200','85984','3040b','3039']);

const COLOR_WORDS: readonly [string,string][] = [
  ['珊瑚','#e87a5a'],['coral','#e87a5a'],
  ['橙','#e85d19'],['橘','#e85d19'],['orange','#e85d19'],
  ['红','#c82428'],['red','#c82428'],
  ['黄','#e8a317'],['金','#d4a017'],['yellow','#e8a317'],
  ['蓝','#2563a8'],['blue','#2563a8'],
  ['白','#f2f4f7'],['white','#f2f4f7'],
  ['黑','#22262e'],['black','#22262e'],
  ['绿','#2d8a5b'],['green','#2d8a5b'],
  ['紫','#7a49a5'],['purple','#7a49a5'],
  ['粉','#e66ca0'],['pink','#e66ca0'],
  ['银','#9ba3ae'],['灰','#707885'],['silver','#9ba3ae'],
];

export type Creator1Preset = 'gt' | 'rally' | 'spyder' | 'coupe6';

export type Creator1Request = {
  prompt: string;
  preset?: Creator1Preset;
  width?: 6 | 8;
  seed?: number;
  imageColor?: string;
};

export type LocalBoxDef = [Vec3, Vec3]; // [center, halfExtents]
export type PartBoxEntry = {
  cat: string;
  outer: LocalBoxDef;
  subs: LocalBoxDef[];
};

export type SeedTemplate = {
  instances: PartInstance[];
  connections: Mate[];
};

export type Creator1Meta = {
  version: string;
  params: string;
  vocab: string[];
  maxHistLen: number;
  geomTableShape: [number, number, number];
  geomTableF32B64: string;
  cubeRots: number[][]; // 24 x 9 row-major
  partBoxes: Record<string, PartBoxEntry>;
  seeds: {
    low8_sc: SeedTemplate;
    low6_sc: SeedTemplate;
  };
};

export type Creator1Backend = {
  runPlanner: (specVec: Float32Array) => Promise<{topH: Float32Array; sideW: Float32Array}>;
  runRanker: (inputs: {
    specVec: Float32Array;
    curPhase: number;
    mvCtx: Float32Array;
    histToks: BigInt64Array;
    histPadF: Float32Array;
    candToks: BigInt64Array;
    candGeom: Float32Array;
    numCands: number;
  }) => Promise<Float32Array>;
  checkIncremental?: (doc: AssemblyDocument, changedIds: string[]) => Promise<boolean>;
  checkFull?: (doc: AssemblyDocument) => Promise<boolean>;
  onProgress?: (stage: string, pct: number, partCount: number) => void;
  isAborted?: () => boolean;
};

export type Creator1Output = {
  doc: AssemblyDocument;
  primaryColor: string;
  accentColor: string;
  stats: {
    partCount: number;
    uniqueParts: number;
    mateCount: number;
    snotCladded: number;
    prunedRedundant: number;
    topMaeMm: number;
    sideMaeMm: number;
    seconds: number;
  };
};

type WorldOBB = {
  cx: number; cy: number; cz: number;
  // Columns are local X, Y, Z axes in world space (row-major 3x3: ax00..ax22 where col j is (ax[0,j],ax[1,j],ax[2,j]))
  r00: number; r01: number; r02: number;
  r10: number; r11: number; r12: number;
  r20: number; r21: number; r22: number;
  hx: number; hy: number; hz: number;
  minX: number; minY: number; minZ: number;
  maxX: number; maxY: number; maxZ: number;
};

type LegalMove = {
  partIdx: number;
  rotIdx: number;
  iy: number;
  ix: number;
  iz: number;
  phaseId: number;
  isMir: number;
  inst: PartInstance;
  mates: Mate[];
  mirrorInst: PartInstance | null;
  mirrorMates: Mate[] | null;
  nSupport: number;
  geomFeat: Float32Array;
  seamStep: number;
  boxes: [Vec3, Vec3][];
};

function decodeBase64F32(b64: string): Float32Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rotMat3(rotDeg: Vec3): [number,number,number,number,number,number,number,number,number] {
  const m = new Matrix4().makeRotationFromQuaternion(quaternion(rotDeg)).elements;
  // Three.js Matrix4.elements is column-major: col0=(m[0],m[1],m[2]), col1=(m[4],m[5],m[6]), col2=(m[8],m[9],m[10])
  return [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
}

function makeWorldOBB(pos: Vec3, r: readonly number[], box: LocalBoxDef): WorldOBB {
  const [lc, lh] = box;
  const cx = pos[0] + r[0] * lc[0] + r[1] * lc[1] + r[2] * lc[2];
  const cy = pos[1] + r[3] * lc[0] + r[4] * lc[1] + r[5] * lc[2];
  const cz = pos[2] + r[6] * lc[0] + r[7] * lc[1] + r[8] * lc[2];
  const ex = Math.abs(r[0]) * lh[0] + Math.abs(r[1]) * lh[1] + Math.abs(r[2]) * lh[2];
  const ey = Math.abs(r[3]) * lh[0] + Math.abs(r[4]) * lh[1] + Math.abs(r[5]) * lh[2];
  const ez = Math.abs(r[6]) * lh[0] + Math.abs(r[7]) * lh[1] + Math.abs(r[8]) * lh[2];
  return {
    cx, cy, cz,
    r00: r[0], r01: r[1], r02: r[2],
    r10: r[3], r11: r[4], r12: r[5],
    r20: r[6], r21: r[7], r22: r[8],
    hx: lh[0], hy: lh[1], hz: lh[2],
    minX: cx - ex, minY: cy - ey, minZ: cz - ez,
    maxX: cx + ex, maxY: cy + ey, maxZ: cz + ez,
  };
}

function obbOverlap(a: WorldOBB, b: WorldOBB, shrink: number): boolean {
  if (
    a.maxX - shrink <= b.minX || b.maxX - shrink <= a.minX ||
    a.maxY - shrink <= b.minY || b.maxY - shrink <= a.minY ||
    a.maxZ - shrink <= b.minZ || b.maxZ - shrink <= a.minZ
  ) return false;

  const ahx = Math.max(0.05, a.hx - shrink);
  const ahy = Math.max(0.05, a.hy - shrink);
  const ahz = Math.max(0.05, a.hz - shrink);
  const bhx = Math.max(0.05, b.hx - shrink);
  const bhy = Math.max(0.05, b.hy - shrink);
  const bhz = Math.max(0.05, b.hz - shrink);

  const tx = b.cx - a.cx, ty = b.cy - a.cy, tz = b.cz - a.cz;
  // Express t in A's local frame
  const t0 = tx * a.r00 + ty * a.r10 + tz * a.r20;
  const t1 = tx * a.r01 + ty * a.r11 + tz * a.r21;
  const t2 = tx * a.r02 + ty * a.r12 + tz * a.r22;

  // R = A^T * B
  const R00 = a.r00*b.r00 + a.r10*b.r10 + a.r20*b.r20;
  const R01 = a.r00*b.r01 + a.r10*b.r11 + a.r20*b.r21;
  const R02 = a.r00*b.r02 + a.r10*b.r12 + a.r20*b.r22;
  const R10 = a.r01*b.r00 + a.r11*b.r10 + a.r21*b.r20;
  const R11 = a.r01*b.r01 + a.r11*b.r11 + a.r21*b.r21;
  const R12 = a.r01*b.r02 + a.r11*b.r12 + a.r21*b.r22;
  const R20 = a.r02*b.r00 + a.r12*b.r10 + a.r22*b.r20;
  const R21 = a.r02*b.r01 + a.r12*b.r11 + a.r22*b.r21;
  const R22 = a.r02*b.r02 + a.r12*b.r12 + a.r22*b.r22;

  const eps = 1e-6;
  const A00 = Math.abs(R00) + eps, A01 = Math.abs(R01) + eps, A02 = Math.abs(R02) + eps;
  const A10 = Math.abs(R10) + eps, A11 = Math.abs(R11) + eps, A12 = Math.abs(R12) + eps;
  const A20 = Math.abs(R20) + eps, A21 = Math.abs(R21) + eps, A22 = Math.abs(R22) + eps;

  // 3 axes of A
  if (Math.abs(t0) > ahx + bhx*A00 + bhy*A01 + bhz*A02) return false;
  if (Math.abs(t1) > ahy + bhx*A10 + bhy*A11 + bhz*A12) return false;
  if (Math.abs(t2) > ahz + bhx*A20 + bhy*A21 + bhz*A22) return false;

  // 3 axes of B
  if (Math.abs(t0*R00 + t1*R10 + t2*R20) > ahx*A00 + ahy*A10 + ahz*A20 + bhx) return false;
  if (Math.abs(t0*R01 + t1*R11 + t2*R21) > ahx*A01 + ahy*A11 + ahz*A21 + bhy) return false;
  if (Math.abs(t0*R02 + t1*R12 + t2*R22) > ahx*A02 + ahy*A12 + ahz*A22 + bhz) return false;

  // 9 cross products A_i x B_j
  if (Math.abs(t2*R10 - t1*R20) > ahy*A20 + ahz*A10 + bhy*A02 + bhz*A01) return false;
  if (Math.abs(t2*R11 - t1*R21) > ahy*A21 + ahz*A11 + bhx*A02 + bhz*A00) return false;
  if (Math.abs(t2*R12 - t1*R22) > ahy*A22 + ahz*A12 + bhx*A01 + bhy*A00) return false;

  if (Math.abs(t0*R20 - t2*R00) > ahx*A20 + ahz*A00 + bhy*A12 + bhz*A11) return false;
  if (Math.abs(t0*R21 - t2*R01) > ahx*A21 + ahz*A01 + bhx*A12 + bhz*A10) return false;
  if (Math.abs(t0*R22 - t2*R02) > ahx*A22 + ahz*A02 + bhx*A11 + bhy*A10) return false;

  if (Math.abs(t1*R00 - t0*R10) > ahx*A10 + ahy*A00 + bhy*A22 + bhz*A21) return false;
  if (Math.abs(t1*R01 - t0*R11) > ahx*A11 + ahy*A01 + bhx*A22 + bhz*A20) return false;
  if (Math.abs(t1*R02 - t0*R12) > ahx*A12 + ahy*A02 + bhx*A21 + bhy*A20) return false;

  return true;
}

class FastCollisionSnapshot {
  private insts: PartInstance[];
  private outers: WorldOBB[];
  private subCache = new Map<number, WorldOBB[]>();
  private idToIdx = new Map<string, number>();
  private neighbors = new Map<string, Set<string>>();
  private boxes: Record<string, PartBoxEntry>;

  constructor(insts: PartInstance[], conns: Mate[], boxes: Record<string, PartBoxEntry>) {
    this.insts = insts;
    this.boxes = boxes;
    this.outers = insts.map((inst, idx) => {
      this.idToIdx.set(inst.id, idx);
      this.neighbors.set(inst.id, new Set());
      return this.worldOuter(inst);
    });
    for (const m of conns) {
      this.neighbors.get(m.a.instanceId)?.add(m.b.instanceId);
      this.neighbors.get(m.b.instanceId)?.add(m.a.instanceId);
    }
  }

  worldOuter(inst: PartInstance): WorldOBB {
    const entry = this.boxes[inst.partId];
    const box: LocalBoxDef = entry ? entry.outer : [[0, 0, 0], [4, 4, 4]];
    return makeWorldOBB(inst.position, rotMat3(inst.rotation), box);
  }

  private worldSubs(inst: PartInstance): WorldOBB[] {
    const entry = this.boxes[inst.partId];
    if (!entry || !entry.subs.length) return [this.worldOuter(inst)];
    const r = rotMat3(inst.rotation);
    return entry.subs.map(sb => makeWorldOBB(inst.position, r, sb));
  }

  private getSubs(idx: number): WorldOBB[] {
    let s = this.subCache.get(idx);
    if (!s) {
      s = this.worldSubs(this.insts[idx]);
      this.subCache.set(idx, s);
    }
    return s;
  }

  collidesWithNew(
    cand: PartInstance,
    matedIds: Set<string>,
    extraInsts: PartInstance[],
    shrink: number,
  ): boolean {
    const candOuter = this.worldOuter(cand);
    const candEntry = this.boxes[cand.partId];
    const candHasMulti = !!(candEntry && candEntry.subs.length > 1);
    const candCat = candEntry?.cat ?? '';
    let candSubs: WorldOBB[] | null = null;

    const exempt = new Set(matedIds);
    for (const tid of matedIds) {
      const idx = this.idToIdx.get(tid);
      if (idx === undefined) continue;
      const tcat = this.boxes[this.insts[idx].partId]?.cat ?? '';
      if (tcat === 'wheel') {
        for (const nb of this.neighbors.get(tid) ?? []) exempt.add(nb);
      } else if (candCat === 'wheel') {
        exempt.add(tid);
      }
    }

    for (let i = 0; i < this.insts.length; i++) {
      const other = this.insts[i];
      if (exempt.has(other.id)) continue;
      if (
        (cand.partId === '18974' && (other.partId === '18976' || other.partId === '18977')) ||
        (other.partId === '18974' && (cand.partId === '18976' || cand.partId === '18977'))
      ) continue;
      if (!obbOverlap(candOuter, this.outers[i], shrink)) continue;
      const otherEntry = this.boxes[other.partId];
      const otherHasMulti = !!(otherEntry && otherEntry.subs.length > 1);
      if (!candHasMulti && !otherHasMulti) return true;
      if (!candSubs) candSubs = this.worldSubs(cand);
      const otherSubs = this.getSubs(i);
      for (const oa of candSubs) {
        for (const ob of otherSubs) {
          if (obbOverlap(oa, ob, shrink)) return true;
        }
      }
    }

    for (const ex of extraInsts) {
      if (exempt.has(ex.id) || ex.id === cand.id) continue;
      const exOuter = this.worldOuter(ex);
      if (!obbOverlap(candOuter, exOuter, shrink)) continue;
      const exEntry = this.boxes[ex.partId];
      const exHasMulti = !!(exEntry && exEntry.subs.length > 1);
      if (!candHasMulti && !exHasMulti) return true;
      if (!candSubs) candSubs = this.worldSubs(cand);
      const exSubs = this.worldSubs(ex);
      for (const oa of candSubs) {
        for (const ob of exSubs) {
          if (obbOverlap(oa, ob, shrink)) return true;
        }
      }
    }
    return false;
  }
}

export function parseCreator1Prompt(req: Creator1Request) {
  const text = (req.prompt ?? '').trim();
  const low = text.toLowerCase();
  const preset: Creator1Preset = req.preset ?? 'gt';

  let chassisMode: 'low8_sc' | 'low6_sc';
  if (req.width === 6 || /6\s*格|6w|6-?stud|紧凑|保时捷|911/.test(low)) {
    chassisMode = 'low6_sc';
  } else if (req.width === 8 || /8\s*格|8w|8-?stud|宽体/.test(low)) {
    chassisMode = 'low8_sc';
  } else {
    chassisMode = preset === 'coupe6' ? 'low6_sc' : 'low8_sc';
  }

  const openTop = /敞篷|无顶|spyder|roadster|cabrio|barchetta/.test(low) || preset === 'spyder';
  const isRally = /拉力|rally|越野|达喀尔/.test(low) || preset === 'rally';
  const hasWing = !/无尾翼|不要尾翼|no wing/.test(low) && (
    /尾翼|gt|赛车|超跑|wing|spoiler|lm/.test(low) || preset === 'gt' || preset === 'rally'
  );

  let preferredCanopies: string[];
  if (openTop) preferredCanopies = ['3823'];
  else if (isRally) preferredCanopies = ['92583', '4176', '3823'];
  else if (chassisMode === 'low6_sc') preferredCanopies = ['3823', '4176', '62360'];
  else preferredCanopies = ['41751', '62360', '4176', '3823'];

  const foundColors: string[] = [];
  for (const [kw, hx] of COLOR_WORDS) {
    if (low.includes(kw) && !foundColors.includes(hx)) foundColors.push(hx);
  }
  let primaryHex: string;
  let accentHex: string;
  if (foundColors.length > 0) {
    primaryHex = foundColors[0];
    accentHex = foundColors[1] ?? (primaryHex === '#f2f4f7' ? '#22262e' : '#f2f4f7');
  } else if (req.imageColor && /^#[0-9a-fA-F]{6}$/.test(req.imageColor)) {
    primaryHex = req.imageColor.toLowerCase();
    accentHex = '#f2f4f7';
  } else {
    const defaults: Record<Creator1Preset, [string, string]> = {
      gt: ['#e85d19', '#f2f4f7'],
      rally: ['#f2f4f7', '#e87e17'],
      spyder: ['#e87a5a', '#5c1b29'],
      coupe6: ['#2563a8', '#f2f4f7'],
    };
    [primaryHex, accentHex] = defaults[preset] ?? defaults.gt;
  }

  const is8w = chassisMode === 'low8_sc';
  const specVec = new Float32Array([
    is8w ? 0.85 : 0.78,
    is8w ? 0.76 : 0.58,
    openTop ? 0.52 : (isRally ? 0.72 : 0.66),
    is8w ? 0.75 : 0.625,
    is8w ? 0.95 : 0.70,
    openTop ? 0.0 : 1.0,
    openTop ? 1.0 : 0.0,
    hasWing ? 1.0 : 0.0,
    0.36,
    0.74,
    0.0,
    0.52,
  ]);

  const titleBase = preset === 'rally' ? 'Creator 1 拉力车'
    : preset === 'spyder' ? 'Creator 1 敞篷跑车'
    : preset === 'coupe6' ? 'Creator 1 6格复古跑车'
    : 'Creator 1 GT 超跑';

  return {chassisMode, primaryHex, accentHex, preferredCanopies, openTop, specVec, titleBase};
}

function v3RoleColor(
  pid: string,
  phaseId: number,
  pos: Vec3,
  carHalfX: number,
  primaryHex: string,
  accentHex: string,
  faceDir = '',
): string {
  const [x, y, z] = pos;
  if (CANOPY_PARTS.has(pid)) return '#274c6e';
  if (SEAT_PARTS.has(pid)) return '#b81d24';
  if (SNOT_HOST_PARTS.has(pid)) return '#1c2026';
  if (phaseId === 4) {
    if (faceDir === 'front') {
      if (pid === '2412b') return Math.abs(z) < 16.0 ? '#1b1f24' : '#353a42';
      if ((pid === '3069b' || pid === '3070b' || pid === '98138' || pid === '6141') && Math.abs(z) >= 12.0) {
        return pid === '3069b' ? '#cceaff' : '#f4c542';
      }
      return primaryHex;
    }
    if (faceDir === 'rear') {
      if ((pid === '3069b' || pid === '3070b' || pid === '98138' || pid === '6141') && Math.abs(z) >= 12.0) {
        return '#c91a09';
      }
      if (pid === '2412b') return '#1b1f24';
      return primaryHex;
    }
    if (pid === '3068bp81' || pid === '3068bp87') return '#f2f4f7';
    return y < 22.0 ? accentHex : primaryHex;
  }
  if (pid === '3068bp81' || pid === '3068bp87') return '#f2f4f7';
  if (pid === '2412b') return '#2a2f38';
  if (phaseId === 1 && y <= 14.5 && Math.abs(z) >= 18.0) return accentHex;
  if (x <= -carHalfX + 28.0 && y >= 42.0) return '#1b1f24';
  return primaryHex;
}

function nearestCubeRotIdx(r: readonly number[], cubeRots: number[][]): [number, number] {
  let bestIdx = 0;
  let bestErr = 1e9;
  for (let i = 0; i < 24; i++) {
    const cr = cubeRots[i];
    let s = 0;
    for (let k = 0; k < 9; k++) {
      const d = r[k] - cr[k];
      s += d * d;
    }
    const err = Math.sqrt(s);
    if (err < bestErr) {
      bestErr = err;
      bestIdx = i;
    }
  }
  return [bestIdx, bestErr];
}

function updateMvMapsInplace(topH: Float32Array, sideW: Float32Array, b0: Vec3, b1: Vec3): void {
  const ix0 = Math.max(0, Math.floor((b0[0] - MV_X_MIN + 0.4) / MV_DX));
  const ix1 = Math.min(MV_NX, Math.ceil((b1[0] - MV_X_MIN - 0.4) / MV_DX));
  const iy0 = Math.max(0, Math.floor((b0[1] - MV_Y_MIN + 0.3) / MV_DY));
  const iy1 = Math.min(MV_NY, Math.ceil((b1[1] - MV_Y_MIN - 0.3) / MV_DY));
  const iz0 = Math.max(0, Math.floor((b0[2] - MV_Z_MIN + 0.4) / MV_DZ));
  const iz1 = Math.min(MV_NZ, Math.ceil((b1[2] - MV_Z_MIN - 0.4) / MV_DZ));
  if (ix1 <= ix0 || iy1 <= iy0 || iz1 <= iz0) return;

  const hNorm = Math.max(0, Math.min(1, b1[1] / 80.0));
  for (let ix = ix0; ix < ix1; ix++) {
    const base = ix * MV_NZ;
    for (let iz = iz0; iz < iz1; iz++) {
      if (hNorm > topH[base + iz]) topH[base + iz] = hNorm;
    }
  }
  const zAbs = Math.max(0, Math.min(1, Math.max(Math.abs(b0[2]), Math.abs(b1[2])) / 48.0));
  for (let ix = ix0; ix < ix1; ix++) {
    const base = ix * MV_NY;
    for (let iy = iy0; iy < iy1; iy++) {
      if (zAbs > sideW[base + iy]) sideW[base + iy] = zAbs;
    }
  }
}

function computeCandGeomFeatures(
  partIdx: number,
  rotIdx: number,
  iy: number,
  ix: number,
  iz: number,
  isMir: number,
  geomTable: Float32Array,
  curTopH: Float32Array,
  tgtTopH: Float32Array,
  curSideW: Float32Array,
  tgtSideW: Float32Array,
  sidewaysFlags: Float32Array,
): Float32Array {
  const off = (partIdx * 24 + rotIdx) * 10;
  const px = (ix - CENTER_IX) * STEP_X_MM;
  const py = iy * STEP_Y_MM;
  const pz = (iz - CENTER_IZ) * STEP_Z_MM;

  const boxes: [Vec3, Vec3][] = [
    [
      [geomTable[off + 0] + px, geomTable[off + 1] + py, geomTable[off + 2] + pz],
      [geomTable[off + 3] + px, geomTable[off + 4] + py, geomTable[off + 5] + pz],
    ],
  ];
  if (isMir && Math.abs(pz) >= 2.0) {
    const [b0, b1] = boxes[0];
    boxes.push([[b0[0], b0[1], -b1[2]], [b1[0], b1[1], -b0[2]]]);
  }

  let topErrB = 0, topErrA = 0, topOver = 0;
  let sideErrB = 0, sideErrA = 0, sideOver = 0;
  let nB = 0;

  for (const [b0, b1] of boxes) {
    const ix0 = Math.max(0, Math.floor((b0[0] - MV_X_MIN + 0.4) / MV_DX));
    const ix1 = Math.min(MV_NX, Math.ceil((b1[0] - MV_X_MIN - 0.4) / MV_DX));
    const iy0 = Math.max(0, Math.floor((b0[1] - MV_Y_MIN + 0.3) / MV_DY));
    const iy1 = Math.min(MV_NY, Math.ceil((b1[1] - MV_Y_MIN - 0.3) / MV_DY));
    const iz0 = Math.max(0, Math.floor((b0[2] - MV_Z_MIN + 0.4) / MV_DZ));
    const iz1 = Math.min(MV_NZ, Math.ceil((b1[2] - MV_Z_MIN - 0.4) / MV_DZ));
    if (ix1 <= ix0 || iy1 <= iy0 || iz1 <= iz0) continue;
    nB++;

    const hNorm = Math.max(0, Math.min(1, b1[1] / 80.0));
    let tEB = 0, tEA = 0, tOv = 0, tCnt = 0;
    for (let x = ix0; x < ix1; x++) {
      const base = x * MV_NZ;
      for (let z = iz0; z < iz1; z++) {
        const ct = curTopH[base + z];
        const tt = tgtTopH[base + z];
        const nt = hNorm > ct ? hNorm : ct;
        tEB += Math.abs(tt - ct);
        tEA += Math.abs(tt - nt);
        if (nt > tt) tOv += nt - tt;
        tCnt++;
      }
    }
    topErrB += tEB / tCnt;
    topErrA += tEA / tCnt;
    topOver += tOv / tCnt;

    const zAbs = Math.max(0, Math.min(1, Math.max(Math.abs(b0[2]), Math.abs(b1[2])) / 48.0));
    let sEB = 0, sEA = 0, sOv = 0, sCnt = 0;
    for (let x = ix0; x < ix1; x++) {
      const base = x * MV_NY;
      for (let y = iy0; y < iy1; y++) {
        const cs = curSideW[base + y];
        const ts = tgtSideW[base + y];
        const ns = zAbs > cs ? zAbs : cs;
        sEB += Math.abs(ts - cs);
        sEA += Math.abs(ts - ns);
        if (ns > ts) sOv += ns - ts;
        sCnt++;
      }
    }
    sideErrB += sEB / sCnt;
    sideErrA += sEA / sCnt;
    sideOver += sOv / sCnt;
  }

  if (nB > 0) {
    topErrB /= nB; topErrA /= nB; topOver /= nB;
    sideErrB /= nB; sideErrA /= nB; sideOver /= nB;
  }

  return new Float32Array([
    topErrB,
    topErrA,
    topErrB - topErrA,
    topOver,
    sideErrB,
    sideErrA,
    sideErrB - sideErrA,
    sideOver,
    geomTable[off + 9],
    Math.min(1.0, geomTable[off + 6] / 8.0),
    Math.min(1.0, geomTable[off + 7] / 4.0),
    sidewaysFlags[rotIdx],
  ]);
}

function computeSeamStep(boxes: [Vec3, Vec3][], curTopH: Float32Array, tgtTopH: Float32Array): number {
  let pen = 0;
  for (const [b0, b1] of boxes) {
    const ix0 = Math.max(1, Math.floor((b0[0] - MV_X_MIN + 0.4) / MV_DX));
    const ix1 = Math.min(MV_NX - 1, Math.ceil((b1[0] - MV_X_MIN - 0.4) / MV_DX));
    const iz0 = Math.max(0, Math.floor((b0[2] - MV_Z_MIN + 0.4) / MV_DZ));
    const iz1 = Math.min(MV_NZ, Math.ceil((b1[2] - MV_Z_MIN - 0.4) / MV_DZ));
    if (ix1 <= ix0 || iz1 <= iz0) continue;
    const hNorm = Math.max(0, Math.min(1, b1[1] / 80.0));
    const refIx = Math.min(ix0, MV_NX - 1);
    for (const nxI of [ix0 - 1, ix1]) {
      let sum = 0, cnt = 0;
      for (let z = iz0; z < iz1; z++) {
        const nc = curTopH[nxI * MV_NZ + z];
        if (nc > 0.05) {
          const nt = tgtTopH[nxI * MV_NZ + z];
          const expD = Math.abs(tgtTopH[refIx * MV_NZ + z] - nt);
          const actD = Math.abs(hNorm - nc);
          const ex = actD - expD - 0.03;
          if (ex > 0) sum += ex;
          cnt++;
        }
      }
      if (cnt > 0) pen += sum / cnt;
    }
  }
  return pen;
}

type PortCellEntry = {inst: PartInstance; port: ConnectionPort; wp: Vector3; wn: Vector3};

function cellKey(cx: number, cy: number, cz: number): string {
  return `${cx},${cy},${cz}`;
}

function fastSecondaryMatesSpatial(
  newInst: PartInstance,
  partPorts: ConnectionPort[],
  primaryMate: Mate,
  freePortGrid: Map<string, PortCellEntry[]>,
  usedGroups: Set<string>,
  tag: string,
  distTolMm = 0.25,
): Mate[] {
  const localUsedNew = new Set<string>();
  for (const pp of partPorts) {
    if (pp.id === primaryMate.a.portId) {
      localUsedNew.add(pp.group);
      break;
    }
  }
  const localUsedExt = new Set<string>();
  const primTgtId = primaryMate.b.instanceId;
  const primTgtPid = primaryMate.b.portId;
  const extra: Mate[] = [];
  let idx = 0;

  for (const sp of partPorts) {
    if (localUsedNew.has(sp.group)) continue;
    const sw = portWorld(sp, newInst);
    const cx = Math.round(sw.position.x / 4.0);
    const cy = Math.round(sw.position.y / 3.2);
    const cz = Math.round(sw.position.z / 4.0);
    let matched = false;
    for (let dx = -1; dx <= 1 && !matched; dx++) {
      for (let dy = -1; dy <= 1 && !matched; dy++) {
        for (let dz = -1; dz <= 1 && !matched; dz++) {
          const bucket = freePortGrid.get(cellKey(cx + dx, cy + dy, cz + dz));
          if (!bucket) continue;
          for (const e of bucket) {
            if (e.inst.id === primTgtId && e.port.id === primTgtPid) continue;
            const gKey = e.inst.id + '|' + e.port.group;
            if (usedGroups.has(gKey) || localUsedExt.has(gKey)) continue;
            if (!compatible(sp, e.port)) continue;
            if (sw.position.distanceTo(e.wp) > distTolMm) continue;
            if (sw.normal.dot(e.wn) > -0.92) continue;
            idx++;
            extra.push({
              id: `${tag}-sec${idx}`,
              a: {instanceId: newInst.id, portId: sp.id},
              b: {instanceId: e.inst.id, portId: e.port.id},
            });
            localUsedNew.add(sp.group);
            localUsedExt.add(gKey);
            matched = true;
            break;
          }
        }
      }
    }
  }
  return extra;
}

function buildUsedGroups(insts: PartInstance[], conns: Mate[]): Set<string> {
  const byId = new Map(insts.map(i => [i.id, i]));
  const used = new Set<string>();
  for (const m of conns) {
    const ia = byId.get(m.a.instanceId);
    const ib = byId.get(m.b.instanceId);
    if (ia) {
      const pa = portsForPart(ia.partId).find(p => p.id === m.a.portId);
      if (pa) used.add(ia.id + '|' + pa.group);
    }
    if (ib) {
      const pb = portsForPart(ib.partId).find(p => p.id === m.b.portId);
      if (pb) used.add(ib.id + '|' + pb.group);
    }
  }
  return used;
}

function enumerateUprightMoves(params: {
  stepTag: string;
  phaseId: number;
  candPartIndices: number[];
  vocab: string[];
  cubeRots: number[][];
  sidewaysFlags: Float32Array;
  geomTable: Float32Array;
  partBoxes: Record<string, PartBoxEntry>;
  insts: PartInstance[];
  conns: Mate[];
  boxLo: Vec3;
  boxHi: Vec3;
  carHalfX: number;
  carHalfZ: number;
  wheelXAbs: number;
  primaryHex: string;
  accentHex: string;
  curTopH: Float32Array;
  tgtTopH: Float32Array;
  curSideW: Float32Array;
  tgtSideW: Float32Array;
  cockpitXRange: [number, number];
  cockpitHalfZ: number;
  cockpitYRange: [number, number];
  snotHostMode: boolean;
  canopyOnly: boolean;
  maxCandidates: number;
}): LegalMove[] {
  const {
    stepTag, phaseId, candPartIndices, vocab, cubeRots, sidewaysFlags, geomTable, partBoxes,
    insts, conns, boxLo, boxHi, carHalfX, carHalfZ, wheelXAbs, primaryHex, accentHex,
    curTopH, tgtTopH, curSideW, tgtSideW, cockpitXRange, cockpitHalfZ, cockpitYRange,
    snotHostMode, canopyOnly, maxCandidates,
  } = params;

  const byId = new Map(insts.map(i => [i.id, i]));
  const usedGroups = buildUsedGroups(insts, conns);
  const collSnap = new FastCollisionSnapshot(insts, conns, partBoxes);
  const freePortGrid = new Map<string, PortCellEntry[]>();
  const freeStudGrid = new Map<string, PortCellEntry[]>();
  const anchorStuds: PortCellEntry[] = [];

  for (const inst of insts) {
    if (inst.partId === '18976' || inst.partId === '18977' || inst.partId === '55982' || inst.partId === '58090' || inst.partId === '3706' || inst.partId === '3707') {
      continue;
    }
    for (const tp of portsForPart(inst.partId)) {
      if (usedGroups.has(inst.id + '|' + tp.group)) continue;
      const w = portWorld(tp, inst);
      const ck = cellKey(Math.round(w.position.x / 4.0), Math.round(w.position.y / 3.2), Math.round(w.position.z / 4.0));
      const entry: PortCellEntry = {inst, port: tp, wp: w.position, wn: w.normal};
      let arr = freePortGrid.get(ck);
      if (!arr) { arr = []; freePortGrid.set(ck, arr); }
      arr.push(entry);
      if (tp.kind === 'stud' && w.normal.y >= 0.90) {
        let sArr = freeStudGrid.get(ck);
        if (!sArr) { sArr = []; freeStudGrid.set(ck, sArr); }
        sArr.push(entry);
        if (
          w.position.x >= boxLo[0] - 8 && w.position.x <= boxHi[0] + 8 &&
          w.position.y >= boxLo[1] - 4 && w.position.y <= boxHi[1] + 4 &&
          w.position.z >= boxLo[2] - 4 && w.position.z <= boxHi[2] + 4 &&
          w.position.z >= -0.5
        ) {
          anchorStuds.push(entry);
        }
      }
    }
  }
  if (!anchorStuds.length) return [];

  let maxAnchors = 44;
  if (canopyOnly) {
    anchorStuds.sort((a, b) =>
      (Math.round(b.wp.y * 10) - Math.round(a.wp.y * 10)) ||
      (Math.abs(a.wp.z) - Math.abs(b.wp.z)) ||
      (b.wp.x - a.wp.x),
    );
    maxAnchors = 140;
  } else if (snotHostMode) {
    anchorStuds.sort((a, b) => {
      const sa = Math.max(Math.abs(a.wp.x) - (carHalfX - 24), Math.abs(a.wp.z) - (carHalfZ - 12));
      const sb = Math.max(Math.abs(b.wp.x) - (carHalfX - 24), Math.abs(b.wp.z) - (carHalfZ - 12));
      return (sb - sa) || (Math.round(a.wp.y * 10) - Math.round(b.wp.y * 10));
    });
    maxAnchors = 48;
  } else if (phaseId === 3) {
    anchorStuds.sort((a, b) =>
      (Math.round(b.wp.y * 10) - Math.round(a.wp.y * 10)) ||
      (Math.abs(a.wp.z) - Math.abs(b.wp.z)) ||
      (a.wp.x - b.wp.x),
    );
    maxAnchors = 64;
  } else {
    anchorStuds.sort((a, b) =>
      (Math.round(a.wp.y * 10) - Math.round(b.wp.y * 10)) ||
      (Math.abs(b.wp.z) - Math.abs(a.wp.z)) ||
      (Math.abs(b.wp.x) - Math.abs(a.wp.x)),
    );
  }

  let anchors = anchorStuds;
  if (anchors.length > maxAnchors) {
    const stride = Math.max(1, Math.floor(anchors.length / maxAnchors));
    const sampled: PortCellEntry[] = [];
    for (let i = 0; i < anchors.length && sampled.length < maxAnchors; i += stride) sampled.push(anchors[i]);
    anchors = sampled;
  }

  const moves: LegalMove[] = [];
  const seenSigs = new Set<string>();
  const perPartCap = canopyOnly ? 20 : Math.max(4, Math.floor(maxCandidates / Math.max(candPartIndices.length, 1)));

  for (const pIdx of candPartIndices) {
    const pid = vocab[pIdx];
    const partPorts = portsForPart(pid);
    const studHoles = partPorts.filter(sp => sp.kind === 'stud-hole');
    if (!studHoles.length) continue;
    const isCanopy = CANOPY_PARTS.has(pid);
    const isSeat = SEAT_PARTS.has(pid);
    const isSnotHost = SNOT_HOST_PARTS.has(pid);

    let probeHoles: ConnectionPort[];
    if (isCanopy || canopyOnly) {
      probeHoles = studHoles;
    } else {
      probeHoles = [studHoles[0]];
      if (studHoles.length >= 3) probeHoles.push(studHoles[Math.floor(studHoles.length / 2)]);
      if (studHoles.length >= 5) probeHoles.push(studHoles[studHoles.length - 1]);
    }

    let addedForPart = 0;
    for (const anc of anchors) {
      if (addedForPart >= perPartCap) break;
      for (const sp of probeHoles) {
        if (addedForPart >= perPartCap) break;
        for (const tw of [0, 90, 180, 270]) {
          let solved: {position: Vec3; rotation: Vec3};
          try {
            solved = solveMate(sp, anc.port, anc.inst, tw);
          } catch { continue; }
          const pS = solved.position;
          const rS = solved.rotation;
          const R = rotMat3(rS);
          if (R[4] < 0.92) continue;
          const [rIdx, rErr] = nearestCubeRotIdx(R, cubeRots);
          if (rErr > 0.15) continue;

          if (isCanopy) {
            if (Math.abs(pS[2]) > 1.5) continue;
            if ((pid === '41751' || pid === '62360' || pid === '4176' || pid === '3823') && R[2] < 0.90) continue;
            if (pid === '92583' && R[2] > -0.90) continue;
            const minCx = pid === '41751' ? -34.0 : -16.0;
            if (pS[0] < minCx || pS[0] > wheelXAbs - 8.0) continue;
          }
          if (isSeat) {
            if (pS[0] < cockpitXRange[0] + 4 || pS[0] > cockpitXRange[1] - 4) continue;
            if (Math.abs(pS[2]) > cockpitHalfZ + 2.0) continue;
          }
          if (isSnotHost) {
            const sideStud = partPorts.find(pp => pp.kind === 'stud' && Math.abs(pp.normal[1]) < 0.3);
            if (!sideStud) continue;
            const sn = sideStud.normal;
            const wnx = R[0]*sn[0] + R[1]*sn[1] + R[2]*sn[2];
            const wnz = R[6]*sn[0] + R[7]*sn[1] + R[8]*sn[2];
            const onFront = pS[0] >= carHalfX - 20 && wnx > 0.90;
            const onRear = pS[0] <= -carHalfX + 20 && wnx < -0.90;
            const onSide = Math.abs(pS[2]) >= carHalfZ - 12 && pS[0] >= -wheelXAbs + 14 && pS[0] <= wheelXAbs - 14 && (wnz * pS[2]) > 0.5;
            if (!(onFront || onRear || onSide)) continue;
          }

          const ix = Math.round(pS[0] / STEP_X_MM) + CENTER_IX;
          const iy = Math.round(pS[1] / STEP_Y_MM);
          const iz = Math.round(pS[2] / STEP_Z_MM) + CENTER_IZ;
          if (ix < 0 || ix >= GRID_X_SIZE || iy < 0 || iy >= GRID_Y_SIZE || iz < 0 || iz >= GRID_Z_SIZE) continue;
          const sig = `${pIdx},${rIdx},${iy},${ix},${iz}`;
          if (seenSigs.has(sig)) continue;

          const colHex = v3RoleColor(pid, phaseId, pS, carHalfX, primaryHex, accentHex);
          const candInst: PartInstance = {id: `${stepTag}-p`, partId: pid, position: pS, rotation: rS, color: colHex, visible: true};
          const obb = collSnap.worldOuter(candInst);
          if (
            obb.minX < -carHalfX - 2 || obb.maxX > carHalfX + 2 ||
            obb.minZ < -carHalfZ - 2 || obb.maxZ > carHalfZ + 2 ||
            obb.minX < boxLo[0] - 8 || obb.maxX > boxHi[0] + 8 ||
            obb.maxY > boxHi[1] + 5
          ) continue;

          if (isCanopy) {
            const extX = obb.maxX - obb.minX, extZ = obb.maxZ - obb.minZ;
            if ((pid === '4176' || pid === '3823' || pid === '92583') && extZ <= extX) continue;
            if (obb.minY < boxLo[1] - 1.0) continue;
          }
          if (LONGITUDINAL_CURVED.has(pid)) {
            const extX = obb.maxX - obb.minX, extZ = obb.maxZ - obb.minZ;
            if (Math.abs(extX - extZ) > 2.0 && extZ > extX) continue;
          }
          if (!isCanopy && !isSeat && phaseId !== 2) {
            const cxMid = 0.5 * (obb.minX + obb.maxX);
            const cyMid = 0.5 * (obb.minY + obb.maxY);
            const czMid = 0.5 * (obb.minZ + obb.maxZ);
            if (
              cxMid >= cockpitXRange[0] && cxMid <= cockpitXRange[1] &&
              Math.abs(czMid) < cockpitHalfZ - 1.0 &&
              cyMid >= cockpitYRange[0] && cyMid <= cockpitYRange[1]
            ) continue;
          }

          const pm: Mate = {id: `${stepTag}-m0`, a: {instanceId: candInst.id, portId: sp.id}, b: {instanceId: anc.inst.id, portId: anc.port.id}};
          const extra = fastSecondaryMatesSpatial(candInst, partPorts, pm, freePortGrid, usedGroups, stepTag);
          const nSupp = 1 + extra.length;
          if (studHoles.length >= 2 && nSupp < 2 && !isSnotHost) continue;

          const matedIds = new Set([pm.b.instanceId, ...extra.map(m => m.b.instanceId)]);
          if (collSnap.collidesWithNew(candInst, matedIds, [], 0.18)) continue;

          let mirInst: PartInstance | null = null;
          let mirMates: Mate[] | null = null;
          const boxes: [Vec3, Vec3][] = [[[obb.minX, obb.minY, obb.minZ], [obb.maxX, obb.maxY, obb.maxZ]]];
          let isMir = 0;

          if (Math.abs(pS[2]) >= 2.0) {
            const expMirPts = partPorts.map(pp => {
              const p = portWorld(pp, candInst).position;
              return new Vector3(p.x, p.y, -p.z);
            });
            const mcx = Math.round(anc.wp.x / 4.0);
            const mcy = Math.round(anc.wp.y / 3.2);
            const mcz = Math.round(-anc.wp.z / 4.0);
            const candM: PortCellEntry[] = [];
            for (let dx = -1; dx <= 1; dx++)
              for (let dy = -1; dy <= 1; dy++)
                for (let dz = -1; dz <= 1; dz++) {
                  const b = freeStudGrid.get(cellKey(mcx + dx, mcy + dy, mcz + dz));
                  if (b) candM.push(...b);
                }

            const usedAp = new Set(usedGroups);
            usedAp.add(anc.inst.id + '|' + anc.port.group);
            for (const em of extra) {
              const ebi = byId.get(em.b.instanceId);
              if (ebi) {
                const epb = portsForPart(ebi.partId).find(p => p.id === em.b.portId);
                if (epb) usedAp.add(ebi.id + '|' + epb.group);
              }
            }

            let foundM = false;
            for (const me of candM) {
              if (foundM) break;
              if (usedAp.has(me.inst.id + '|' + me.port.group)) continue;
              if (Math.abs(me.wp.x - anc.wp.x) > 1.0 || Math.abs(me.wp.y - anc.wp.y) > 1.0 || Math.abs(me.wp.z + anc.wp.z) > 1.0) continue;
              for (const msp of studHoles) {
                if (foundM) break;
                for (const mtw of [0, 90, 180, 270]) {
                  let ms: {position: Vec3; rotation: Vec3};
                  try { ms = solveMate(msp, me.port, me.inst, mtw); } catch { continue; }
                  const dxp = ms.position[0] - pS[0], dyp = ms.position[1] - pS[1], dzp = ms.position[2] + pS[2];
                  if (Math.hypot(dxp, dyp, dzp) > 2.0) continue;
                  const mR = rotMat3(ms.rotation);
                  if (mR[4] < 0.92) continue;
                  const mi: PartInstance = {id: `${stepTag}-pm`, partId: pid, position: ms.position, rotation: ms.rotation, color: colHex, visible: true};
                  let allMatch = true;
                  for (const pp of partPorts) {
                    const q = portWorld(pp, mi).position;
                    let bestD = 1e9;
                    for (const ep of expMirPts) {
                      const d = q.distanceTo(ep);
                      if (d < bestD) bestD = d;
                    }
                    if (bestD > 0.85) { allMatch = false; break; }
                  }
                  if (!allMatch) continue;
                  if (LONGITUDINAL_CURVED.has(pid) && Math.hypot(mR[0] - R[0], mR[3] - R[3], mR[6] - R[6]) > 0.25) continue;
                  const mm0: Mate = {id: `${stepTag}-mm0`, a: {instanceId: mi.id, portId: msp.id}, b: {instanceId: me.inst.id, portId: me.port.id}};
                  const mex = fastSecondaryMatesSpatial(mi, partPorts, mm0, freePortGrid, usedAp, `${stepTag}m`);
                  const mIds = new Set([mm0.b.instanceId, ...mex.map(m => m.b.instanceId)]);
                  if (collSnap.collidesWithNew(mi, mIds, [candInst], 0.18)) continue;
                  mirInst = mi;
                  mirMates = [mm0, ...mex];
                  const mObb = collSnap.worldOuter(mi);
                  boxes.push([[mObb.minX, mObb.minY, mObb.minZ], [mObb.maxX, mObb.maxY, mObb.maxZ]]);
                  isMir = 1;
                  foundM = true;
                  break;
                }
              }
            }
            if (!foundM) continue;
          }

          const gfeat = computeCandGeomFeatures(
            pIdx, rIdx, iy, ix, iz, isMir, geomTable, curTopH, tgtTopH, curSideW, tgtSideW, sidewaysFlags,
          );
          const seamStep = computeSeamStep(boxes, curTopH, tgtTopH);
          seenSigs.add(sig);
          moves.push({
            partIdx: pIdx, rotIdx: rIdx, iy, ix, iz, phaseId, isMir,
            inst: candInst, mates: [pm, ...extra], mirrorInst: mirInst, mirrorMates: mirMates,
            nSupport: nSupp, geomFeat: gfeat, seamStep, boxes,
          });
          addedForPart++;
          if (addedForPart >= perPartCap || moves.length >= maxCandidates) return moves;
        }
      }
    }
  }
  return moves;
}

async function scoreMovesONNX(
  backend: Creator1Backend,
  specVec: Float32Array,
  phaseId: number,
  curTopH: Float32Array,
  tgtTopH: Float32Array,
  curSideW: Float32Array,
  tgtSideW: Float32Array,
  histToks: number[][],
  maxHistLen: number,
  moves: LegalMove[],
): Promise<Float32Array> {
  const recent = histToks.slice(-maxHistLen);
  const htok = new BigInt64Array(maxHistLen * 7);
  const hpadF = new Float32Array(maxHistLen);
  hpadF.fill(-1e4);
  for (let i = 0; i < recent.length; i++) {
    hpadF[i] = 0.0;
    const t = recent[i];
    for (let k = 0; k < 7; k++) htok[i * 7 + k] = BigInt(t[k]);
  }

  const N = MV_NX * MV_NZ; // 1152 (same as MV_NX * MV_NY!)
  const mvCtx = new Float32Array(6 * N);
  for (let i = 0; i < N; i++) {
    mvCtx[0 * N + i] = curTopH[i];
    mvCtx[1 * N + i] = tgtTopH[i];
    mvCtx[2 * N + i] = tgtTopH[i] - curTopH[i];
    mvCtx[3 * N + i] = curSideW[i];
    mvCtx[4 * N + i] = tgtSideW[i];
    mvCtx[5 * N + i] = tgtSideW[i] - curSideW[i];
  }

  const K = moves.length;
  const ctok = new BigInt64Array(K * 7);
  const cgeom = new Float32Array(K * 12);
  for (let i = 0; i < K; i++) {
    const mv = moves[i];
    ctok[i * 7 + 0] = BigInt(mv.partIdx);
    ctok[i * 7 + 1] = BigInt(mv.rotIdx);
    ctok[i * 7 + 2] = BigInt(mv.iy);
    ctok[i * 7 + 3] = BigInt(mv.ix);
    ctok[i * 7 + 4] = BigInt(mv.iz);
    ctok[i * 7 + 5] = BigInt(mv.phaseId);
    ctok[i * 7 + 6] = BigInt(mv.isMir);
    cgeom.set(mv.geomFeat, i * 12);
  }

  return backend.runRanker({
    specVec, curPhase: phaseId, mvCtx, histToks: htok, histPadF: hpadF,
    candToks: ctok, candGeom: cgeom, numCands: K,
  });
}

function makeDoc(name: string, instances: PartInstance[], connections: Mate[]): AssemblyDocument {
  const doc = createDocument(name);
  doc.instances = instances;
  doc.connections = connections;
  return doc;
}

function rasterizeMapsFromInsts(insts: PartInstance[], boxes: Record<string, PartBoxEntry>): [Float32Array, Float32Array] {
  const th = new Float32Array(MV_NX * MV_NZ);
  const sw = new Float32Array(MV_NX * MV_NY);
  for (const x of insts) {
    const entry = boxes[x.partId];
    const obb = makeWorldOBB(x.position, rotMat3(x.rotation), entry ? entry.outer : [[0, 0, 0], [4, 4, 4]]);
    updateMvMapsInplace(th, sw, [obb.minX, obb.minY, obb.minZ], [obb.maxX, obb.maxY, obb.maxZ]);
  }
  return [th, sw];
}

function pruneRedundantLeaves(
  insts: PartInstance[],
  conns: Mate[],
  seedIds: Set<string>,
  partBoxes: Record<string, PartBoxEntry>,
): {insts: PartInstance[]; conns: Mate[]; removed: number} {
  let curI = [...insts];
  let curC = [...conns];
  const [baseTh, baseSw] = rasterizeMapsFromInsts(curI, partBoxes);
  let removed = 0;
  const byId = new Map(curI.map(x => [x.id, x]));
  const tested = new Set<string>();

  for (let idx = curI.length - 1; idx >= 0; idx--) {
    const x = curI[idx];
    if (
      seedIds.has(x.id) || tested.has(x.id) ||
      CANOPY_PARTS.has(x.partId) || SNOT_HOST_PARTS.has(x.partId) || SMOOTH_SKIN_PARTS.has(x.partId) ||
      x.id.startsWith('v3-snot-')
    ) continue;
    const pairIds = new Set<string>([x.id]);
    if (x.id.endsWith('-pm')) {
      const baseId = x.id.slice(0, -1);
      if (byId.has(baseId)) pairIds.add(baseId);
    } else if (byId.has(x.id + 'm')) {
      pairIds.add(x.id + 'm');
    }
    for (const id of pairIds) tested.add(id);
    if ([...pairIds].some(id => seedIds.has(id))) continue;

    const trialI = curI.filter(u => !pairIds.has(u.id));
    const kept = new Set(trialI.map(u => u.id));
    const trialC = curC.filter(m => kept.has(m.a.instanceId) && kept.has(m.b.instanceId));
    if (assemblyConnectivity(trialI, trialC).groups.length !== 1) continue;

    const [th, sw] = rasterizeMapsFromInsts(trialI, partBoxes);
    let maxD = 0;
    for (let i = 0; i < th.length; i++) {
      const d1 = Math.abs(th[i] - baseTh[i]);
      const d2 = Math.abs(sw[i] - baseSw[i]);
      if (d1 > maxD) maxD = d1;
      if (d2 > maxD) maxD = d2;
    }
    if (maxD < 0.005) {
      curI = trialI;
      curC = trialC;
      removed += pairIds.size;
    }
  }
  return {insts: curI, conns: curC, removed};
}

export async function generateCreator1Car(
  req: Creator1Request,
  meta: Creator1Meta,
  backend: Creator1Backend,
): Promise<Creator1Output> {
  const t0 = performance.now();
  const opts = parseCreator1Prompt(req);
  const {chassisMode, primaryHex, accentHex, preferredCanopies, openTop, specVec, titleBase} = opts;
  const seed = req.seed ?? 300;
  const rng = mulberry32(seed);
  const sampleTemp = req.preset === 'rally' || req.preset === 'spyder' ? 0.12 : 0.06;

  const vocab = meta.vocab;
  const partToIdx = new Map(vocab.map((p, i) => [p, i]));
  const geomTable = decodeBase64F32(meta.geomTableF32B64);
  const cubeRots = meta.cubeRots;
  const sidewaysFlags = new Float32Array(24);
  for (let i = 0; i < 24; i++) sidewaysFlags[i] = Math.abs(cubeRots[i][4]) < 0.25 ? 1.0 : 0.0;

  backend.onProgress?.('规划 3.2 mm 多视图车身轮廓…', 5, 0);
  const {topH: tgtTopH, sideW: tgtSideW} = await backend.runPlanner(specVec);
  if (backend.isAborted?.()) throw Error('已取消生成');

  // Instantiate pre-verified low-slung chassis seed with primary body color on wheel arches
  const seedTpl = meta.seeds[chassisMode];
  let insts: PartInstance[] = seedTpl.instances.map(i => ({
    ...i,
    position: [...i.position] as Vec3,
    rotation: [...i.rotation] as Vec3,
    color: i.color === 'PRIMARY' ? primaryHex : i.color,
  }));
  let conns: Mate[] = seedTpl.connections.map(m => ({
    id: m.id,
    a: {...m.a},
    b: {...m.b},
  }));
  const seedIds = new Set(insts.map(i => i.id));
  const is8w = chassisMode === 'low8_sc';
  const carHalfX = is8w ? 84.0 : 72.0;
  const carHalfZ = is8w ? 33.0 : 25.0;
  const wheelXAbs = is8w ? 48.0 : 40.0;
  const baseInst = insts.find(i => i.id === 'seed-midfloor') ?? insts[0];
  const chassisYMm = baseInst.position[1];
  const beltlineY = chassisYMm + 16.0;

  const curTopH = new Float32Array(MV_NX * MV_NZ);
  const curSideW = new Float32Array(MV_NX * MV_NY);
  const histToks: number[][] = [];
  for (const bi of insts) {
    const entry = meta.partBoxes[bi.partId];
    const obb = makeWorldOBB(bi.position, rotMat3(bi.rotation), entry ? entry.outer : [[0, 0, 0], [4, 4, 4]]);
    updateMvMapsInplace(curTopH, curSideW, [obb.minX, obb.minY, obb.minZ], [obb.maxX, obb.maxY, obb.maxZ]);
    const pi = partToIdx.get(bi.partId);
    if (pi !== undefined) {
      const [ri] = nearestCubeRotIdx(rotMat3(bi.rotation), cubeRots);
      const ix = Math.max(0, Math.min(GRID_X_SIZE - 1, Math.round(bi.position[0] / STEP_X_MM) + CENTER_IX));
      const iy = Math.max(0, Math.min(GRID_Y_SIZE - 1, Math.round(bi.position[1] / STEP_Y_MM)));
      const iz = Math.max(0, Math.min(GRID_Z_SIZE - 1, Math.round(bi.position[2] / STEP_Z_MM) + CENTER_IZ));
      histToks.push([pi, ri, iy, ix, iz, 0, Math.abs(bi.position[2]) >= 2.0 ? 1 : 0]);
    }
  }

  const cockpitXRange: [number, number] = [-wheelXAbs + 16.0, wheelXAbs - 18.0];
  const cockpitHalfZ = Math.max(10.0, carHalfZ - 14.0);
  const cockpitYRange: [number, number] = [chassisYMm + 4.0, beltlineY + 12.0];

  const poolOf = (pids: string[]) => pids.map(p => partToIdx.get(p)).filter((v): v is number => v !== undefined);
  const structPool = poolOf(['3034','3031','3035','3020','3021','3022','3023b','3710','3795','3666','3460','3623','3004','3010','3007','3009','3001','3005','4079']);
  const snotHostPool = poolOf(['44728','99207','99780','99781','4070']);
  const canopyPool = poolOf(preferredCanopies);
  const roofPool = poolOf(['3031','3032','3034','3020','3795','3021','3023b','3710']);
  const skinLargePool = poolOf(['11477','15068','93606','50950','6636','2431','63864','3068b','3069b','2412b','3068bp87']);
  const skinDetailPool = poolOf(['3069b','3068b','63864','2431','11477','15068','3070b','98138','54200','2412b']);

  type PhaseSpec = {
    name: string; label: string; phaseId: number; pool: number[];
    boxLo: Vec3; boxHi: Vec3; maxSteps: number; snotHostMode: boolean; canopyOnly: boolean; pctRange: [number, number];
  };
  const phases: PhaseSpec[] = [
    {name:'beltline',label:'搭建底盘与车身腰线',phaseId:1,pool:structPool,boxLo:[-carHalfX,chassisYMm-3.2,-carHalfZ],boxHi:[carHalfX,beltlineY-1.5,carHalfZ],maxSteps:is8w?28:20,snotHostMode:false,canopyOnly:false,pctRange:[10,30]},
    {name:'snot_hosts',label:'布置侧向 SNOT 支座',phaseId:1,pool:snotHostPool,boxLo:[-carHalfX,chassisYMm-3.2,-carHalfZ],boxHi:[carHalfX,beltlineY+2.0,carHalfZ],maxSteps:is8w?10:8,snotHostMode:true,canopyOnly:false,pctRange:[30,40]},
  ];
  if (!openTop && canopyPool.length) {
    phases.push({name:'canopy',label:'装配座舱玻璃与风挡',phaseId:2,pool:canopyPool,boxLo:[-wheelXAbs+4,chassisYMm+4,-carHalfZ+4],boxHi:[wheelXAbs-4,beltlineY+28,carHalfZ-4],maxSteps:2,snotHostMode:false,canopyOnly:true,pctRange:[40,46]});
  }
  phases.push({name:'rear_struct',label:'加固后侧围与 C 柱',phaseId:1,pool:structPool,boxLo:[-carHalfX,beltlineY-4,-carHalfZ],boxHi:[-wheelXAbs+20,beltlineY+12,carHalfZ],maxSteps:is8w?8:6,snotHostMode:false,canopyOnly:false,pctRange:[46,52]});
  if (!openTop) {
    phases.push({name:'roof_bridge',label:'桥接车顶结构',phaseId:2,pool:roofPool,boxLo:[-wheelXAbs+8,beltlineY+4,-carHalfZ+6],boxHi:[wheelXAbs-6,beltlineY+24,carHalfZ-6],maxSteps:is8w?10:8,snotHostMode:false,canopyOnly:false,pctRange:[52,60]});
  }
  phases.push({name:'skin_large',label:'贴合光滑外壳与弧面',phaseId:3,pool:skinLargePool,boxLo:[-carHalfX,chassisYMm+4,-carHalfZ],boxHi:[carHalfX,beltlineY+30,carHalfZ],maxSteps:is8w?44:34,snotHostMode:false,canopyOnly:false,pctRange:[60,78]});
  phases.push({name:'skin_fine',label:'收口顶面精细光板',phaseId:3,pool:skinDetailPool,boxLo:[-carHalfX,chassisYMm+4,-carHalfZ],boxHi:[carHalfX,beltlineY+30,carHalfZ],maxSteps:is8w?24:18,snotHostMode:false,canopyOnly:false,pctRange:[78,86]});

  let canopyPlacedPid: string | null = null;
  let seatCount = 0;
  let globalT = 0;

  for (const ph of phases) {
    if (ph.name === 'roof_bridge' && (canopyPlacedPid === '41751' || canopyPlacedPid === '62360')) continue;
    for (let ls = 0; ls < ph.maxSteps; ls++) {
      if (backend.isAborted?.()) throw Error('已取消生成');
      if (ph.canopyOnly && canopyPlacedPid !== null) break;
      const pct = Math.round(ph.pctRange[0] + (ph.pctRange[1] - ph.pctRange[0]) * (ls / Math.max(1, ph.maxSteps)));
      backend.onProgress?.(ph.label, pct, insts.length);

      const actPool = ph.pool.filter(pi => !(SEAT_PARTS.has(vocab[pi]) && seatCount >= 2));
      const moves = enumerateUprightMoves({
        stepTag: `v3-${ph.name}-t${globalT}`,
        phaseId: ph.phaseId,
        candPartIndices: actPool,
        vocab, cubeRots, sidewaysFlags, geomTable, partBoxes: meta.partBoxes,
        insts, conns,
        boxLo: ph.boxLo, boxHi: ph.boxHi,
        carHalfX, carHalfZ, wheelXAbs, primaryHex, accentHex,
        curTopH, tgtTopH, curSideW, tgtSideW,
        cockpitXRange, cockpitHalfZ, cockpitYRange,
        snotHostMode: ph.snotHostMode,
        canopyOnly: ph.canopyOnly,
        maxCandidates: ph.phaseId === 3 ? 84 : 72,
      });
      if (!moves.length) break;

      const neural = await scoreMovesONNX(
        backend, specVec, ph.phaseId, curTopH, tgtTopH, curSideW, tgtSideW, histToks, meta.maxHistLen, moves,
      );

      const adj = new Float32Array(moves.length);
      for (let i = 0; i < moves.length; i++) {
        const mv = moves[i];
        const gf = mv.geomFeat;
        const topImp = gf[2], topOver = gf[3], sideImp = gf[6], sideOver = gf[7];
        const pid = vocab[mv.partIdx];
        let sc = neural[i];
        if (ph.canopyOnly) {
          const prefB = pid === preferredCanopies[0] ? 3.0 : (pid === '41751' || pid === '62360' ? 1.8 : 0.5);
          sc += prefB + 1.0 * mv.nSupport - 2.0 * Math.max(0, topOver - 0.08);
        } else if (ph.snotHostMode) {
          sc += (pid === '44728' || pid === '99207' ? 2.5 : 0.5) + 4.0 * sideImp - 3.0 * topOver;
        } else if (ph.name === 'roof_bridge') {
          sc += 5.0 * topImp + 1.2 * Math.min(4, mv.nSupport) - 4.0 * Math.max(0, topOver - 0.12)
            + (pid === '3031' || pid === '3032' || pid === '3034' || pid === '3020' || pid === '3795' ? 1.2 : 0.0);
        } else if (ph.phaseId === 3) {
          const excessOver = Math.max(0, topOver - 0.06);
          const isBigSkin = pid === '11477' || pid === '15068' || pid === '93606' || pid === '6636' || pid === '2431' || pid === '63864' || pid === '3068b' || pid === '3069b';
          sc += 0.45 * sc + 5.0 * topImp + 2.5 * sideImp - 6.0 * excessOver - 3.5 * mv.seamStep
            + 1.65 * Math.min(6, mv.nSupport) * (mv.isMir ? 1.35 : 1.0)
            + (isBigSkin ? 1.35 : 0.35);
        } else {
          const isBigStruct = pid === '3034' || pid === '3031' || pid === '3020' || pid === '3795' || pid === '3460' || pid === '3666';
          sc += 7.0 * topImp + 5.0 * sideImp - 10.0 * topOver - 6.0 * sideOver - 3.0 * mv.seamStep
            + 0.35 * Math.min(4, mv.nSupport) + (isBigStruct ? 0.8 : 0.0);
        }
        adj[i] = sc;
      }

      const ranked = Array.from({length: moves.length}, (_, i) => i).sort((a, b) => adj[b] - adj[a]);
      if (sampleTemp > 0.05 && ranked.length > 1) {
        const tk = Math.min(3, ranked.length);
        const maxS = adj[ranked[0]];
        const probs: number[] = [];
        let sumP = 0;
        for (let k = 0; k < tk; k++) {
          const p = Math.exp((adj[ranked[k]] - maxS) / sampleTemp);
          probs.push(p);
          sumP += p;
        }
        let u = rng() * sumP;
        let pickPos = 0;
        for (let k = 0; k < tk; k++) {
          u -= probs[k];
          if (u <= 0) { pickPos = k; break; }
        }
        const [chosen] = ranked.splice(pickPos, 1);
        ranked.unshift(chosen);
      }

      let committed: LegalMove | null = null;
      for (const ci of ranked.slice(0, 12)) {
        const mv = moves[ci];
        const trialI = mv.mirrorInst ? [...insts, mv.inst, mv.mirrorInst] : [...insts, mv.inst];
        const trialC = mv.mirrorMates ? [...conns, ...mv.mates, ...mv.mirrorMates] : [...conns, ...mv.mates];
        if (trialI.length > 240 || trialC.length > 960) continue;
        const trialDoc = makeDoc(titleBase, trialI, trialC);
        if (inspectInterfaces(trialDoc).length > 0) continue;
        if (backend.checkIncremental) {
          const changed = mv.mirrorInst ? [mv.inst.id, mv.mirrorInst.id] : [mv.inst.id];
          const ok = await backend.checkIncremental(trialDoc, changed);
          if (!ok) continue;
        }
        insts = trialI;
        conns = trialC;
        committed = mv;
        break;
      }
      if (!committed) break;

      const chosenPid = vocab[committed.partIdx];
      if (CANOPY_PARTS.has(chosenPid)) canopyPlacedPid = chosenPid;
      if (SEAT_PARTS.has(chosenPid)) seatCount += committed.mirrorInst ? 2 : 1;
      for (const [b0, b1] of committed.boxes) updateMvMapsInplace(curTopH, curSideW, b0, b1);
      histToks.push([committed.partIdx, committed.rotIdx, committed.iy, committed.ix, committed.iz, ph.phaseId, committed.isMir]);
      globalT++;
    }
  }

  // Phase 4: True 6-Direction SNOT Front/Rear/Side Fascia (Grilles, Lights, Side Panels)
  const frontCands = ['2412b','3069b','3070b','98138','2431','11477','54200','3068b'];
  const rearCands = ['3069b','2412b','3070b','98138','2431','11477','54200'];
  const sideCands = ['3069b','2431','63864','6636','3068bp81','3068bp87','2412b','11477','3070b'];
  const maxSnotSteps = is8w ? 28 : 20;
  let snotCladded = 0;

  for (let sk = 0; sk < maxSnotSteps; sk++) {
    if (backend.isAborted?.()) throw Error('已取消生成');
    backend.onProgress?.('装饰前脸格栅、灯组与侧围', Math.round(86 + 10 * (sk / maxSnotSteps)), insts.length);

    const byId = new Map(insts.map(i => [i.id, i]));
    const usedGroups = buildUsedGroups(insts, conns);
    const collSnap = new FastCollisionSnapshot(insts, conns, meta.partBoxes);
    const freePortGrid = new Map<string, PortCellEntry[]>();
    const horizGrid = new Map<string, PortCellEntry[]>();
    const horizStuds: (PortCellEntry & {faceDir: 'front' | 'rear' | 'side'})[] = [];

    for (const inst of insts) {
      if (WHEEL_CHASSIS_PARTS.has(inst.partId)) continue;
      for (const tp of portsForPart(inst.partId)) {
        if (usedGroups.has(inst.id + '|' + tp.group)) continue;
        const w = portWorld(tp, inst);
        const ck = cellKey(Math.round(w.position.x / 4.0), Math.round(w.position.y / 3.2), Math.round(w.position.z / 4.0));
        const e: PortCellEntry = {inst, port: tp, wp: w.position, wn: w.normal};
        let arr = freePortGrid.get(ck);
        if (!arr) { arr = []; freePortGrid.set(ck, arr); }
        arr.push(e);
        if (tp.kind === 'stud' && Math.abs(w.normal.y) < 0.20) {
          let hArr = horizGrid.get(ck);
          if (!hArr) { hArr = []; horizGrid.set(ck, hArr); }
          hArr.push(e);
          if (w.normal.x > 0.90 && w.position.x > 0 && w.position.z >= -0.5) {
            horizStuds.push({...e, faceDir: 'front'});
          } else if (w.normal.x < -0.90 && w.position.x < 0 && w.position.z >= -0.5) {
            horizStuds.push({...e, faceDir: 'rear'});
          } else if (Math.abs(w.normal.z) > 0.90 && w.position.z >= 6.0 && w.normal.z * w.position.z > 0) {
            horizStuds.push({...e, faceDir: 'side'});
          }
        }
      }
    }
    if (!horizStuds.length) break;

    const candsMoves: LegalMove[] = [];
    const seenSigs = new Set<string>();
    const tag = `v3-snot-${sk}`;

    outerSnot:
    for (const hs of horizStuds.slice(0, 28)) {
      const pidList = hs.faceDir === 'front' ? frontCands : (hs.faceDir === 'rear' ? rearCands : sideCands);
      for (const pid of pidList) {
        const pIdx = partToIdx.get(pid);
        if (pIdx === undefined) continue;
        const partPorts = portsForPart(pid);
        const studHoles = partPorts.filter(sp => sp.kind === 'stud-hole');
        if (!studHoles.length) continue;
        for (const sp of studHoles.slice(0, 2)) {
          for (const tw of [0, 90, 180, 270]) {
            let solved: {position: Vec3; rotation: Vec3};
            try { solved = solveMate(sp, hs.port, hs.inst, tw); } catch { continue; }
            const pS = solved.position, rS = solved.rotation;
            const R = rotMat3(rS);
            if (Math.abs(R[4]) > 0.25) continue;
            const [rIdx, rErr] = nearestCubeRotIdx(R, cubeRots);
            if (rErr > 0.15) continue;
            const ix = Math.max(0, Math.min(GRID_X_SIZE - 1, Math.round(pS[0] / STEP_X_MM) + CENTER_IX));
            const iy = Math.max(0, Math.min(GRID_Y_SIZE - 1, Math.round(pS[1] / STEP_Y_MM)));
            const iz = Math.max(0, Math.min(GRID_Z_SIZE - 1, Math.round(pS[2] / STEP_Z_MM) + CENTER_IZ));
            const sig = `${pIdx},${rIdx},${iy},${ix},${iz}`;
            if (seenSigs.has(sig)) continue;

            const colHex = v3RoleColor(pid, 4, pS, carHalfX, primaryHex, accentHex, hs.faceDir);
            const candInst: PartInstance = {id: `${tag}-p`, partId: pid, position: pS, rotation: rS, color: colHex, visible: true};
            const obb = collSnap.worldOuter(candInst);
            const extX = obb.maxX - obb.minX, extY = obb.maxY - obb.minY, extZ = obb.maxZ - obb.minZ;
            const isStrip = pid === '3069b' || pid === '2412b' || pid === '2431' || pid === '63864' || pid === '6636';
            if ((hs.faceDir === 'front' || hs.faceDir === 'rear') && isStrip && extZ <= extY) continue;
            if (hs.faceDir === 'side' && isStrip && extX < extY) continue;
            if (
              obb.minX < -carHalfX - 10 || obb.maxX > carHalfX + 10 ||
              obb.minZ < -carHalfZ - 8 || obb.maxZ > carHalfZ + 8 ||
              obb.minY < 2.0
            ) continue;

            const pm: Mate = {id: `${tag}-m0`, a: {instanceId: candInst.id, portId: sp.id}, b: {instanceId: hs.inst.id, portId: hs.port.id}};
            const extra = fastSecondaryMatesSpatial(candInst, partPorts, pm, freePortGrid, usedGroups, tag);
            const nSupp = 1 + extra.length;
            const matedIds = new Set([pm.b.instanceId, ...extra.map(m => m.b.instanceId)]);
            if (collSnap.collidesWithNew(candInst, matedIds, [], 0.08)) continue;

            let mirInst: PartInstance | null = null;
            let mirMates: Mate[] | null = null;
            const boxes: [Vec3, Vec3][] = [[[obb.minX, obb.minY, obb.minZ], [obb.maxX, obb.maxY, obb.maxZ]]];
            let isMir = 0;

            if (Math.abs(pS[2]) >= 2.0) {
              const expMirPts = partPorts.map(pp => {
                const p = portWorld(pp, candInst).position;
                return new Vector3(p.x, p.y, -p.z);
              });
              const expWn = new Vector3(hs.wn.x, hs.wn.y, -hs.wn.z);
              const mcx = Math.round(hs.wp.x / 4.0), mcy = Math.round(hs.wp.y / 3.2), mcz = Math.round(-hs.wp.z / 4.0);
              const candM: PortCellEntry[] = [];
              for (let dx = -1; dx <= 1; dx++)
                for (let dy = -1; dy <= 1; dy++)
                  for (let dz = -1; dz <= 1; dz++) {
                    const b = horizGrid.get(cellKey(mcx + dx, mcy + dy, mcz + dz));
                    if (b) candM.push(...b);
                  }
              const usedAp = new Set(usedGroups);
              usedAp.add(hs.inst.id + '|' + hs.port.group);
              for (const em of extra) {
                const ebi = byId.get(em.b.instanceId);
                if (ebi) {
                  const epb = portsForPart(ebi.partId).find(p => p.id === em.b.portId);
                  if (epb) usedAp.add(ebi.id + '|' + epb.group);
                }
              }
              let foundM = false;
              for (const me of candM) {
                if (foundM) break;
                if (usedAp.has(me.inst.id + '|' + me.port.group)) continue;
                if (Math.abs(me.wp.x - hs.wp.x) > 1.0 || Math.abs(me.wp.y - hs.wp.y) > 1.0 || Math.abs(me.wp.z + hs.wp.z) > 1.0) continue;
                if (me.wn.dot(expWn) < 0.90) continue;
                for (const msp of studHoles) {
                  if (foundM) break;
                  for (const mtw of [0, 90, 180, 270]) {
                    let ms: {position: Vec3; rotation: Vec3};
                    try { ms = solveMate(msp, me.port, me.inst, mtw); } catch { continue; }
                    if (Math.hypot(ms.position[0] - pS[0], ms.position[1] - pS[1], ms.position[2] + pS[2]) > 2.0) continue;
                    const mi: PartInstance = {id: `${tag}-pm`, partId: pid, position: ms.position, rotation: ms.rotation, color: colHex, visible: true};
                    let allMatch = true;
                    for (const pp of partPorts) {
                      const q = portWorld(pp, mi).position;
                      let bestD = 1e9;
                      for (const ep of expMirPts) { const d = q.distanceTo(ep); if (d < bestD) bestD = d; }
                      if (bestD > 0.85) { allMatch = false; break; }
                    }
                    if (!allMatch) continue;
                    const mm0: Mate = {id: `${tag}-mm0`, a: {instanceId: mi.id, portId: msp.id}, b: {instanceId: me.inst.id, portId: me.port.id}};
                    const mex = fastSecondaryMatesSpatial(mi, partPorts, mm0, freePortGrid, usedAp, `${tag}m`);
                    const mIds = new Set([mm0.b.instanceId, ...mex.map(m => m.b.instanceId)]);
                    if (collSnap.collidesWithNew(mi, mIds, [candInst], 0.08)) continue;
                    mirInst = mi;
                    mirMates = [mm0, ...mex];
                    const mObb = collSnap.worldOuter(mi);
                    boxes.push([[mObb.minX, mObb.minY, mObb.minZ], [mObb.maxX, mObb.maxY, mObb.maxZ]]);
                    isMir = 1;
                    foundM = true;
                    break;
                  }
                }
              }
              if (!foundM) continue;
            }

            const gfeat = computeCandGeomFeatures(
              pIdx, rIdx, iy, ix, iz, isMir, geomTable, curTopH, tgtTopH, curSideW, tgtSideW, sidewaysFlags,
            );
            seenSigs.add(sig);
            candsMoves.push({
              partIdx: pIdx, rotIdx: rIdx, iy, ix, iz, phaseId: 4, isMir,
              inst: candInst, mates: [pm, ...extra], mirrorInst: mirInst, mirrorMates: mirMates,
              nSupport: nSupp, geomFeat: gfeat, seamStep: 0.0, boxes,
            });
            if (candsMoves.length >= 48) break outerSnot;
          }
        }
      }
    }

    if (!candsMoves.length) break;
    const neuralS = await scoreMovesONNX(
      backend, specVec, 4, curTopH, tgtTopH, curSideW, tgtSideW, histToks, meta.maxHistLen, candsMoves,
    );
    const ranked = Array.from({length: candsMoves.length}, (_, i) => i).sort((a, b) => {
      const pidA = vocab[candsMoves[a].partIdx], pidB = vocab[candsMoves[b].partIdx];
      const sA = neuralS[a] + 1.5 * candsMoves[a].nSupport + (pidA === '2412b' || pidA === '3069b' || pidA === '2431' || pidA === '63864' ? 0.8 : 0);
      const sB = neuralS[b] + 1.5 * candsMoves[b].nSupport + (pidB === '2412b' || pidB === '3069b' || pidB === '2431' || pidB === '63864' ? 0.8 : 0);
      return sB - sA;
    });

    let committed = false;
    for (const ci of ranked.slice(0, 10)) {
      const mv = candsMoves[ci];
      const trialI = mv.mirrorInst ? [...insts, mv.inst, mv.mirrorInst] : [...insts, mv.inst];
      const trialC = mv.mirrorMates ? [...conns, ...mv.mates, ...mv.mirrorMates] : [...conns, ...mv.mates];
      if (trialI.length > 240 || trialC.length > 960) continue;
      const trialDoc = makeDoc(titleBase, trialI, trialC);
      if (inspectInterfaces(trialDoc).length > 0) continue;
      if (backend.checkIncremental) {
        const changed = mv.mirrorInst ? [mv.inst.id, mv.mirrorInst.id] : [mv.inst.id];
        if (!await backend.checkIncremental(trialDoc, changed)) continue;
      }
      insts = trialI;
      conns = trialC;
      snotCladded += mv.mirrorInst ? 2 : 1;
      for (const [b0, b1] of mv.boxes) updateMvMapsInplace(curTopH, curSideW, b0, b1);
      histToks.push([mv.partIdx, mv.rotIdx, mv.iy, mv.ix, mv.iz, 4, mv.isMir]);
      committed = true;
      break;
    }
    if (!committed) break;
  }

  backend.onProgress?.('清理冗余零件与最终校验…', 97, insts.length);
  const pruned = pruneRedundantLeaves(insts, conns, seedIds, meta.partBoxes);
  insts = pruned.insts;
  conns = pruned.conns;

  const doc = makeDoc(titleBase, insts, conns);
  if (backend.checkFull) {
    const ok = await backend.checkFull(doc);
    if (!ok) {
      throw Error('整车最终网格校验未通过，请重试换一个随机种子');
    }
  }

  const [delTh, delSw] = rasterizeMapsFromInsts(insts, meta.partBoxes);
  let topErrSum = 0, sideErrSum = 0;
  for (let i = 0; i < delTh.length; i++) {
    topErrSum += Math.abs(delTh[i] - tgtTopH[i]);
    sideErrSum += Math.abs(delSw[i] - tgtSideW[i]);
  }
  const topMaeMm = (topErrSum / delTh.length) * 80.0;
  const sideMaeMm = (sideErrSum / delSw.length) * 48.0;

  backend.onProgress?.('生成完成', 100, insts.length);
  return {
    doc,
    primaryColor: primaryHex,
    accentColor: accentHex,
    stats: {
      partCount: insts.length,
      uniqueParts: new Set(insts.map(i => i.partId)).size,
      mateCount: conns.length,
      snotCladded,
      prunedRedundant: pruned.removed,
      topMaeMm: Math.round(topMaeMm * 100) / 100,
      sideMaeMm: Math.round(sideMaeMm * 100) / 100,
      seconds: Math.round(((performance.now() - t0) / 1000) * 10) / 10,
    },
  };
}
