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
  '3068bp81','3068bp87','44126','4150p01','50943','43712','98281',
]);
const SEAT_PARTS = new Set(['4079']);
const STEERING_PARTS = new Set(['3829c01']);
const INTERIOR_PARTS = new Set(['4079', '3829c01']);
const LONGITUDINAL_CURVED = new Set(['11477','15068','93606','50950','93273','54200','85984','3040b','3039','44126']);

const COLOR_WORDS: readonly [string,string][] = [
  ['珊瑚','#e87a5a'],['coral','#e87a5a'],
  ['橙','#e85d19'],['橘','#e85d19'],['orange','#e85d19'],
  ['红','#c82428'],['red','#c82428'],
  ['黄','#e8a317'],['金','#d4a017'],['yellow','#e8a317'],
  ['青','#287c78'],['蒂芙尼','#287c78'],['teal','#287c78'],
  ['深蓝','#173352'],['海蓝','#173352'],['navy','#173352'],
  ['蓝','#2563a8'],['blue','#2563a8'],
  ['米','#e5d5b5'],['沙','#d8c29d'],['tan','#d8c29d'],
  ['白','#f2f4f7'],['white','#f2f4f7'],
  ['黑','#22262e'],['black','#22262e'],
  ['绿','#2d8a5b'],['green','#2d8a5b'],
  ['紫','#7a49a5'],['purple','#7a49a5'],
  ['粉','#e66ca0'],['pink','#e66ca0'],
  ['银','#9ba3ae'],['灰','#707885'],['silver','#9ba3ae'],
];

const FREE_PALETTES: readonly [string, string][] = [
  ['#c82428', '#f2f4f7'], // Rosso Corsa Red + White
  ['#e85d19', '#22262e'], // Papaya Orange + Stealth Black
  ['#2563a8', '#f2f4f7'], // Classic Racing Blue + White
  ['#2d8a5b', '#e5d5b5'], // British Racing Green + Tan
  ['#e8a317', '#22262e'], // Canary Yellow + Black
  ['#f2f4f7', '#c82428'], // Pearl White + Racing Red
  ['#287c78', '#e5d5b5'], // Teal + Sand
  ['#22262e', '#e85d19'], // Stealth Black + Orange
  ['#e87a5a', '#5c1b29'], // Coral + Burgundy
  ['#7a49a5', '#f2f4f7'], // Metallic Purple + White
];

export type Creator1Preset = 'free' | 'gt' | 'rally' | 'spyder' | 'coupe6';

export type Creator1Request = {
  prompt: string;
  preset?: Creator1Preset;
  width?: 'auto' | 6 | 8;
  seed?: number;
  imageColor?: string;
  minParts?: number;
  maxParts?: number;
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

export type MinedSnotMotifChild = {
  part_id: string;
  rel_rot_idx: number;
  rel_pos_mm: [number, number, number];
};

export type MinedSnotMotif = {
  host_part: string;
  children: MinedSnotMotifChild[];
  example_car?: string;
  count: number;
};

export type Creator1Meta = {
  version: string;
  params: string;
  styleDim?: number;
  styleBankMu?: number[][];
  styleBankSpecs?: number[][];
  vocab: string[];
  maxHistLen: number;
  motifs?: MinedSnotMotif[];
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
  runPlanner: (specVec: Float32Array, styleZ: Float32Array) => Promise<{topH: Float32Array; sideW: Float32Array}>;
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
  let a = Math.imul((seed >>> 0) ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randNormal(rng: () => number): number {
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

function sampleStyleZ(
  rng: () => number,
  specVec: Float32Array,
  styleDim: number,
  bankMu?: number[][],
  bankSpecs?: number[][],
  freeMode = false,
): Float32Array {
  const z = new Float32Array(styleDim);
  if (bankMu && bankMu.length >= 2 && bankSpecs && bankSpecs.length === bankMu.length) {
    const want8w = specVec[0] >= 0.82;
    const wantOpen = specVec[6] > 0.5;
    let pool: number[] = [];
    for (let i = 0; i < bankSpecs.length; i++) {
      const sp = bankSpecs[i];
      const is8 = sp[0] >= 0.82;
      const isOp = sp[6] > 0.5;
      // Match standard 4-wheel wheelbase & length so specialty dragsters/6-wheelers don't distort standard GT/Spyder hulls
      const wbOk = Math.abs(sp[3] - specVec[3]) <= 0.14 && sp[0] <= 0.98;
      if (is8 === want8w && wbOk && (wantOpen || freeMode ? true : !isOp)) pool.push(i);
    }
    if (pool.length < 3) pool = bankMu.map((_, i) => i);
    const idxA = pool[Math.floor(rng() * pool.length)];
    let idxB = pool[Math.floor(rng() * pool.length)];
    if (pool.length > 1 && idxB === idxA) idxB = pool[(pool.indexOf(idxA) + 1 + Math.floor(rng() * (pool.length - 1))) % pool.length];
    const alpha = 0.25 + 0.50 * rng();
    const a = bankMu[idxA], b = bankMu[idxB];
    const noiseScale = freeMode ? 0.55 : 0.45;
    for (let d = 0; d < styleDim; d++) {
      z[d] = alpha * a[d] + (1 - alpha) * b[d] + noiseScale * randNormal(rng);
    }
    return z;
  }
  for (let d = 0; d < styleDim; d++) z[d] = 0.9 * randNormal(rng);
  return z;
}

function reorderWithTempSample(
  ranked: number[],
  scores: Float32Array | number[],
  rng: () => number,
  temp: number,
  topK: number,
): void {
  if (temp <= 0.03 || ranked.length <= 1) return;
  const maxS = scores[ranked[0]];
  const tk = Math.min(topK, ranked.length);
  const probs: number[] = [];
  let sumP = 0;
  for (let k = 0; k < tk; k++) {
    const gap = scores[ranked[k]] - maxS;
    const p = gap < -3.5 ? 0 : Math.exp(gap / temp);
    probs.push(p);
    sumP += p;
  }
  if (sumP <= 0) return;
  let u = rng() * sumP;
  let pickPos = 0;
  for (let k = 0; k < tk; k++) {
    u -= probs[k];
    if (u <= 0) { pickPos = k; break; }
  }
  if (pickPos > 0) {
    const [chosen] = ranked.splice(pickPos, 1);
    ranked.unshift(chosen);
  }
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

export function parseCreator1Prompt(req: Creator1Request, rng?: () => number) {
  const text = (req.prompt ?? '').trim();
  const low = text.toLowerCase();
  const preset: Creator1Preset = req.preset ?? 'gt';
  const isFree = preset === 'free';
  const rand = rng ?? mulberry32((req.seed ?? 300) ^ 0x51a7c3);

  // 1. Width keyword encoding (prompt > explicit width selector > free seed roll > preset default)
  let chassisMode: 'low8_sc' | 'low6_sc';
  if (/6\s*格|6w|6-?stud|紧凑|保时捷|911/.test(low)) {
    chassisMode = 'low6_sc';
  } else if (/8\s*格|8w|8-?stud|宽体/.test(low)) {
    chassisMode = 'low8_sc';
  } else if (req.width === 6) {
    chassisMode = 'low6_sc';
  } else if (req.width === 8) {
    chassisMode = 'low8_sc';
  } else if (isFree || req.width === 'auto') {
    chassisMode = rand() < 0.72 ? 'low8_sc' : 'low6_sc';
  } else {
    chassisMode = preset === 'coupe6' ? 'low6_sc' : 'low8_sc';
  }

  // 2. Body architecture keyword encoding (explicit keywords override; unspecified dims in free mode roll from seed!)
  const explicitOpen = /敞篷|无顶|spyder|roadster|cabrio|barchetta/.test(low);
  const explicitClosed = /硬顶|闭顶|封闭|coupe/.test(low);
  const openTop = explicitOpen ? true : (explicitClosed ? false : (isFree ? rand() < 0.25 : preset === 'spyder'));

  const explicitRally = /拉力|rally|越野|达喀尔/.test(low);
  const isRally = explicitRally ? true : (isFree ? (!openTop && rand() < 0.22) : preset === 'rally');

  const explicitTall = /高顶|suv|皮卡|货车|肌肉|muscle/.test(low);
  const explicitLow = /低趴|超跑|gt|f1|赛用|流线/.test(low);
  const isTall = explicitTall ? true : (explicitLow ? false : isRally);

  const explicitNoWing = /无尾翼|不要尾翼|no wing/.test(low);
  const explicitWing = /尾翼|大尾翼|gt|赛车|超跑|wing|spoiler|lm/.test(low);
  const hasWing = explicitNoWing ? false : (
    explicitWing ? !openTop : (isFree ? (!openTop && rand() < 0.55) : (!openTop && (preset === 'gt' || preset === 'rally')))
  );

  // 3. Canopy preference keyword encoding
  let preferredCanopies: string[];
  if (/气泡|全玻璃|泡泡|bubble/.test(low) && chassisMode === 'low8_sc') {
    preferredCanopies = ['41751', '4176', '62360', '3823'];
  } else if (/斜风挡|拉力风挡/.test(low)) {
    preferredCanopies = ['92583', '4176', '3823'];
  } else if (/低风挡|小风挡/.test(low) || openTop) {
    preferredCanopies = ['3823'];
  } else if (isFree) {
    const pool = chassisMode === 'low8_sc'
      ? ['41751', '4176', '62360', '92583', '3823']
      : ['3823', '4176', '62360', '92583'];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    preferredCanopies = pool;
  } else if (isRally) {
    preferredCanopies = ['92583', '4176', '3823'];
  } else if (chassisMode === 'low6_sc') {
    preferredCanopies = ['3823', '4176', '62360'];
  } else {
    preferredCanopies = ['41751', '4176', '62360', '3823'];
  }

  // 4. Detail/smoothness keyword bias
  const detailBias = /精细|丰富|赛化|复杂|细节/.test(low) ? 1 : (/简约|极简|轻巧|简洁/.test(low) ? -1 : 0);

  // 5. Color keyword encoding (ordered by position in prompt; free mode draws from curated Speed Champions palettes!)
  const colorHits: [number, string][] = [];
  for (const [kw, hx] of COLOR_WORDS) {
    const pos = low.indexOf(kw);
    if (pos >= 0) colorHits.push([pos, hx]);
  }
  colorHits.sort((a, b) => a[0] - b[0]);
  const foundColors: string[] = [];
  for (const [, hx] of colorHits) {
    if (!foundColors.includes(hx)) foundColors.push(hx);
  }
  let primaryHex: string;
  let accentHex: string;
  if (foundColors.length > 0) {
    primaryHex = foundColors[0];
    accentHex = foundColors[1] ?? (primaryHex === '#f2f4f7' ? '#22262e' : '#f2f4f7');
  } else if (req.imageColor && /^#[0-9a-fA-F]{6}$/.test(req.imageColor)) {
    primaryHex = req.imageColor.toLowerCase();
    accentHex = '#f2f4f7';
  } else if (isFree) {
    [primaryHex, accentHex] = FREE_PALETTES[Math.floor(rand() * FREE_PALETTES.length)];
  } else {
    const defaults: Record<Exclude<Creator1Preset, 'free'>, [string, string]> = {
      gt: ['#e85d19', '#f2f4f7'],
      rally: ['#f2f4f7', '#e87e17'],
      spyder: ['#e87a5a', '#5c1b29'],
      coupe6: ['#2563a8', '#f2f4f7'],
    };
    [primaryHex, accentHex] = defaults[preset] ?? defaults.gt;
  }

  // 6. Part count range (explicit UI range > inline prompt range like "120-200件" > auto)
  let rawMin = typeof req.minParts === 'number' && Number.isFinite(req.minParts) && req.minParts > 0 ? Math.round(req.minParts) : undefined;
  let rawMax = typeof req.maxParts === 'number' && Number.isFinite(req.maxParts) && req.maxParts > 0 ? Math.round(req.maxParts) : undefined;
  if (rawMin === undefined && rawMax === undefined) {
    const rangeM = low.match(/(\d{2,3})\s*[-~～到至]\s*(\d{2,3})\s*件?/);
    if (rangeM) {
      rawMin = Number(rangeM[1]);
      rawMax = Number(rangeM[2]);
    } else {
      const singleM = low.match(/(\d{2,3})\s*件/);
      if (singleM) {
        const v = Number(singleM[1]);
        rawMin = Math.max(70, v - 15);
        rawMax = Math.min(310, v + 15);
      }
    }
  }
  if (rawMin !== undefined && rawMax !== undefined && rawMin > rawMax) {
    [rawMin, rawMax] = [rawMax, rawMin];
  }
  const hardMaxParts = rawMax !== undefined ? Math.max(75, Math.min(310, rawMax)) : 310;
  const targetMinParts = rawMin !== undefined ? Math.max(60, Math.min(hardMaxParts, rawMin)) : 0;

  const is8w = chassisMode === 'low8_sc';
  const heightNorm = openTop ? 0.52 : (isTall ? 0.76 : (isRally ? 0.72 : (isFree ? 0.62 + 0.10 * rand() : 0.66)));
  const smoothTarget = Math.max(0.28, Math.min(0.46, 0.36 + 0.04 * detailBias));
  const snotTarget = Math.max(0.50, Math.min(0.95, 0.74 + 0.12 * detailBias));
  const specVec = new Float32Array([
    is8w ? 0.85 : 0.78,
    is8w ? 0.76 : 0.58,
    heightNorm,
    is8w ? 0.75 : 0.625,
    is8w ? 0.95 : 0.70,
    openTop ? 0.0 : 1.0,
    openTop ? 1.0 : 0.0,
    hasWing ? 1.0 : 0.0,
    smoothTarget,
    snotTarget,
    0.0,
    isTall ? 0.58 : 0.52,
  ]);

  const titleBase = isFree ? 'Creator 1 自由设计'
    : preset === 'rally' ? 'Creator 1 拉力车'
    : preset === 'spyder' ? 'Creator 1 敞篷跑车'
    : preset === 'coupe6' ? 'Creator 1 6格复古跑车'
    : 'Creator 1 GT 超跑';

  return {
    chassisMode, primaryHex, accentHex, preferredCanopies, openTop, hasWing,
    isFree, detailBias, targetMinParts, hardMaxParts, specVec, titleBase,
  };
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
  if (STEERING_PARTS.has(pid)) return '#1c2026';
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
    return y <= 17.5 ? accentHex : primaryHex;
  }
  if (pid === '3068bp81' || pid === '3068bp87') return '#f2f4f7';
  if (pid === '2412b') return '#2a2f38';
  if (phaseId === 1 && y <= 14.5 && Math.abs(z) >= 18.0) return '#1b1f24';
  if (x <= -carHalfX + 28.0 && y >= 40.0) return '#1b1f24';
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
  canopyBox: [Vec3, Vec3] | null;
  canopyIsBubble: boolean;
  openTop: boolean;
  beltlineY: number;
  chassisYMm: number;
  snotHostMode: boolean;
  canopyOnly: boolean;
  interiorMode?: boolean;
  wingMode?: 'pylon' | 'deck' | 'blade' | null;
  fineDensity?: boolean;
  maxCandidates: number;
}): LegalMove[] {
  const {
    stepTag, phaseId, candPartIndices, vocab, cubeRots, sidewaysFlags, geomTable, partBoxes,
    insts, conns, boxLo, boxHi, carHalfX, carHalfZ, wheelXAbs, primaryHex, accentHex,
    curTopH, tgtTopH, curSideW, tgtSideW, cockpitXRange, cockpitHalfZ, cockpitYRange,
    canopyBox, canopyIsBubble, openTop, beltlineY, chassisYMm,
    snotHostMode, canopyOnly, interiorMode, wingMode, fineDensity, maxCandidates,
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

  let maxAnchors = fineDensity ? 88 : 44;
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
    maxAnchors = fineDensity ? 84 : 48;
  } else if (phaseId === 3) {
    // Include BOTH roof/deck AND lower front-hood/nose exposed studs so the hood is never left unskinned!
    anchorStuds.sort((a, b) =>
      (b.wp.x - a.wp.x) ||
      (Math.round(b.wp.y * 10) - Math.round(a.wp.y * 10)) ||
      (Math.abs(a.wp.z) - Math.abs(b.wp.z)),
    );
    maxAnchors = fineDensity ? 180 : 128;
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
    const isSteer = STEERING_PARTS.has(pid);
    const isInterior = INTERIOR_PARTS.has(pid);
    const isSnotHost = SNOT_HOST_PARTS.has(pid);

    let probeHoles: ConnectionPort[];
    if (isCanopy || canopyOnly || isInterior || wingMode) {
      probeHoles = studHoles;
    } else if (phaseId === 2) {
      // Roof bridge plates need edge/corner holes so they snap cleanly onto 2-stud windshields (92583/3823) & rear C-pillars!
      const stride = Math.max(1, Math.floor(studHoles.length / 8));
      probeHoles = studHoles.filter((_, idx) => idx % stride === 0).slice(0, 8);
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
            // All 6 LDraw front windshields (41751/62360/4176/3823/92583/2437) slope forward (+X) at rotY=+90 deg (R[0,2] >= 0.90)!
            if (R[2] < 0.90) continue;
            const minCx = pid === '41751' ? -34.0 : -16.0;
            if (pS[0] < minCx || pS[0] > wheelXAbs - 8.0) continue;
          }
          if (isSeat) {
            if (R[2] < 0.90) continue; // Face forward (+X) matching Vista50/Cars50 canonical [0, 90, 0]
            // Position seats close behind the windshield (1-2 studs gap for steering wheel & driver legroom!)
            const maxSeatX = canopyBox ? canopyBox[0][0] - 6.0 : cockpitXRange[1] - 8.0;
            const minSeatX = canopyBox ? Math.max(cockpitXRange[0] - 4.0, canopyBox[0][0] - 26.0) : cockpitXRange[0];
            if (pS[0] < minSeatX || pS[0] > maxSeatX) continue;
            if (pS[1] > chassisYMm + 13.5) continue; // Keep seats low on the cabin floor!
            if (Math.abs(pS[2]) > cockpitHalfZ + 1.0) continue;
            // Exact 2 side-by-side seats in 8w, exact 1 centered seat in 6w!
            if (carHalfZ >= 30.0 && Math.abs(pS[2]) < 4.0) continue;
            if (carHalfZ < 30.0 && Math.abs(pS[2]) > 1.5) continue;
          }
          if (isSteer) {
            if (R[2] < 0.90) continue; // Face driver (-X) matching Vista50 canonical [0, 90, 0]
            const maxSteerX = canopyBox ? canopyBox[0][0] + 4.0 : Math.min(12.0, cockpitXRange[1] - 4.0);
            const minSteerX = canopyBox ? Math.max(cockpitXRange[0] + 4.0, canopyBox[0][0] - 14.0) : cockpitXRange[0] + 4.0;
            if (pS[0] < minSteerX || pS[0] > maxSteerX) continue;
            if (pS[1] > chassisYMm + 13.5) continue;
            if (pS[2] < -0.5 || pS[2] > cockpitHalfZ + 1.0) continue;
          }
          if (wingMode === 'pylon') {
            if (pS[0] > -wheelXAbs - 6.0 || pS[2] < 6.0 || pS[2] > carHalfZ - 4.0) continue;
          }
          if (wingMode === 'deck' || wingMode === 'blade') {
            if (Math.abs(pS[2]) > 1.5 || pS[0] > -wheelXAbs - 4.0) continue;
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

          const colHex = (wingMode ? '#1b1f24' : v3RoleColor(pid, phaseId, pS, carHalfX, primaryHex, accentHex));
          const candInst: PartInstance = {id: `${stepTag}-p`, partId: pid, position: pS, rotation: rS, color: colHex, visible: true};
          const obb = collSnap.worldOuter(candInst);
          if (
            obb.minX < -carHalfX - 2 || obb.maxX > carHalfX + 2 ||
            obb.minZ < -carHalfZ - 2 || obb.maxZ > carHalfZ + 2 ||
            obb.minX < boxLo[0] - 8 || obb.maxX > boxHi[0] + 8 ||
            obb.maxY > boxHi[1] + 5
          ) continue;

          if (wingMode === 'deck' || wingMode === 'blade') {
            const extX = obb.maxX - obb.minX, extZ = obb.maxZ - obb.minZ;
            if (extZ <= extX + 8.0) continue; // Wing blade/deck must span laterally across the car!
          }
          if (isCanopy) {
            const extX = obb.maxX - obb.minX, extZ = obb.maxZ - obb.minZ;
            if ((pid === '4176' || pid === '3823' || pid === '92583') && extZ <= extX) continue;
            if (obb.minY < boxLo[1] - 1.0) continue;
          }
          if (LONGITUDINAL_CURVED.has(pid)) {
            const extX = obb.maxX - obb.minX, extZ = obb.maxZ - obb.minZ;
            if (Math.abs(extX - extZ) > 2.0 && extZ > extX) continue;
            // Anti-shingle guard: never stack curved slopes on high flat roof!
            if (obb.minY >= beltlineY + 11.0 && Math.abs(0.5 * (obb.minX + obb.maxX)) < wheelXAbs - 10.0) continue;
          }
          // Pre-canopy front hood & nose structural sub-deck discipline:
          // Keep structural plates 1-2 plates lower than the final sightline ceiling so smooth curved slopes
          // (11477/15068) and front SNOT headlight/grille brackets always fit cleanly!
          if (!isCanopy && !isInterior && !wingMode && !canopyBox) {
            const cxMid = 0.5 * (obb.minX + obb.maxX);
            const czMid = 0.5 * (obb.minZ + obb.maxZ);
            if (cxMid >= 56.0 && obb.maxY > (snotHostMode ? 29.5 : 25.8)) continue;
            if (cxMid >= 28.0 && Math.abs(czMid) <= 22.0) {
              const subDeckCap = (snotHostMode ? 29.5 : 26.0) - 0.06 * Math.max(0, cxMid - 28.0);
              if (obb.maxY > subDeckCap) continue;
            }
            if (cxMid < 4.0 && obb.maxY > beltlineY - 2.0) continue;
          }
          // HARD Forward Windshield Sightline Cone & Open-Top Spyder Clearance Guard!
          // Leaves 6.4mm skinning headroom for sleek curved hood/nose cladding while guaranteeing >= 9.6-16mm clear glass!
          if (!isCanopy && !isInterior && !wingMode && canopyBox) {
            const [cLo, cHi] = canopyBox;
            const cxMid = 0.5 * (obb.minX + obb.maxX);
            const czMid = 0.5 * (obb.minZ + obb.maxZ);
            const overlapsCanopyZ = obb.minZ < cHi[2] + 1.5 && obb.maxZ > cLo[2] - 1.5;
            const isRoofBridgeBehind = phaseId === 2 && obb.minY >= cHi[1] - 2.0 && obb.maxX <= cLo[0] + 10.0;
            const glassH = cHi[1] - cLo[1];
            const minClearGlass = glassH >= 16.0 ? 11.2 : 8.4;
            const glassBaseCap = Math.min(cLo[1] + 7.2, cHi[1] - minClearGlass);
            // 0) Front nose ahead of front axle stays sleek & sculpted (allows curved nose slopes up to ~29-31mm)
            if (cxMid >= 56.0 && obb.maxY > Math.min(31.5, cHi[1] - minClearGlass)) continue;
            // 1) Full forward sightline cone from windshield front all the way to the tip of the nose (+carHalfX)
            if (obb.maxX > cLo[0] + 2.0 && overlapsCanopyZ && !isRoofBridgeBehind) {
              const dxFwd = Math.max(0, cxMid - cHi[0]);
              const sightlineMaxY = Math.max(chassisYMm + 16.0, glassBaseCap - 0.08 * dxFwd);
              if (obb.maxY > sightlineMaxY) continue;
            }
            // 2) Bubble canopy (41751) already forms the sleek roof -> never cap opaque bricks on top of glass!
            if (
              canopyIsBubble &&
              obb.maxX > cLo[0] + 2.0 && obb.minX < cHi[0] - 2.0 &&
              overlapsCanopyZ &&
              obb.maxY > cLo[1] + 2.0
            ) {
              continue;
            }
            // 3) Open-top Spyder: keep cockpit behind windscreen completely open to the sky!
            if (
              openTop &&
              cxMid >= cLo[0] - 26.0 && cxMid <= cHi[0] + 2.0 &&
              Math.abs(czMid) <= cockpitHalfZ + 1.5 &&
              obb.maxY > cockpitYRange[0] + 2.0
            ) {
              continue;
            }
          }
          // STRICT 3D AABB Hollow Cockpit Cabin Guard (ALL phases including roof_bridge & skin!):
          // Guarantees an empty, sittable driver cabin above the chassis floor up to the thin roof lid!
          if (!isCanopy && !isInterior && !wingMode) {
            const cabMinX = canopyBox
              ? Math.max(-wheelXAbs + 14.0, canopyBox[0][0] - 28.0)
              : cockpitXRange[0];
            const cabMaxX = canopyBox
              ? canopyBox[0][0] + 1.0
              : cockpitXRange[1];
            const cabHalfZ = carHalfZ >= 30.0 ? 15.5 : 9.5;
            const cabMinY = chassisYMm + 3.4; // Chassis floor plate stays exposed for seats & steering wheel!
            const cabMaxY = openTop
              ? beltlineY + 42.0
              : (canopyBox ? canopyBox[1][1] - 2.2 : beltlineY + 24.0);
            const overlapsCabX = obb.maxX > cabMinX + 1.0 && obb.minX < cabMaxX - 1.0;
            const overlapsCabZ = obb.maxZ > -cabHalfZ + 0.8 && obb.minZ < cabHalfZ - 0.8;
            const overlapsCabY = obb.maxY > cabMinY + 0.6 && obb.minY < cabMaxY - 0.6;
            if (overlapsCabX && overlapsCabZ && overlapsCabY) continue;
          }

          const pm: Mate = {id: `${stepTag}-m0`, a: {instanceId: candInst.id, portId: sp.id}, b: {instanceId: anc.inst.id, portId: anc.port.id}};
          const extra = fastSecondaryMatesSpatial(candInst, partPorts, pm, freePortGrid, usedGroups, stepTag);
          const nSupp = 1 + extra.length;
          if (studHoles.length >= 2 && nSupp < 2 && !isSnotHost && !isSteer && !wingMode) continue;
          if (wingMode === 'deck' && nSupp < 2) continue;

          const matedIds = new Set([pm.b.instanceId, ...extra.map(m => m.b.instanceId)]);
          if (collSnap.collidesWithNew(candInst, matedIds, [], 0.18)) continue;

          let mirInst: PartInstance | null = null;
          let mirMates: Mate[] | null = null;
          const boxes: [Vec3, Vec3][] = [[[obb.minX, obb.minY, obb.minZ], [obb.maxX, obb.maxY, obb.maxZ]]];
          let isMir = 0;

          if (Math.abs(pS[2]) >= 2.0 && !isSteer) {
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
  minParts = 0,
): {insts: PartInstance[]; conns: Mate[]; removed: number} {
  let curI = [...insts];
  let curC = [...conns];
  const [baseTh, baseSw] = rasterizeMapsFromInsts(curI, partBoxes);
  let removed = 0;
  const byId = new Map(curI.map(x => [x.id, x]));
  const tested = new Set<string>();

  const candidateIds = curI.map(x => x.id).reverse();
  for (const candId of candidateIds) {
    if (minParts > 0 && curI.length <= minParts) break;
    const x = curI.find(u => u.id === candId);
    if (!x) continue;
    if (
      seedIds.has(x.id) || tested.has(x.id) ||
      CANOPY_PARTS.has(x.partId) || INTERIOR_PARTS.has(x.partId) || SNOT_HOST_PARTS.has(x.partId) || SMOOTH_SKIN_PARTS.has(x.partId) ||
      x.id.startsWith('v3-snot-') || x.id.startsWith('v3-motif-') || x.id.startsWith('v3-wing_')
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
  const seed = req.seed ?? 300;
  const rng = mulberry32(seed);
  const opts = parseCreator1Prompt(req, rng);
  const {
    chassisMode, primaryHex, accentHex, preferredCanopies, openTop, hasWing,
    isFree, detailBias, targetMinParts, hardMaxParts, specVec, titleBase,
  } = opts;
  const styleDim = meta.styleDim ?? 12;
  const styleZ = sampleStyleZ(rng, specVec, styleDim, meta.styleBankMu, meta.styleBankSpecs, isFree);

  const vocab = meta.vocab;
  const partToIdx = new Map(vocab.map((p, i) => [p, i]));
  const geomTable = decodeBase64F32(meta.geomTableF32B64);
  const cubeRots = meta.cubeRots;
  const sidewaysFlags = new Float32Array(24);
  for (let i = 0; i < 24; i++) sidewaysFlags[i] = Math.abs(cubeRots[i][4]) < 0.25 ? 1.0 : 0.0;

  backend.onProgress?.('规划 3.2 mm 多视图车身轮廓…', 5, 0);
  const {topH: tgtTopH, sideW: tgtSideW} = await backend.runPlanner(specVec, styleZ);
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

  const cockpitXRange: [number, number] = [-wheelXAbs + 18.0, wheelXAbs - 22.0];
  const cockpitHalfZ = is8w ? 16.0 : 10.0;
  const cockpitYRange: [number, number] = [chassisYMm + 3.4, beltlineY + 24.0];

  const poolOf = (pids: string[]) => pids.map(p => partToIdx.get(p)).filter((v): v is number => v !== undefined);
  const fineDensity = targetMinParts >= 170;
  // In high-part-count mode (>=170), switch to finer modular Speed Champions bricks/tiles (1x2, 1x3, 1x4, 2x2, 1x1)
  // so the exact same sleek silhouette carries rich multi-piece panel lines, vents & SNOT details instead of giant 4x8 slabs!
  const structPool = poolOf(
    fineDensity
      ? ['3022','3023b','3710','3623','3020','3021','3024','3004','3005','3666','3795','3010','87087','4070']
      : ['60479','3034','3031','3035','3020','3021','3022','3023b','3710','3795','3666','3460','3623','3004','3010','3007','3009','3001','3005'],
  );
  const interiorPool = poolOf(['4079','3829c01']);
  const snotHostPool = poolOf(fineDensity ? ['99207','44728','99780','99781','87087','4070'] : ['44728','99207','99780','99781','4070']);
  const canopyPool = poolOf(preferredCanopies);
  const roofPool = poolOf(['3958','3036','3031','3032','3034','3020','3795','3021','3023b','3710']);
  const wingPylonPool = poolOf(['3004','3005','3023b']);
  const wingDeckPool = poolOf(['3034','3460','3795','3666']);
  const wingBladePool = poolOf(['4162','6636','2431']);
  const skinLargePool = poolOf(
    fineDensity
      ? ['11477','3069b','2412b','3070b','98138','54200','2431','3068b','15068','50950','44126','4150p01']
      : ['11477','15068','93606','50950','44126','50943','6636','2431','63864','3068b','3069b','2412b','3068bp87'],
  );
  const skinDetailPool = poolOf(['3070b','98138','3069b','2412b','54200','6141','3068b','2431','11477','15068','4150p01']);
  const skinMicroPool = poolOf(['3070b','98138','54200','6141','2412b','3069b','4150p01']);

  const defaultParts = is8w ? 155 : 108;
  const hasCustomMax = hardMaxParts < 310;
  const targetMid = targetMinParts > 0 && hasCustomMax
    ? 0.5 * (targetMinParts + hardMaxParts)
    : (hasCustomMax ? hardMaxParts : (targetMinParts > 0 ? Math.min(295, targetMinParts + 25) : defaultParts + detailBias * 25));
  const budgetScale = Math.max(0.48, Math.min(1.85, targetMid / defaultParts));
  const stepCap = (base: number, minS = 1) => Math.max(minS, Math.round(base * budgetScale));
  const structPartCap = Math.min(hardMaxParts, Math.max(52, Math.round(hardMaxParts * 0.46)));
  const snotHostCap = Math.min(hardMaxParts, structPartCap + (fineDensity ? 22 : 12));
  const midPartCap = Math.min(hardMaxParts, Math.max(68, Math.round(hardMaxParts * 0.72)));

  type PhaseSpec = {
    name: string; label: string; phaseId: number; pool: number[];
    boxLo: Vec3; boxHi: Vec3; maxSteps: number; partCap: number; snotHostMode: boolean; canopyOnly: boolean;
    interiorMode?: boolean; wingMode?: 'pylon' | 'deck' | 'blade' | null;
    pctRange: [number, number];
  };
  const phases: PhaseSpec[] = [
    {name:'beltline',label:'搭建底盘与连续腰线',phaseId:1,pool:structPool,boxLo:[-carHalfX,chassisYMm-3.2,-carHalfZ],boxHi:[carHalfX,beltlineY+3.5,carHalfZ],maxSteps:stepCap(is8w?26:18,8)+(fineDensity?16:0),partCap:structPartCap,snotHostMode:false,canopyOnly:false,pctRange:[10,28]},
    {name:'snot_hosts',label:'布置侧向 SNOT 支座',phaseId:1,pool:snotHostPool,boxLo:[-carHalfX,chassisYMm-3.2,-carHalfZ],boxHi:[carHalfX,beltlineY+(fineDensity?2.5:1.0),carHalfZ],maxSteps:stepCap(is8w?12:9,4)+(fineDensity?8:0),partCap:snotHostCap,snotHostMode:true,canopyOnly:false,pctRange:[28,36]},
  ];
  // Always install sleek windshield (low 3823 windscreen for open-top Spyder, full canopies for coupe/GT/rally!)
  if (canopyPool.length) {
    phases.push({name:'canopy',label:openTop?'装配敞篷低风挡':'装配座舱玻璃与风挡',phaseId:2,pool:canopyPool,boxLo:[-wheelXAbs+4,chassisYMm+4,-carHalfZ+4],boxHi:[wheelXAbs-4,beltlineY+30,carHalfZ-4],maxSteps:2,partCap:midPartCap,snotHostMode:false,canopyOnly:true,pctRange:[36,42]});
  }
  // Place racing seat(s) & steering wheel AFTER canopy so steering wheel sits strictly INSIDE the cockpit behind the windshield!
  if (interiorPool.length) {
    phases.push({name:'cockpit_interior',label:'装配座舱座椅与方向盘',phaseId:1,pool:interiorPool,boxLo:[cockpitXRange[0]-6,chassisYMm-2,-cockpitHalfZ-4],boxHi:[cockpitXRange[1]+10,beltlineY+8,cockpitHalfZ+4],maxSteps:2,partCap:midPartCap,snotHostMode:false,canopyOnly:false,interiorMode:true,pctRange:[42,46]});
  }
  phases.push({name:'rear_struct',label:'加固后侧围与 C 柱',phaseId:1,pool:structPool,boxLo:[-carHalfX,beltlineY-4,-carHalfZ],boxHi:[-wheelXAbs+24,beltlineY+(openTop?6.5:26.0),carHalfZ],maxSteps:stepCap(is8w?(openTop?5:9):(openTop?4:6),2),partCap:midPartCap,snotHostMode:false,canopyOnly:false,pctRange:[46,52]});
  if (!openTop) {
    phases.push({name:'roof_bridge',label:'桥接薄壁车顶结构',phaseId:2,pool:roofPool,boxLo:[-wheelXAbs+8,beltlineY+10,-carHalfZ+4],boxHi:[wheelXAbs-4,beltlineY+36,carHalfZ-4],maxSteps:is8w?3:2,partCap:midPartCap,snotHostMode:false,canopyOnly:false,pctRange:[52,58]});
  }
  if (hasWing && !openTop && wingPylonPool.length && wingDeckPool.length) {
    phases.push({name:'wing_pylon',label:'安装GT尾翼双立柱',phaseId:1,pool:wingPylonPool,boxLo:[-carHalfX,beltlineY-2,-carHalfZ],boxHi:[-wheelXAbs-6,beltlineY+22,carHalfZ],maxSteps:1,partCap:midPartCap,snotHostMode:false,canopyOnly:false,wingMode:'pylon',pctRange:[58,60]});
    phases.push({name:'wing_deck',label:'搭接GT尾翼主翼面',phaseId:2,pool:wingDeckPool,boxLo:[-carHalfX,beltlineY+4,-carHalfZ],boxHi:[-wheelXAbs-4,beltlineY+28,carHalfZ],maxSteps:1,partCap:midPartCap,snotHostMode:false,canopyOnly:false,wingMode:'deck',pctRange:[60,62]});
    if (wingBladePool.length) {
      phases.push({name:'wing_blade',label:'光板收口GT尾翼',phaseId:3,pool:wingBladePool,boxLo:[-carHalfX,beltlineY+6,-carHalfZ],boxHi:[-wheelXAbs-4,beltlineY+32,carHalfZ],maxSteps:2,partCap:midPartCap,snotHostMode:false,canopyOnly:false,wingMode:'blade',pctRange:[62,64]});
    }
  }
  phases.push({name:'skin_large',label:'贴合平整光板与弧面',phaseId:3,pool:skinLargePool,boxLo:[-carHalfX,chassisYMm+4,-carHalfZ],boxHi:[carHalfX,beltlineY+26,carHalfZ],maxSteps:stepCap(is8w?44:34,12)+(fineDensity?20:0),partCap:hardMaxParts,snotHostMode:false,canopyOnly:false,pctRange:[64,77]});
  phases.push({name:'skin_fine',label:'收口顶面精细光板',phaseId:3,pool:skinDetailPool,boxLo:[-carHalfX,chassisYMm+4,-carHalfZ],boxHi:[carHalfX,beltlineY+26,carHalfZ],maxSteps:stepCap(is8w?24:18,6)+(fineDensity?28:0),partCap:hardMaxParts,snotHostMode:false,canopyOnly:false,pctRange:[77,84]});
  if (fineDensity && skinMicroPool.length) {
    phases.push({name:'skin_micro',label:'精雕细部光板与饰件',phaseId:3,pool:skinMicroPool,boxLo:[-carHalfX,chassisYMm+4,-carHalfZ],boxHi:[carHalfX,beltlineY+26,carHalfZ],maxSteps:32,partCap:hardMaxParts,snotHostMode:false,canopyOnly:false,pctRange:[84,88]});
  }

  let canopyPlacedPid: string | null = null;
  let canopyBox: [Vec3, Vec3] | null = null;
  let seatCount = 0;
  let steerCount = 0;
  let wingPylonPlaced = false;
  let wingDeckPlaced = false;
  let globalT = 0;
  const FLAT_TILE_SET = new Set(['3068b','3069b','3070b','2431','6636','63864','4162','2412b','3068bp87']);

  // Lightweight 1-2 step local backtrack stack for structural phases guarding canopy & roof_bridge!
  type BacktrackSnap = {
    phaseName: string;
    insts: PartInstance[];
    conns: Mate[];
    curTopH: Float32Array;
    curSideW: Float32Array;
    histLen: number;
    seatCount: number;
    steerCount: number;
  };
  const snapStack: BacktrackSnap[] = [];

  for (const ph of phases) {
    // Only 41751 is a full-length integrated-roof bubble canopy; 62360/4176/92583 need a sleek thin roof bridge behind them!
    if (ph.name === 'roof_bridge' && canopyPlacedPid === '41751') continue;
    if (ph.name === 'wing_deck' && !wingPylonPlaced) continue;
    if (ph.name === 'wing_blade' && !wingDeckPlaced) continue;
    if (ph.name === 'skin_micro' && insts.length >= targetMinParts) continue;
    const effBoxLo: Vec3 = ph.name === 'roof_bridge' && canopyBox
      ? [Math.max(ph.boxLo[0], canopyBox[0][0] - 36.0), Math.max(ph.boxLo[1], canopyBox[1][1] - 3.5), ph.boxLo[2]]
      : ph.boxLo;
    const effBoxHi: Vec3 = ph.name === 'roof_bridge' && canopyBox
      ? [Math.min(ph.boxHi[0], canopyBox[1][0] + 2.0), canopyBox[1][1] + 4.8, ph.boxHi[2]]
      : (ph.name === 'rear_struct' && canopyBox
        ? [Math.min(ph.boxHi[0], canopyBox[0][0] - 24.0), openTop ? ph.boxHi[1] : canopyBox[1][1] - 1.0, ph.boxHi[2]]
        : (ph.phaseId === 3 && !ph.wingMode && canopyBox
          ? [ph.boxHi[0], Math.min(ph.boxHi[1], canopyBox[1][1] + 6.4), ph.boxHi[2]]
          : ph.boxHi));

    const allowBacktrack = (ph.canopyOnly || ph.name === 'roof_bridge') ? 2 : 0;
    let phaseCommittedCount = 0;
    let attempt = 0;

    while (attempt <= allowBacktrack) {
      let stepCommittedInAttempt = 0;
      for (let ls = 0; ls < ph.maxSteps; ls++) {
        if (backend.isAborted?.()) throw Error('已取消生成');
        if (ph.canopyOnly && canopyPlacedPid !== null) break;
        const pct = Math.round(ph.pctRange[0] + (ph.pctRange[1] - ph.pctRange[0]) * (ls / Math.max(1, ph.maxSteps)));
        backend.onProgress?.(ph.label, pct, insts.length);

        const actPool = ph.pool.filter(pi => {
          const p = vocab[pi];
          if (SEAT_PARTS.has(p) && seatCount >= 1) return false;
          if (STEERING_PARTS.has(p) && steerCount >= 1) return false;
          return true;
        });
        if (!actPool.length) break;

        const moves = enumerateUprightMoves({
          stepTag: `v3-${ph.name}-t${globalT}`,
          phaseId: ph.phaseId,
          candPartIndices: actPool,
          vocab, cubeRots, sidewaysFlags, geomTable, partBoxes: meta.partBoxes,
          insts, conns,
          boxLo: effBoxLo, boxHi: effBoxHi,
          carHalfX, carHalfZ, wheelXAbs, primaryHex, accentHex,
          curTopH, tgtTopH, curSideW, tgtSideW,
          cockpitXRange, cockpitHalfZ, cockpitYRange,
          canopyBox,
          canopyIsBubble: canopyPlacedPid === '41751',
          openTop,
          beltlineY,
          chassisYMm,
          snotHostMode: ph.snotHostMode,
          canopyOnly: ph.canopyOnly,
          interiorMode: ph.interiorMode,
          wingMode: ph.wingMode ?? null,
          fineDensity,
          maxCandidates: ph.phaseId === 3 ? (fineDensity ? 112 : 84) : (fineDensity ? 96 : 72),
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
          const px = mv.inst.position[0], py = mv.inst.position[1], pz = mv.inst.position[2];
          let sc = neural[i];
          if (ph.canopyOnly) {
            const prefIdx = preferredCanopies.indexOf(pid);
            const prefB = prefIdx === 0 ? 2.4 : (prefIdx === 1 ? 1.5 : 0.7);
            // Mount windshield proudly on raised cowl deck (Y >= 25.6-32mm) so driver sees cleanly over wheel arches & hood!
            const minGoodY = (pid === '62360' || pid === '41751') ? 28.5 : 25.2;
            const sunkPen = py < minGoodY ? -9.0 : 0.0;
            const cowlHeightBonus = 0.85 * (py - chassisYMm) + sunkPen;
            sc += prefB + cowlHeightBonus + 0.9 * mv.nSupport - 1.5 * Math.max(0, topOver - 0.14);
          } else if (ph.interiorMode) {
            // Place racing seat(s) close behind windshield (1-2 studs) on cabin floor, then steering wheel directly under windshield!
            const targetSeatX = canopyBox ? canopyBox[0][0] - 14.0 : -4.0;
            const targetSteerX = canopyBox ? canopyBox[0][0] - 2.0 : 8.0;
            if (SEAT_PARTS.has(pid)) {
              sc += 5.0 + (mv.isMir ? 1.5 : 0.0) - 0.35 * Math.abs(px - targetSeatX) - 0.5 * Math.abs(py - (chassisYMm + 3.2));
            } else if (STEERING_PARTS.has(pid)) {
              sc += (seatCount > 0 ? 5.5 : 2.5) - 0.35 * Math.abs(px - targetSteerX) - 0.4 * Math.abs(py - (chassisYMm + 3.2));
            }
          } else if (ph.wingMode) {
            if (ph.wingMode === 'pylon') {
              sc += (pid === '3004' ? 2.4 : 1.0) + 0.25 * (py - beltlineY) - 0.12 * Math.abs(pz - (is8w ? 12.0 : 8.0)) - 0.08 * px;
            } else if (ph.wingMode === 'deck') {
              sc += 2.0 * Math.min(4, mv.nSupport) + 0.35 * (py - beltlineY) + (pid === '3034' || pid === '3460' ? 1.6 : 0.8);
            } else {
              sc += 2.2 * Math.min(6, mv.nSupport) + 0.35 * (py - beltlineY) + (pid === '4162' || pid === '6636' ? 1.8 : 0.8);
            }
          } else if (ph.snotHostMode) {
            sc += (pid === '44728' || pid === '99207' ? 2.2 : 0.6) + 4.0 * sideImp - 4.0 * topOver;
          } else if (ph.name === 'roof_bridge') {
            // Prefer wide single-plate thin roof lids (3958 / 3036 / 3032 / 3031) spanning cleanly across the hollow cabin!
            const isRoofLid = pid === '3958' || pid === '3036' || pid === '3032' || pid === '3031' || pid === '3034';
            sc += 4.0 * topImp + 1.8 * Math.min(6, mv.nSupport) - 5.0 * Math.max(0, topOver - 0.10)
              + (isRoofLid ? 2.6 : 0.0) + (Math.abs(pz) < 1.5 ? 1.5 : 0.0);
          } else if (ph.phaseId === 3) {
            const excessOver = Math.max(0, topOver - 0.04);
            const isFlatTile = FLAT_TILE_SET.has(pid);
            const isCurved = LONGITUDINAL_CURVED.has(pid);
            const onCentralFlat = Math.abs(px) < wheelXAbs - 12.0;
            const onHighDeck = py >= beltlineY + 6.0;
            // Prefer sleek flat tiles on central roof/hood; save curved slopes for front nose & rear transitions!
            const styleBonus = isFlatTile
              ? (onCentralFlat || onHighDeck ? 2.1 : 1.4)
              : (isCurved ? (onCentralFlat && onHighDeck ? -3.2 : (px >= 24.0 || px <= -wheelXAbs + 14.0 ? 2.0 : -0.5)) : 0.2);
            const hoodCladBonus = px >= 24.0 ? 1.5 : 0.0;
            const suppWeight = fineDensity ? 0.45 : 1.55;
            const finePartBonus = fineDensity && (pid === '3069b' || pid === '3070b' || pid === '98138' || pid === '2412b' || pid === '11477' || pid === '54200') ? 1.8 : 0.0;
            sc += 0.45 * sc + 5.5 * topImp + 2.5 * sideImp - 10.0 * excessOver - 4.0 * mv.seamStep
              + suppWeight * Math.min(6, mv.nSupport) * (mv.isMir ? 1.3 : 1.0)
              + styleBonus + hoodCladBonus + finePartBonus;
          } else {
            const isBigStruct = pid === '3034' || pid === '3031' || pid === '3020' || pid === '3795' || pid === '3460' || pid === '3666';
            // Encourage continuous lower sill closing the gap behind the front wheel arch!
            const sillBridge = (Math.abs(pz) >= carHalfZ - 12.0 && px >= -wheelXAbs + 8.0 && px <= wheelXAbs - 6.0 && py <= beltlineY - 3.0 && isBigStruct) ? (fineDensity ? 0.6 : 1.5) : 0.0;
            const cowlDeckBonus = (px >= 4.0 && px <= 28.0 && Math.abs(pz) <= 20.0 && py >= beltlineY - 6.0 && py <= beltlineY + 3.5) ? 1.8 : 0.0;
            const fineStructBonus = fineDensity && (pid === '3022' || pid === '3023b' || pid === '3623' || pid === '3710' || pid === '3024') ? 1.4 : 0.0;
            sc += 7.0 * topImp + 5.0 * sideImp - 12.0 * topOver - 6.5 * sideOver - 3.5 * mv.seamStep
              + (fineDensity ? 0.15 : 0.35) * Math.min(4, mv.nSupport) + (isBigStruct && !fineDensity ? 0.7 : 0.0) + sillBridge + cowlDeckBonus + fineStructBonus;
          }
          adj[i] = sc;
        }

        const ranked = Array.from({length: moves.length}, (_, i) => i).sort((a, b) => adj[b] - adj[a]);
        // Early stopping: don't keep thickening once top move adds no surface improvement and significantly overshoots!
        // Skip early stop if user explicitly asked for a higher targetMinParts and we haven't reached it yet.
        if (ph.phaseId === 3 && !ph.wingMode && ls >= 18 && !(targetMinParts > 0 && insts.length < targetMinParts)) {
          const bestMv = moves[ranked[0]];
          if (bestMv.geomFeat[2] < 0.0002 && bestMv.geomFeat[3] > 0.11) break;
        }

        // Stratified seed-driven temperature sampling so different seeds produce genuinely distinct cars!
        const phaseTemp = ph.canopyOnly ? 0.75
          : (ph.interiorMode || ph.wingMode ? 0.25
            : (ph.name === 'beltline' || ph.name === 'snot_hosts' ? 0.55
              : (ph.name === 'skin_large' ? 0.45 : 0.22)));
        reorderWithTempSample(ranked, adj, rng, phaseTemp, ph.canopyOnly ? 4 : 5);

        let committed: LegalMove | null = null;
        for (const ci of ranked.slice(0, 12)) {
          const mv = moves[ci];
          const trialI = mv.mirrorInst ? [...insts, mv.inst, mv.mirrorInst] : [...insts, mv.inst];
          const trialC = mv.mirrorMates ? [...conns, ...mv.mates, ...mv.mirrorMates] : [...conns, ...mv.mates];
          if (trialI.length > ph.partCap || trialC.length > 1350) continue;
          const trialDoc = makeDoc(titleBase, trialI, trialC);
          if (inspectInterfaces(trialDoc).length > 0) continue;
          if (backend.checkIncremental) {
            const changed = mv.mirrorInst ? [mv.inst.id, mv.mirrorInst.id] : [mv.inst.id];
            const ok = await backend.checkIncremental(trialDoc, changed);
            if (!ok) continue;
          }
          // Save lightweight snapshot before committing in structural phases so canopy/roof_bridge can backtrack 1-2 steps!
          if (ph.name === 'beltline' || ph.name === 'snot_hosts' || ph.name === 'rear_struct') {
            snapStack.push({
              phaseName: ph.name,
              insts: [...insts],
              conns: [...conns],
              curTopH: curTopH.slice(),
              curSideW: curSideW.slice(),
              histLen: histToks.length,
              seatCount,
              steerCount,
            });
            if (snapStack.length > 4) snapStack.shift();
          }
          insts = trialI;
          conns = trialC;
          committed = mv;
          break;
        }
        if (!committed) break;

        const chosenPid = vocab[committed.partIdx];
        if (CANOPY_PARTS.has(chosenPid)) {
          canopyPlacedPid = chosenPid;
          canopyBox = committed.boxes[0];
        }
        if (SEAT_PARTS.has(chosenPid)) seatCount += committed.mirrorInst ? 2 : 1;
        if (STEERING_PARTS.has(chosenPid)) steerCount += 1;
        if (ph.wingMode === 'pylon') wingPylonPlaced = true;
        if (ph.wingMode === 'deck') wingDeckPlaced = true;
        for (const [b0, b1] of committed.boxes) updateMvMapsInplace(curTopH, curSideW, b0, b1);
        histToks.push([committed.partIdx, committed.rotIdx, committed.iy, committed.ix, committed.iz, ph.phaseId, committed.isMir]);
        globalT++;
        stepCommittedInAttempt++;
        phaseCommittedCount++;
      }

      // 1-2 step local backtrack if critical canopy or roof_bridge phase got dead-ended!
      const needBacktrack = (ph.canopyOnly && canopyPlacedPid === null)
        || (ph.name === 'roof_bridge' && phaseCommittedCount === 0);
      if (needBacktrack && attempt < allowBacktrack && snapStack.length > 0) {
        const snap = snapStack.pop()!;
        insts = snap.insts;
        conns = snap.conns;
        curTopH.set(snap.curTopH);
        curSideW.set(snap.curSideW);
        histToks.length = snap.histLen;
        seatCount = snap.seatCount;
        steerCount = snap.steerCount;
        attempt++;
        continue;
      }
      if (stepCommittedInAttempt >= 0) break;
    }
  }

  // Phase 4A: Atomic Connected SNOT Sub-Module Motifs (mined from 136 training cars: twin grilles, light clusters, side panels!)
  let snotCladded = 0;
  const multiChildMotifs = (meta.motifs ?? []).filter(m => m.children.length >= 2 && m.children.length <= 3);
  if (multiChildMotifs.length > 0) {
    backend.onProgress?.('装配高频连通 SNOT 子模组（格栅/灯组）…', 86, insts.length);
    const byIdM = new Map(insts.map(i => [i.id, i]));
    const hostCandidates = insts.filter(i => SNOT_HOST_PARTS.has(i.partId) && i.position[2] >= -0.5);
    let motifStep = 0;
    for (const hostInst of hostCandidates) {
      if (backend.isAborted?.()) throw Error('已取消生成');
      if (motifStep >= 8 || insts.length > hardMaxParts - 6) break;
      const matchingMotifs = multiChildMotifs.filter(m => m.host_part === hostInst.partId);
      if (!matchingMotifs.length) continue;

      const usedGroups = buildUsedGroups(insts, conns);
      const hostPorts = portsForPart(hostInst.partId).filter(
        tp => tp.kind === 'stud' && !usedGroups.has(hostInst.id + '|' + tp.group),
      );
      const horizHostStuds: (PortCellEntry & {faceDir: 'front' | 'rear' | 'side'})[] = [];
      for (const tp of hostPorts) {
        const w = portWorld(tp, hostInst);
        if (Math.abs(w.normal.y) >= 0.20) continue;
        let faceDir: 'front' | 'rear' | 'side' | null = null;
        if (w.normal.x > 0.90 && w.position.x > 0) faceDir = 'front';
        else if (w.normal.x < -0.90 && w.position.x < 0) faceDir = 'rear';
        else if (Math.abs(w.normal.z) > 0.90 && w.position.z >= 6.0 && w.normal.z * w.position.z > 0) faceDir = 'side';
        if (faceDir) horizHostStuds.push({inst: hostInst, port: tp, wp: w.position, wn: w.normal, faceDir});
      }
      if (horizHostStuds.length < 2) continue;
      const faceDir = horizHostStuds[0].faceDir;

      // Locate exact Z-mirror host if off-center
      let mirHost: PartInstance | null = null;
      if (Math.abs(hostInst.position[2]) >= 2.0) {
        for (const cand of insts) {
          if (cand.id === hostInst.id || cand.partId !== hostInst.partId) continue;
          if (
            Math.abs(cand.position[0] - hostInst.position[0]) < 1.0 &&
            Math.abs(cand.position[1] - hostInst.position[1]) < 1.0 &&
            Math.abs(cand.position[2] + hostInst.position[2]) < 1.0
          ) {
            mirHost = cand;
            break;
          }
        }
        if (!mirHost) continue;
      }

      // Seed-rotated motif order so different seeds pick varied grilles/light clusters!
      const rotOff = Math.floor(rng() * Math.min(4, matchingMotifs.length));
      const orderedMotifs = [
        ...matchingMotifs.slice(rotOff, Math.min(6, matchingMotifs.length)),
        ...matchingMotifs.slice(0, rotOff),
      ];

      for (const motif of orderedMotifs.slice(0, 4)) {
        const childPids = motif.children.map(c => c.part_id).filter(pid => partToIdx.has(pid) && portsForPart(pid).length > 0);
        if (childPids.length < 2) continue;

        let workI = [...insts];
        let workC = [...conns];
        const addedIds: string[] = [];
        const addedBoxes: [Vec3, Vec3][] = [];
        const addedHist: number[][] = [];
        let motifOk = true;

        for (let ci = 0; ci < childPids.length; ci++) {
          const cpid = childPids[ci];
          const pIdx = partToIdx.get(cpid)!;
          const partPorts = portsForPart(cpid);
          const studHoles = partPorts.filter(sp => sp.kind === 'stud-hole');
          if (!studHoles.length) { motifOk = false; break; }

          const wUsed = buildUsedGroups(workI, workC);
          const collSnap = new FastCollisionSnapshot(workI, workC, meta.partBoxes);
          const freePortGrid = new Map<string, PortCellEntry[]>();
          const mirStuds: PortCellEntry[] = [];
          for (const wi of workI) {
            for (const tp of portsForPart(wi.partId)) {
              if (wUsed.has(wi.id + '|' + tp.group)) continue;
              const w = portWorld(tp, wi);
              const ck = cellKey(Math.round(w.position.x / 4.0), Math.round(w.position.y / 3.2), Math.round(w.position.z / 4.0));
              const e: PortCellEntry = {inst: wi, port: tp, wp: w.position, wn: w.normal};
              let arr = freePortGrid.get(ck);
              if (!arr) { arr = []; freePortGrid.set(ck, arr); }
              arr.push(e);
              if (mirHost && wi.id === mirHost.id && tp.kind === 'stud' && Math.abs(w.normal.y) < 0.20) {
                mirStuds.push(e);
              }
            }
          }

          const availHostStuds = horizHostStuds.filter(hs => !wUsed.has(hs.inst.id + '|' + hs.port.group));
          let placedChild = false;
          const cTag = `v3-motif-${motifStep}-c${ci}`;

          for (const hs of availHostStuds) {
            if (placedChild) break;
            for (const sp of studHoles.slice(0, 2)) {
              if (placedChild) break;
              for (const tw of [0, 90, 180, 270]) {
                let solved: {position: Vec3; rotation: Vec3};
                try { solved = solveMate(sp, hs.port, hs.inst, tw); } catch { continue; }
                const pS = solved.position, rS = solved.rotation;
                const R = rotMat3(rS);
                if (Math.abs(R[4]) > 0.25) continue;
                const [rIdx, rErr] = nearestCubeRotIdx(R, cubeRots);
                if (rErr > 0.15) continue;
                const colHex = v3RoleColor(cpid, 4, pS, carHalfX, primaryHex, accentHex, faceDir);
                const candInst: PartInstance = {id: `${cTag}-p`, partId: cpid, position: pS, rotation: rS, color: colHex, visible: true};
                const obb = collSnap.worldOuter(candInst);
                const extX = obb.maxX - obb.minX, extY = obb.maxY - obb.minY, extZ = obb.maxZ - obb.minZ;
                const isStrip = cpid === '3069b' || cpid === '2412b' || cpid === '2431' || cpid === '63864' || cpid === '6636';
                if ((faceDir === 'front' || faceDir === 'rear') && isStrip && extZ <= extY) continue;
                if (faceDir === 'side' && isStrip && extX < extY) continue;
                const maxZBound = (faceDir === 'front' || faceDir === 'rear') ? carHalfZ + 3.2 : carHalfZ + 5.5;
                if (obb.minX < -carHalfX - 8 || obb.maxX > carHalfX + 8 || obb.minZ < -maxZBound || obb.maxZ > maxZBound || obb.minY < Math.max(4.0, chassisYMm - 2.0)) continue;
                if (faceDir === 'side' && obb.maxY > beltlineY + 7.0) continue;
                if (canopyBox && faceDir === 'front') {
                  const [cLo, cHi] = canopyBox;
                  const dxFwd = Math.max(0, 0.5 * (obb.minX + obb.maxX) - cHi[0]);
                  const minClearGlass = (cHi[1] - cLo[1]) >= 16.0 ? 11.2 : 8.4;
                  const glassBaseCap = Math.min(cLo[1] + 7.2, cHi[1] - minClearGlass);
                  if (obb.maxY > Math.min(31.5, Math.max(chassisYMm + 16.0, glassBaseCap - 0.08 * dxFwd))) continue;
                }
                const pm: Mate = {id: `${cTag}-m0`, a: {instanceId: candInst.id, portId: sp.id}, b: {instanceId: hs.inst.id, portId: hs.port.id}};
                const extra = fastSecondaryMatesSpatial(candInst, partPorts, pm, freePortGrid, wUsed, cTag);
                const matedIds = new Set([pm.b.instanceId, ...extra.map(m => m.b.instanceId)]);
                if (collSnap.collidesWithNew(candInst, matedIds, [], 0.08)) continue;

                let mirInst: PartInstance | null = null;
                let mirMates: Mate[] | null = null;
                if (Math.abs(pS[2]) >= 2.0) {
                  const expMirPts = partPorts.map(pp => {
                    const p = portWorld(pp, candInst).position;
                    return new Vector3(p.x, p.y, -p.z);
                  });
                  const expWn = new Vector3(hs.wn.x, hs.wn.y, -hs.wn.z);
                  let foundM = false;
                  for (const me of mirStuds) {
                    if (foundM) break;
                    if (Math.abs(me.wp.x - hs.wp.x) > 1.0 || Math.abs(me.wp.y - hs.wp.y) > 1.0 || Math.abs(me.wp.z + hs.wp.z) > 1.0) continue;
                    if (me.wn.dot(expWn) < 0.90) continue;
                    for (const msp of studHoles) {
                      if (foundM) break;
                      for (const mtw of [0, 90, 180, 270]) {
                        let ms: {position: Vec3; rotation: Vec3};
                        try { ms = solveMate(msp, me.port, me.inst, mtw); } catch { continue; }
                        if (Math.hypot(ms.position[0] - pS[0], ms.position[1] - pS[1], ms.position[2] + pS[2]) > 2.0) continue;
                        const mi: PartInstance = {id: `${cTag}-pm`, partId: cpid, position: ms.position, rotation: ms.rotation, color: colHex, visible: true};
                        let allMatch = true;
                        for (const pp of partPorts) {
                          const q = portWorld(pp, mi).position;
                          let bestD = 1e9;
                          for (const ep of expMirPts) { const d = q.distanceTo(ep); if (d < bestD) bestD = d; }
                          if (bestD > 0.85) { allMatch = false; break; }
                        }
                        if (!allMatch) continue;
                        const mm0: Mate = {id: `${cTag}-mm0`, a: {instanceId: mi.id, portId: msp.id}, b: {instanceId: me.inst.id, portId: me.port.id}};
                        const mex = fastSecondaryMatesSpatial(mi, partPorts, mm0, freePortGrid, wUsed, `${cTag}m`);
                        const mIds = new Set([mm0.b.instanceId, ...mex.map(m => m.b.instanceId)]);
                        if (collSnap.collidesWithNew(mi, mIds, [candInst], 0.08)) continue;
                        mirInst = mi;
                        mirMates = [mm0, ...mex];
                        foundM = true;
                        break;
                      }
                    }
                  }
                  if (!foundM) continue;
                }

                workI = mirInst ? [...workI, candInst, mirInst] : [...workI, candInst];
                workC = mirMates ? [...workC, pm, ...extra, ...mirMates] : [...workC, pm, ...extra];
                addedIds.push(candInst.id);
                addedBoxes.push([[obb.minX, obb.minY, obb.minZ], [obb.maxX, obb.maxY, obb.maxZ]]);
                if (mirInst) {
                  addedIds.push(mirInst.id);
                  const mObb = collSnap.worldOuter(mirInst);
                  addedBoxes.push([[mObb.minX, mObb.minY, mObb.minZ], [mObb.maxX, mObb.maxY, mObb.maxZ]]);
                }
                const ix = Math.max(0, Math.min(GRID_X_SIZE - 1, Math.round(pS[0] / STEP_X_MM) + CENTER_IX));
                const iy = Math.max(0, Math.min(GRID_Y_SIZE - 1, Math.round(pS[1] / STEP_Y_MM)));
                const iz = Math.max(0, Math.min(GRID_Z_SIZE - 1, Math.round(pS[2] / STEP_Z_MM) + CENTER_IZ));
                addedHist.push([pIdx, rIdx, iy, ix, iz, 4, mirInst ? 1 : 0]);
                placedChild = true;
                break;
              }
            }
          }
          if (!placedChild) { motifOk = false; break; }
        }

        if (motifOk && addedIds.length >= 2 && workI.length <= hardMaxParts && workC.length <= 1350) {
          const trialDoc = makeDoc(titleBase, workI, workC);
          if (inspectInterfaces(trialDoc).length === 0) {
            const okInc = backend.checkIncremental ? await backend.checkIncremental(trialDoc, addedIds) : true;
            if (okInc) {
              insts = workI;
              conns = workC;
              snotCladded += addedIds.length;
              for (const [b0, b1] of addedBoxes) updateMvMapsInplace(curTopH, curSideW, b0, b1);
              for (const ht of addedHist) histToks.push(ht);
              motifStep++;
              break;
            }
          }
        }
      }
    }
    void byIdM;
  }

  // Phase 4B: True 6-Direction SNOT Front/Rear/Side Fascia (Grilles, Lights, Side Panels)
  const frontCands = fineDensity
    ? ['3070b','98138','6141','2412b','3069b','54200','11477','2431','3068b']
    : ['2412b','3069b','3070b','98138','2431','11477','54200','3068b'];
  const rearCands = fineDensity
    ? ['3070b','98138','6141','2412b','3069b','54200','11477','2431']
    : ['3069b','2412b','3070b','98138','2431','11477','54200'];
  const sideCands = fineDensity
    ? ['3069b','3070b','2412b','98138','11477','54200','2431','63864','3068bp81','3068bp87']
    : ['3069b','2431','63864','6636','3068bp81','3068bp87','2412b','11477','3070b'];
  const maxSnotSteps = stepCap(is8w ? 34 : 24, 6) + (fineDensity ? 22 : 0);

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
    for (const hs of horizStuds.slice(0, fineDensity ? 56 : 28)) {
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
            const maxZBoundS = (hs.faceDir === 'front' || hs.faceDir === 'rear') ? carHalfZ + 3.2 : carHalfZ + 5.5;
            if (
              obb.minX < -carHalfX - 8 || obb.maxX > carHalfX + 8 ||
              obb.minZ < -maxZBoundS || obb.maxZ > maxZBoundS ||
              obb.minY < Math.max(4.0, chassisYMm - 2.0)
            ) continue;
            // Front SNOT fascia stays below forward sightline; side door panels stay flush with waistline (no tall ears!)
            if (hs.faceDir === 'side' && obb.maxY > beltlineY + 7.0) continue;
            if (canopyBox && hs.faceDir === 'front') {
              const [cLo, cHi] = canopyBox;
              const dxFwd = Math.max(0, 0.5 * (obb.minX + obb.maxX) - cHi[0]);
              const minClearGlass = (cHi[1] - cLo[1]) >= 16.0 ? 11.2 : 8.4;
              const glassBaseCap = Math.min(cLo[1] + 7.2, cHi[1] - minClearGlass);
              const sightlineMaxY = Math.min(31.5, Math.max(chassisYMm + 16.0, glassBaseCap - 0.08 * dxFwd));
              if (obb.maxY > sightlineMaxY) continue;
            }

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
    const totScores = candsMoves.map((mv, i) => {
      const pid = vocab[mv.partIdx];
      const suppW = fineDensity ? 0.45 : 1.5;
      const fineB = fineDensity && (pid === '3070b' || pid === '98138' || pid === '6141' || pid === '2412b' || pid === '3069b') ? 1.4 : 0.0;
      return neuralS[i] + suppW * mv.nSupport + fineB + (pid === '2412b' || pid === '3069b' || pid === '2431' || pid === '63864' ? 0.8 : 0);
    });
    const ranked = Array.from({length: candsMoves.length}, (_, i) => i).sort((a, b) => totScores[b] - totScores[a]);
    reorderWithTempSample(ranked, totScores, rng, 0.55, 4);

    let committed = false;
    for (const ci of ranked.slice(0, 10)) {
      const mv = candsMoves[ci];
      const trialI = mv.mirrorInst ? [...insts, mv.inst, mv.mirrorInst] : [...insts, mv.inst];
      const trialC = mv.mirrorMates ? [...conns, ...mv.mates, ...mv.mirrorMates] : [...conns, ...mv.mates];
      if (trialI.length > hardMaxParts || trialC.length > 1350) continue;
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
  const pruned = pruneRedundantLeaves(insts, conns, seedIds, meta.partBoxes, targetMinParts);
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
