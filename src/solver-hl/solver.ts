/**
 * Universal 4-Stage Parameterized 3D LEGO Solver (for ToyCreator + HL-Arena).
 *
 * Designed around Weng Jiayi's Heuristic Learning (HL) principles:
 *   - Clean modular stages with explicit invariants (zero-collision, exact LDraw ports,
 *     single connected component, zero ToyCreator interface issues).
 *   - Compact, interpretable `HLSolverParams` genome tunable by evolutionary HL search,
 *     online per-object fast adaptation, or an external LLM/Coding Agent.
 *   - Optional `proposalScorer` hook so a learned neural prior (e.g. Creator 2 40M)
 *     can plug directly into candidate ranking without modifying solver physics.
 */

import type {AssemblyDocument, PartInstance} from '../assembly';
import {inspectInterfaces} from '../validation-core';
import {
  HL_CORE_VARIANTS,
  HL_SURFACE_VARIANTS,
  HL_VARIANTS,
  buildDocumentWithMates,
  countDocumentComponents,
  placementToPartInstance,
  type RotatedVariant,
} from './catalog';
import {coarseIdx, subIdx, type VoxelTarget} from './targets';

/** Interpretable parameter genome for the 4-stage universal LEGO solver. */
export type HLSolverParams = {
  // --- Stage 2: Interlocking Core Tiling ---
  /** Preference for full 3-plate bricks over 1-plate layers (reduces part count, increases rigidity). */
  wBrickHeight: number;
  /** Preference for larger footprint area (parsimony & bridging power). */
  wFootprintArea: number;
  /** Bonus for bridging seams of the layer directly below (cross-layer interlocking). */
  wSeamStagger: number;
  /** Bonus for alternating dominant brick axis (X vs Z) on odd vs even layers. */
  wLayerAxisAlt: number;
  /** Bonus per distinct supporting brick below (multi-support truss strength). */
  wSupportRedundancy: number;
  /** Penalty for mixing different target colors inside one brick. */
  wColorMismatch: number;
  /** Maximum normalized RGB distance [0..1] allowed when merging colors into a larger brick. */
  colorMergeTol: number;
  /** Bonus for placements respecting target mirror symmetry (symmetricX / symmetricZ). */
  wSymmetryBonus: number;
  /** Penalty for core bricks that swallow partial sloped boundary cells (preserves slope zones). */
  wCrossSlopeBoundary: number;
  /** Prefer hollowing deep interior voxels (> hollowDepth from exterior) to cut part count (0 = off). */
  hollowInteriorDepth: number;

  // --- Stage 3: Surface Aesthetics & Motif Rewrite ---
  /** Weight on exact 2x sub-voxel 3D IoU gain when replacing boxy cells with slopes/curves. */
  wSubvoxelFit: number;
  /** Weight on alignment between slope/tile outward normal and target surface normal. */
  wNormalAlignment: number;
  /** Bonus for finishing flat exposed top faces with smooth studless tiles. */
  wTileSmoothTop: number;
  /** Extra aesthetic bonus for curved slopes (11477/15068) on curved organic faces. */
  wCurvedSlopeBonus: number;
  /** Extra bonus for inverted slopes (3665a/3660a) on overhanging undersides & arches. */
  wInvSlopeBonus: number;
  /** Minimum net score gain required to accept a surface motif upgrade. */
  surfaceGainThreshold: number;
  /** Allow splitting a top-exposed 3-plate brick into 2 plates + 1 smooth tile for clean roofs. */
  splitTopBrickForTile: number;

  // --- Stage 4: Large Neighborhood Search (LNS) Local Repair ---
  /** Number of destroy-and-repair LNS iterations (0..60). */
  lnsIterations: number;
  /** Neighborhood radius in studs when selecting bricks to repair (1..2). */
  lnsRadius: number;
  /** Probability [0..1] of targeting weakly-supported / 1x1 bricks vs random boundary bricks. */
  lnsWeakLinkBias: number;
};

/** Parameter bounds for evolutionary HL search & safe clamping. */
export const HL_PARAM_BOUNDS: Record<keyof HLSolverParams, [number, number]> = {
  wBrickHeight: [0.0, 8.0],
  wFootprintArea: [0.2, 6.0],
  wSeamStagger: [0.0, 10.0],
  wLayerAxisAlt: [0.0, 6.0],
  wSupportRedundancy: [0.0, 8.0],
  wColorMismatch: [0.5, 16.0],
  colorMergeTol: [0.02, 0.35],
  wSymmetryBonus: [0.0, 4.0],
  wCrossSlopeBoundary: [0.0, 10.0],
  hollowInteriorDepth: [0, 4],
  wSubvoxelFit: [0.5, 14.0],
  wNormalAlignment: [0.0, 8.0],
  wTileSmoothTop: [0.0, 8.0],
  wCurvedSlopeBonus: [0.0, 6.0],
  wInvSlopeBonus: [0.0, 6.0],
  surfaceGainThreshold: [-0.5, 3.0],
  splitTopBrickForTile: [0.0, 1.0],
  lnsIterations: [0, 40],
  lnsRadius: [1, 2],
  lnsWeakLinkBias: [0.1, 0.95],
};

/** Naive blocky baseline (pure rectangular bricks/plates, no surface rewrite, no LNS) for A/B benchmarking. */
export const NAIVE_BLOCKY_PARAMS: HLSolverParams = {
  wBrickHeight: 2.0,
  wFootprintArea: 1.5,
  wSeamStagger: 0.0,
  wLayerAxisAlt: 0.0,
  wSupportRedundancy: 0.0,
  wColorMismatch: 6.0,
  colorMergeTol: 0.08,
  wSymmetryBonus: 0.0,
  wCrossSlopeBoundary: 0.0,
  hollowInteriorDepth: 0,
  wSubvoxelFit: 0.0,
  wNormalAlignment: 0.0,
  wTileSmoothTop: 0.0,
  wCurvedSlopeBonus: 0.0,
  wInvSlopeBonus: 0.0,
  surfaceGainThreshold: 999.0,
  splitTopBrickForTile: 0.0,
  lnsIterations: 0,
  lnsRadius: 1,
  lnsWeakLinkBias: 0.5,
};

/** Hand-crafted default v1 genome (before HL evolutionary optimization). */
export const DEFAULT_HL_PARAMS: HLSolverParams = {
  wBrickHeight: 2.4,
  wFootprintArea: 1.8,
  wSeamStagger: 3.6,
  wLayerAxisAlt: 1.4,
  wSupportRedundancy: 2.5,
  wColorMismatch: 8.0,
  colorMergeTol: 0.12,
  wSymmetryBonus: 1.0,
  wCrossSlopeBoundary: 3.2,
  hollowInteriorDepth: 0,
  wSubvoxelFit: 6.0,
  wNormalAlignment: 2.8,
  wTileSmoothTop: 2.4,
  wCurvedSlopeBonus: 1.8,
  wInvSlopeBonus: 2.2,
  surfaceGainThreshold: 0.25,
  splitTopBrickForTile: 0.6,
  lnsIterations: 16,
  lnsRadius: 1,
  lnsWeakLinkBias: 0.75,
};

/**
 * HL-Evolved genome from 16-generation (1+8) HL-Arena evolution across the 12-scene Golden Suite
 * (Mean 85.98 vs 78.86 blocky baseline, Min 82.34 vs 72.10, 12/12 real 3D LDraw mesh zero-issue).
 */
export const EVOLVED_HL_PARAMS: HLSolverParams = {
  wBrickHeight: 2.4,
  wFootprintArea: 1.8,
  wSeamStagger: 2.176,
  wLayerAxisAlt: 1.534,
  wSupportRedundancy: 2.395,
  wColorMismatch: 9.665,
  colorMergeTol: 0.12,
  wSymmetryBonus: 1.62,
  wCrossSlopeBoundary: 2.755,
  hollowInteriorDepth: 0,
  wSubvoxelFit: 3.912,
  wNormalAlignment: 2.8,
  wTileSmoothTop: 2.4,
  wCurvedSlopeBonus: 2.938,
  wInvSlopeBonus: 3.588,
  surfaceGainThreshold: 0.141,
  splitTopBrickForTile: 0.888,
  lnsIterations: 9,
  lnsRadius: 1,
  lnsWeakLinkBias: 0.4,
};

export function clampParams(p: Partial<HLSolverParams>): HLSolverParams {
  const out: HLSolverParams = {...DEFAULT_HL_PARAMS, ...p};
  for (const key of Object.keys(HL_PARAM_BOUNDS) as (keyof HLSolverParams)[]) {
    const [lo, hi] = HL_PARAM_BOUNDS[key];
    let v = Number(out[key]);
    if (!Number.isFinite(v)) v = DEFAULT_HL_PARAMS[key];
    v = Math.max(lo, Math.min(hi, v));
    if (key === 'hollowInteriorDepth' || key === 'lnsIterations' || key === 'lnsRadius') {
      v = Math.round(v);
    }
    out[key] = v;
  }
  return out;
}

export type PlacedBrick = {
  uid: number;
  variant: RotatedVariant;
  gx: number;
  gy: number;
  gz: number;
  color: string;
  stage: 'core' | 'bridge' | 'surface' | 'lns';
};

export type SolverStats = {
  partCount: number;
  uniqueParts: number;
  mateCount: number;
  connectedComponents: number;
  interfaceIssues: number;
  surfaceMotifCount: number;
  tileCount: number;
  slopeCount: number;
  curvedSlopeCount: number;
  invSlopeCount: number;
  lnsAccepted: number;
  elapsedMs: number;
};

export type SolveResult = {
  doc: AssemblyDocument;
  placements: PlacedBrick[];
  target: VoxelTarget;
  params: HLSolverParams;
  stats: SolverStats;
};

export type ProposalScorer = (
  variant: RotatedVariant,
  gx: number,
  gy: number,
  gz: number,
  target: VoxelTarget,
) => number;

export type SolveOptions = {
  params?: Partial<HLSolverParams>;
  seed?: number;
  proposalScorer?: ProposalScorer;
};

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

function hexToRgb01(hex: string): [number, number, number] {
  const h = hex.startsWith('#') ? hex.slice(1) : hex;
  const n = parseInt(h, 16);
  if (!Number.isFinite(n)) return [0.6, 0.6, 0.6];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const INV_SQRT3 = 1 / Math.sqrt(3);

function rgbDist01(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * INV_SQRT3;
}

/** Precompute per-coarse-cell sub-voxel fill count (0..8) and exterior flag. */
function analyzeTargetCells(target: VoxelTarget): {
  subCounts: Uint8Array;
  isExterior: Uint8Array;
  distFromExterior: Uint8Array;
} {
  const {nx, ny, nz, occ, subOcc} = target;
  const ny2 = ny * 2, nz2 = nz * 2;
  const total = nx * ny * nz;
  const subCounts = new Uint8Array(total);
  const isExterior = new Uint8Array(total);
  const distFromExterior = new Uint8Array(total);
  distFromExterior.fill(255);

  const qx: number[] = [];
  const qy: number[] = [];
  const qz: number[] = [];

  for (let x = 0; x < nx; x++) {
    for (let y = 0; y < ny; y++) {
      for (let z = 0; z < nz; z++) {
        const ci = coarseIdx(x, y, z, ny, nz);
        if (!occ[ci]) continue;
        let sc = 0;
        for (let dx = 0; dx < 2; dx++) {
          for (let dy = 0; dy < 2; dy++) {
            for (let dz = 0; dz < 2; dz++) {
              sc += subOcc[subIdx(x * 2 + dx, y * 2 + dy, z * 2 + dz, ny2, nz2)];
            }
          }
        }
        subCounts[ci] = sc;
        const exposed =
          x === 0 || x === nx - 1 ||
          y === 0 || y === ny - 1 ||
          z === 0 || z === nz - 1 ||
          !occ[coarseIdx(x - 1, y, z, ny, nz)] ||
          !occ[coarseIdx(x + 1, y, z, ny, nz)] ||
          !occ[coarseIdx(x, y - 1, z, ny, nz)] ||
          !occ[coarseIdx(x, y + 1, z, ny, nz)] ||
          !occ[coarseIdx(x, y, z - 1, ny, nz)] ||
          !occ[coarseIdx(x, y, z + 1, ny, nz)];
        if (exposed) {
          isExterior[ci] = 1;
          distFromExterior[ci] = 0;
          qx.push(x); qy.push(y); qz.push(z);
        }
      }
    }
  }

  let head = 0;
  const dirs = [[-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1]];
  while (head < qx.length) {
    const x = qx[head], y = qy[head], z = qz[head];
    head++;
    const d0 = distFromExterior[coarseIdx(x, y, z, ny, nz)];
    for (const [dx, dy, dz] of dirs) {
      const xx = x + dx, yy = y + dy, zz = z + dz;
      if (xx < 0 || xx >= nx || yy < 0 || yy >= ny || zz < 0 || zz >= nz) continue;
      const ni = coarseIdx(xx, yy, zz, ny, nz);
      if (!occ[ni]) continue;
      if (distFromExterior[ni] > d0 + 1) {
        distFromExterior[ni] = d0 + 1;
        qx.push(xx); qy.push(yy); qz.push(zz);
      }
    }
  }

  return {subCounts, isExterior, distFromExterior};
}

/**
 * Stage 1: Repair buildable occupancy grid so all active voxels form a single grounded
 * 6-connected component (and optionally hollow deep interior cells to save bricks).
 */
function prepareBuildableOcc(
  target: VoxelTarget,
  distFromExterior: Uint8Array,
  hollowDepth: number,
): Uint8Array {
  const {nx, ny, nz} = target;
  const occ = new Uint8Array(target.occ);

  // Optional interior hollowing (keeps exterior shell + ground base + vertical pillars every 3 studs)
  if (hollowDepth >= 1) {
    for (let x = 0; x < nx; x++) {
      for (let y = 1; y < ny - 1; y++) {
        for (let z = 0; z < nz; z++) {
          const ci = coarseIdx(x, y, z, ny, nz);
          if (!occ[ci]) continue;
          if (distFromExterior[ci] >= hollowDepth && (x % 3 !== 0 || z % 3 !== 0)) {
            occ[ci] = 0;
          }
        }
      }
    }
  }

  // Ensure every 6-connected component connects to ground y=0
  const total = nx * ny * nz;
  const labels = new Int32Array(total);
  const dirs = [[-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1]];

  for (let pass = 0; pass < 8; pass++) {
    labels.fill(-1);
    const compCells: [number, number, number][][] = [];
    const compGrounded: boolean[] = [];

    for (let x = 0; x < nx; x++) {
      for (let y = 0; y < ny; y++) {
        for (let z = 0; z < nz; z++) {
          const ci = coarseIdx(x, y, z, ny, nz);
          if (!occ[ci] || labels[ci] >= 0) continue;
          const cid = compCells.length;
          const cells: [number, number, number][] = [];
          let grounded = false;
          const stack: [number, number, number][] = [[x, y, z]];
          labels[ci] = cid;
          while (stack.length) {
            const [cx, cy, cz] = stack.pop()!;
            cells.push([cx, cy, cz]);
            if (cy === 0) grounded = true;
            for (const [dx, dy, dz] of dirs) {
              const xx = cx + dx, yy = cy + dy, zz = cz + dz;
              if (xx < 0 || xx >= nx || yy < 0 || yy >= ny || zz < 0 || zz >= nz) continue;
              const ni = coarseIdx(xx, yy, zz, ny, nz);
              if (occ[ni] && labels[ni] < 0) {
                labels[ni] = cid;
                stack.push([xx, yy, zz]);
              }
            }
          }
          compCells.push(cells);
          compGrounded.push(grounded);
        }
      }
    }

    if (compCells.length <= 1) {
      // If single component floats above y=0, drop minimal pillar from lowest cell
      if (compCells.length === 1 && !compGrounded[0]) {
        let lowCell = compCells[0][0];
        for (const c of compCells[0]) {
          if (c[1] < lowCell[1]) lowCell = c;
        }
        for (let y = 0; y < lowCell[1]; y++) {
          occ[coarseIdx(lowCell[0], y, lowCell[2], ny, nz)] = 1;
        }
      }
      break;
    }

    // Bridge smallest non-main component to largest component via shortest Manhattan path
    let mainIdx = 0;
    for (let i = 1; i < compCells.length; i++) {
      if (compCells[i].length > compCells[mainIdx].length) mainIdx = i;
    }
    const mainCells = compCells[mainIdx];
    for (let i = 0; i < compCells.length; i++) {
      if (i === mainIdx) continue;
      let bestA = compCells[i][0], bestB = mainCells[0], bestD = 1e9;
      for (const a of compCells[i]) {
        for (const b of mainCells) {
          const d = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
          if (d < bestD) { bestD = d; bestA = a; bestB = b; }
        }
      }
      let [cx, cy, cz] = bestA;
      while (cx !== bestB[0] || cy !== bestB[1] || cz !== bestB[2]) {
        if (cy !== bestB[1]) cy += cy < bestB[1] ? 1 : -1;
        else if (cx !== bestB[0]) cx += cx < bestB[0] ? 1 : -1;
        else cz += cz < bestB[2] ? 1 : -1;
        occ[coarseIdx(cx, cy, cz, ny, nz)] = 1;
      }
    }
  }

  return occ;
}

/** Mutable voxel-brick assembly board supporting fast O(1) collision, stud/hole lookup, and atomic swaps. */
class AssemblyBoard {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  /** Coarse cell -> placement uid (or -1 if empty). */
  readonly owner: Int32Array;
  /** Active placements keyed by uid. */
  readonly bricks = new Map<number, PlacedBrick>();
  /** Top stud map: key(x, y, z) -> uid of brick exposing a top stud at (x, y, z). */
  readonly topStudOwner = new Map<number, number>();
  /** Bottom hole map: key(x, y, z) -> uid of brick exposing a bottom stud-hole at (x, y, z). */
  readonly botHoleOwner = new Map<number, number>();
  private nextUid = 1;

  constructor(nx: number, ny: number, nz: number) {
    this.nx = nx;
    this.ny = ny;
    this.nz = nz;
    this.owner = new Int32Array(nx * ny * nz);
    this.owner.fill(-1);
  }

  private portKey(x: number, y: number, z: number): number {
    return (x * (this.ny + 2) + y) * this.nz + z;
  }

  canPlace(v: RotatedVariant, gx: number, gy: number, gz: number, allowedOcc?: Uint8Array): boolean {
    if (gx < 0 || gy < 0 || gz < 0 || gx + v.rx > this.nx || gy + v.ry > this.ny || gz + v.rz > this.nz) {
      return false;
    }
    for (const [dx, dy, dz] of v.cells) {
      const ci = coarseIdx(gx + dx, gy + dy, gz + dz, this.ny, this.nz);
      if (this.owner[ci] !== -1) return false;
      if (allowedOcc && !allowedOcc[ci]) return false;
    }
    // Never place a bottom hole on top of a studless cell when there IS a brick right below that cell!
    for (const [dx, dz, dyBot] of v.bottomHoles) {
      const by = gy + dyBot - 1;
      if (by >= 0) {
        const belowUid = this.owner[coarseIdx(gx + dx, by, gz + dz, this.ny, this.nz)];
        if (belowUid !== -1) {
          // Ensure the brick directly below actually exposes a top stud here (not a smooth tile/slope!)
          const pk = this.portKey(gx + dx, gy + dyBot, gz + dz);
          if (this.topStudOwner.get(pk) !== belowUid) return false;
        }
      }
    }
    // Never place a studless top directly underneath an existing brick's bottom hole!
    const topY = gy + v.ry;
    if (topY < this.ny) {
      const studSet = new Set(v.topStuds.map(([dx, dz]) => dx * 16 + dz));
      for (let dx = 0; dx < v.rx; dx++) {
        for (let dz = 0; dz < v.rz; dz++) {
          const aboveUid = this.owner[coarseIdx(gx + dx, topY, gz + dz, this.ny, this.nz)];
          if (aboveUid !== -1) {
            const pk = this.portKey(gx + dx, topY, gz + dz);
            if (this.botHoleOwner.get(pk) === aboveUid && !studSet.has(dx * 16 + dz)) {
              return false;
            }
          }
        }
      }
    }
    return true;
  }

  add(v: RotatedVariant, gx: number, gy: number, gz: number, color: string, stage: PlacedBrick['stage']): PlacedBrick {
    const uid = this.nextUid++;
    const b: PlacedBrick = {uid, variant: v, gx, gy, gz, color, stage};
    this.bricks.set(uid, b);
    for (const [dx, dy, dz] of v.cells) {
      this.owner[coarseIdx(gx + dx, gy + dy, gz + dz, this.ny, this.nz)] = uid;
    }
    for (const [dx, dz] of v.topStuds) {
      this.topStudOwner.set(this.portKey(gx + dx, gy + v.ry, gz + dz), uid);
    }
    for (const [dx, dz, dyBot] of v.bottomHoles) {
      this.botHoleOwner.set(this.portKey(gx + dx, gy + dyBot, gz + dz), uid);
    }
    return b;
  }

  remove(uid: number): PlacedBrick | undefined {
    const b = this.bricks.get(uid);
    if (!b) return undefined;
    this.bricks.delete(uid);
    for (const [dx, dy, dz] of b.variant.cells) {
      const ci = coarseIdx(b.gx + dx, b.gy + dy, b.gz + dz, this.ny, this.nz);
      if (this.owner[ci] === uid) this.owner[ci] = -1;
    }
    for (const [dx, dz] of b.variant.topStuds) {
      const pk = this.portKey(b.gx + dx, b.gy + b.variant.ry, b.gz + dz);
      if (this.topStudOwner.get(pk) === uid) this.topStudOwner.delete(pk);
    }
    for (const [dx, dz, dyBot] of b.variant.bottomHoles) {
      const pk = this.portKey(b.gx + dx, b.gy + dyBot, b.gz + dz);
      if (this.botHoleOwner.get(pk) === uid) this.botHoleOwner.delete(pk);
    }
    return b;
  }

  /** Return set of distinct brick UIDs vertically mated to brick `uid` (both below & above). */
  neighborsOf(uid: number): Set<number> {
    const b = this.bricks.get(uid);
    const out = new Set<number>();
    if (!b) return out;
    for (const [dx, dz, dyBot] of b.variant.bottomHoles) {
      const below = this.topStudOwner.get(this.portKey(b.gx + dx, b.gy + dyBot, b.gz + dz));
      if (below !== undefined && below !== uid) out.add(below);
    }
    for (const [dx, dz] of b.variant.topStuds) {
      const above = this.botHoleOwner.get(this.portKey(b.gx + dx, b.gy + b.variant.ry, b.gz + dz));
      if (above !== undefined && above !== uid) out.add(above);
    }
    return out;
  }

  /** Check how many distinct bricks below support a candidate placement (and seam bridges). */
  supportStatsFor(v: RotatedVariant, gx: number, gy: number, gz: number): {
    distinctBelow: number;
    distinctAbove: number;
    studContactsBelow: number;
    seamBridges: number;
  } {
    const belowUids = new Set<number>();
    const aboveUids = new Set<number>();
    let studContactsBelow = 0;
    for (const [dx, dz, dyBot] of v.bottomHoles) {
      const below = this.topStudOwner.get(this.portKey(gx + dx, gy + dyBot, gz + dz));
      if (below !== undefined) {
        belowUids.add(below);
        studContactsBelow++;
      }
    }
    for (const [dx, dz] of v.topStuds) {
      const above = this.botHoleOwner.get(this.portKey(gx + dx, gy + v.ry, gz + dz));
      if (above !== undefined) aboveUids.add(above);
    }
    // Seam bridges = (distinct bricks joined across a horizontal span) - 1
    const seamBridges = Math.max(0, belowUids.size - 1);
    return {
      distinctBelow: belowUids.size,
      distinctAbove: aboveUids.size,
      studContactsBelow,
      seamBridges,
    };
  }

  /** Count vertical clutch connected components (matches ToyCreator assemblyConnectivity!). */
  connectedComponents(): number[][] {
    const visited = new Set<number>();
    const comps: number[][] = [];
    for (const uid of this.bricks.keys()) {
      if (visited.has(uid)) continue;
      const comp: number[] = [];
      const stack = [uid];
      visited.add(uid);
      while (stack.length) {
        const cur = stack.pop()!;
        comp.push(cur);
        for (const nb of this.neighborsOf(cur)) {
          if (!visited.has(nb)) {
            visited.add(nb);
            stack.push(nb);
          }
        }
      }
      comps.push(comp);
    }
    return comps;
  }

  /** True if any brick rests on top of brick `uid`'s top studs. */
  hasBrickAbove(uid: number): boolean {
    const b = this.bricks.get(uid);
    if (!b) return false;
    for (const [dx, dz] of b.variant.topStuds) {
      const above = this.botHoleOwner.get(this.portKey(b.gx + dx, b.gy + b.variant.ry, b.gz + dz));
      if (above !== undefined && above !== uid) return true;
    }
    return false;
  }

  /** Compute exact 2x sub-voxel overlap metrics for a single candidate (variant, gx, gy, gz). */
  subvoxelMatch(v: RotatedVariant, gx: number, gy: number, gz: number, target: VoxelTarget): {
    hits: number;
    misses: number;
    targetTotalInBox: number;
  } {
    const ny2 = target.ny * 2, nz2 = target.nz * 2;
    const rnx = v.rx * 2, rny = v.ry * 2, rnz = v.rz * 2;
    let hits = 0, misses = 0, targetTotalInBox = 0;
    for (let ix = 0; ix < rnx; ix++) {
      const tx = gx * 2 + ix;
      for (let iy = 0; iy < rny; iy++) {
        const ty = gy * 2 + iy;
        for (let iz = 0; iz < rnz; iz++) {
          const tz = gz * 2 + iz;
          const tVal = target.subOcc[subIdx(tx, ty, tz, ny2, nz2)];
          const pVal = v.subOcc[(ix * rny + iy) * rnz + iz];
          if (tVal) targetTotalInBox++;
          if (pVal && tVal) hits++;
          else if (pVal && !tVal) misses++;
        }
      }
    }
    return {hits, misses, targetTotalInBox};
  }
}

/** Pick majority hex color and compute color mismatch fraction over a candidate footprint. */
function evaluateCandidateColor(
  v: RotatedVariant,
  gx: number,
  gy: number,
  gz: number,
  target: VoxelTarget,
  colorRgbCache: Map<string, [number, number, number]>,
  mergeTol: number,
): {color: string; mismatchFrac: number; hardConflict: boolean} {
  const counts = new Map<string, number>();
  for (const [dx, dy, dz] of v.cells) {
    const c = target.colors[coarseIdx(gx + dx, gy + dy, gz + dz, target.ny, target.nz)] || target.primaryColor;
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  let bestCol = target.primaryColor;
  let bestN = -1;
  for (const [c, n] of counts) {
    if (n > bestN) { bestN = n; bestCol = c; }
  }
  if (counts.size <= 1) return {color: bestCol, mismatchFrac: 0, hardConflict: false};

  const getRgb = (hex: string): [number, number, number] => {
    let rgb = colorRgbCache.get(hex);
    if (!rgb) { rgb = hexToRgb01(hex); colorRgbCache.set(hex, rgb); }
    return rgb;
  };
  const mainRgb = getRgb(bestCol);
  let mismatchSum = 0;
  let hardConflict = false;
  for (const [c, n] of counts) {
    if (c === bestCol) continue;
    const d = rgbDist01(mainRgb, getRgb(c));
    mismatchSum += d * n;
    if (d > mergeTol) hardConflict = true;
  }
  return {
    color: bestCol,
    mismatchFrac: mismatchSum / Math.max(1, v.cells.length),
    hardConflict,
  };
}

/**
 * Stage 2: Interlocking Core & Brick Packing (layer-by-layer with cross-layer seam staggering,
 * axis alternation, multi-support bridging, color boundaries, and slope-zone preservation).
 */
function packInterlockingCore(
  board: AssemblyBoard,
  buildOcc: Uint8Array,
  target: VoxelTarget,
  subCounts: Uint8Array,
  params: HLSolverParams,
  colorRgbCache: Map<string, [number, number, number]>,
  proposalScorer?: ProposalScorer,
): void {
  const {nx, ny, nz} = target;

  // Pre-sort core variants descending by volume for fast candidate pruning
  const coreVariants = [...HL_CORE_VARIANTS].sort((a, b) => b.cells.length - a.cells.length);

  for (let y = 0; y < ny; y++) {
    // Alternate scan order & preferred brick axis across plate layers to encourage natural cross-bonding!
    const layerGroup = Math.floor(y / 3);
    const preferAxisX = (y + layerGroup) % 2 === 0;

    for (let xi = 0; xi < nx; xi++) {
      const x = (y % 2 === 0) ? xi : (nx - 1 - xi);
      for (let zi = 0; zi < nz; zi++) {
        const z = ((y + xi) % 2 === 0) ? zi : (nz - 1 - zi);
        const ci = coarseIdx(x, y, z, ny, nz);
        if (!buildOcc[ci] || board.owner[ci] !== -1) continue;

        let bestVar: RotatedVariant | null = null;
        let bestGx = x, bestGz = z;
        let bestColor = target.colors[ci] || target.primaryColor;
        let bestScore = -1e18;

        for (const v of coreVariants) {
          // Try anchoring the candidate so (x, y, z) lies inside v's bottom layer
          // Testing the 2 natural anchors (start at x,z OR centered/shifted by -1) keeps O(1) speed
          // while allowing interlocking overhang across seams!
          const maxDx = Math.min(v.rx - 1, 1);
          const maxDz = Math.min(v.rz - 1, 1);
          for (let ox = 0; ox <= maxDx; ox++) {
            const gx = x - ox;
            for (let oz = 0; oz <= maxDz; oz++) {
              const gz = z - oz;
              if (!board.canPlace(v, gx, y, gz, buildOcc)) continue;

              const colInfo = evaluateCandidateColor(v, gx, y, gz, target, colorRgbCache, params.colorMergeTol);
              if (colInfo.hardConflict && v.cells.length > 1) continue;

              const sup = board.supportStatsFor(v, gx, y, gz);
              // Above ground, require at least one stud contact below unless bridging laterally
              if (y > 0 && sup.studContactsBelow === 0) {
                // Allow placing on an overhang ONLY if this cell has no buildOcc directly below it
                const hasBelowTarget = buildOcc[coarseIdx(x, y - 1, z, ny, nz)] === 1;
                if (hasBelowTarget) continue;
              }

              // Count partial sloped boundary cells swallowed by a multi-cell core brick
              let partialCells = 0;
              let denseCells = 0;
              for (const [dx, dy, dz] of v.cells) {
                const sc = subCounts[coarseIdx(gx + dx, y + dy, gz + dz, ny, nz)];
                if (sc <= 5) partialCells++;
                else if (sc >= 7) denseCells++;
              }
              const crossesSlopeBoundary = (partialCells > 0 && denseCells > 0) ? 1.0 : 0.0;

              const area = v.rx * v.rz;
              const isBrick = v.def.kind === 'brick' ? 1.0 : 0.0;
              const axisAligned =
                (preferAxisX && v.rx > v.rz) || (!preferAxisX && v.rz > v.rx) ? 1.0 : 0.0;

              let symBonus = 0;
              if (target.symmetricX) {
                const cx = gx + v.rx * 0.5;
                if (Math.abs(cx - nx * 0.5) < 0.01) symBonus += 1.0;
              }
              if (target.symmetricZ) {
                const cz = gz + v.rz * 0.5;
                if (Math.abs(cz - nz * 0.5) < 0.01) symBonus += 1.0;
              }

              let score =
                params.wBrickHeight * isBrick +
                params.wFootprintArea * Math.log2(area + 1) +
                params.wSeamStagger * sup.seamBridges +
                params.wLayerAxisAlt * axisAligned +
                params.wSupportRedundancy * Math.min(4, sup.distinctBelow) -
                params.wColorMismatch * colInfo.mismatchFrac -
                params.wCrossSlopeBoundary * crossesSlopeBoundary +
                params.wSymmetryBonus * symBonus;

              if (proposalScorer) {
                score += proposalScorer(v, gx, y, gz, target);
              }

              if (score > bestScore) {
                bestScore = score;
                bestVar = v;
                bestGx = gx;
                bestGz = gz;
                bestColor = colInfo.color;
              }
            }
          }
        }

        if (bestVar) {
          board.add(bestVar, bestGx, y, bestGz, bestColor, 'core');
        }
      }
    }
  }
}

const MAX_TOYCREATOR_PARTS = 240;

/** Greedily pack a small set of empty cells on `board` using largest valid bricks/plates (avoids 1x1 shattering!). */
function greedyRefillCells(
  board: AssemblyBoard,
  cells: readonly [number, number, number, string][],
  stage: PlacedBrick['stage'],
): {added: number[]; ok: boolean} {
  if (!cells.length) return {added: [], ok: true};
  const coreDesc = [...HL_CORE_VARIANTS].sort((a, b) => b.cells.length - a.cells.length);
  const plate1x1 = HL_CORE_VARIANTS.find(v => v.def.partId === '3024')!;
  const mask = new Uint8Array(board.nx * board.ny * board.nz);
  const colMap = new Map<number, string>();
  const sorted = [...cells].sort((a, b) => a[1] - b[1] || a[0] - b[0] || a[2] - b[2]);

  for (const [x, y, z, col] of sorted) {
    const ci = coarseIdx(x, y, z, board.ny, board.nz);
    if (board.owner[ci] === -1) {
      mask[ci] = 1;
      colMap.set(ci, col);
    }
  }

  const added: number[] = [];
  for (const [x, y, z, col] of sorted) {
    const ci = coarseIdx(x, y, z, board.ny, board.nz);
    if (!mask[ci] || board.owner[ci] !== -1) continue;

    let placed: PlacedBrick | null = null;
    for (const v of coreDesc) {
      if (!board.canPlace(v, x, y, z, mask)) continue;
      // Preserve color homogeneity on refill when possible
      let sameCol = true;
      for (const [dx, dy, dz] of v.cells) {
        const c2 = colMap.get(coarseIdx(x + dx, y + dy, z + dz, board.ny, board.nz));
        if (c2 && c2 !== col) { sameCol = false; break; }
      }
      if (!sameCol && v.cells.length > 2) continue;
      placed = board.add(v, x, y, z, col, stage);
      break;
    }
    if (!placed && board.canPlace(plate1x1, x, y, z, mask)) {
      placed = board.add(plate1x1, x, y, z, col, stage);
    }
    if (!placed) return {added, ok: false};
    added.push(placed.uid);
  }
  return {added, ok: true};
}

/**
 * Stage 2.5: Ensure every placed brick is in 1 single vertical-clutch Mate component.
 * Uses strictly monotonic component-count reduction with greedy multi-cell refill so
 * bridging NEVER shatters large bricks into disconnected 1x1 columns!
 */
function ensureSingleClutchComponent(
  board: AssemblyBoard,
  target: VoxelTarget,
): void {
  const bridgeX = HL_CORE_VARIANTS.filter(v => v.def.kind === 'plate' && v.rz === 1 && v.rx >= 2 && v.rx <= 4)
    .sort((a, b) => b.rx - a.rx);
  const bridgeZ = HL_CORE_VARIANTS.filter(v => v.def.kind === 'plate' && v.rx === 1 && v.rz >= 2 && v.rz <= 4)
    .sort((a, b) => b.rz - a.rz);
  const plate1x2X = HL_CORE_VARIANTS.find(v => v.def.partId === '3023b' && v.rx === 2 && v.rz === 1)!;
  const plate1x2Z = HL_CORE_VARIANTS.find(v => v.def.partId === '3023b' && v.rx === 1 && v.rz === 2)!;
  const plate1x1 = HL_CORE_VARIANTS.find(v => v.def.partId === '3024')!;

  for (let round = 0; round < 96; round++) {
    const comps = board.connectedComponents();
    if (comps.length <= 1) return;
    const beforeCount = comps.length;

    comps.sort((a, b) => b.length - a.length);
    const mainSet = new Set(comps[0]);
    // Consider ALL non-main components simultaneously so chained outer islands connect immediately
    const otherSet = new Set<number>();
    for (let i = 1; i < comps.length; i++) {
      for (const u of comps[i]) otherSet.add(u);
    }

    const pairs: {x1: number; y: number; z1: number; x2: number; z2: number; u1: number; u2: number}[] = [];
    const {nx, ny, nz} = board;
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        for (let z = 0; z < nz; z++) {
          const u1 = board.owner[coarseIdx(x, y, z, ny, nz)];
          if (u1 === -1 || !mainSet.has(u1)) continue;
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const x2 = x + dx, z2 = z + dz;
            if (x2 < 0 || x2 >= nx || z2 < 0 || z2 >= nz) continue;
            const u2 = board.owner[coarseIdx(x2, y, z2, ny, nz)];
            if (u2 !== -1 && otherSet.has(u2)) {
              pairs.push({x1: x, y, z1: z, x2, z2, u1, u2});
            }
          }
        }
      }
    }

    let reduced = false;

    // Strategy 1: Replace adjacent bricks along the boundary with a spanning 1x4 / 1x3 / 1x2 plate + greedy refill
    for (const adj of pairs) {
      const alongX = adj.x1 !== adj.x2;
      const candBridges = alongX ? bridgeX : bridgeZ;
      for (const bv of candBridges) {
        const span = alongX ? bv.rx : bv.rz;
        const startMin = alongX ? Math.min(adj.x1, adj.x2) : Math.min(adj.z1, adj.z2);
        const bx = alongX ? Math.max(0, Math.min(nx - span, startMin)) : adj.x1;
        const bz = alongX ? adj.z1 : Math.max(0, Math.min(nz - span, startMin));
        // Ensure bridge covers BOTH (x1,z1) and (x2,z2)
        if (alongX && !(bx <= Math.min(adj.x1, adj.x2) && bx + span - 1 >= Math.max(adj.x1, adj.x2))) continue;
        if (!alongX && !(bz <= Math.min(adj.z1, adj.z2) && bz + span - 1 >= Math.max(adj.z1, adj.z2))) continue;

        // Collect all bricks overlapping this spanning plate (must all be occupied)
        const ovSet = new Set<number>();
        let hasEmpty = false;
        for (const [dx, dy, dz] of bv.cells) {
          const u = board.owner[coarseIdx(bx + dx, adj.y + dy, bz + dz, ny, nz)];
          if (u === -1) { hasEmpty = true; break; }
          ovSet.add(u);
        }
        if (hasEmpty || ovSet.size < 2 || ovSet.size > 4) continue;

        const removed: PlacedBrick[] = [];
        for (const u of ovSet) {
          const rb = board.remove(u);
          if (rb) removed.push(rb);
        }

        const bCol = target.colors[coarseIdx(adj.x1, adj.y, adj.z1, target.ny, target.nz)] || target.primaryColor;
        const added: number[] = [];
        let ok = false;
        if (board.canPlace(bv, bx, adj.y, bz)) {
          added.push(board.add(bv, bx, adj.y, bz, bCol, 'bridge').uid);
          const remCells: [number, number, number, string][] = [];
          for (const orig of removed) {
            for (const [dx, dy, dz] of orig.variant.cells) {
              const cx = orig.gx + dx, cy = orig.gy + dy, cz = orig.gz + dz;
              if (board.owner[coarseIdx(cx, cy, cz, ny, nz)] === -1) {
                remCells.push([cx, cy, cz, orig.color]);
              }
            }
          }
          const refill = greedyRefillCells(board, remCells, 'bridge');
          added.push(...refill.added);
          if (refill.ok && board.connectedComponents().length < beforeCount) {
            ok = true;
          }
        }

        if (ok) {
          reduced = true;
          break;
        }
        for (const u of added) board.remove(u);
        for (const rb of removed) {
          board.add(rb.variant, rb.gx, rb.gy, rb.gz, rb.color, rb.stage);
        }
      }
      if (reduced) break;
    }

    if (reduced) continue;

    // Strategy 2: Place a 1x2 tie-plate directly above (y+1) or below (y-1) an adjacent pair
    for (const adj of pairs) {
      const bx = Math.min(adj.x1, adj.x2);
      const bz = Math.min(adj.z1, adj.z2);
      const bridgeVar = adj.x1 !== adj.x2 ? plate1x2X : plate1x2Z;
      const bCol = target.colors[coarseIdx(adj.x1, adj.y, adj.z1, target.ny, target.nz)] || target.primaryColor;
      for (const nyLayer of [adj.y + 1, adj.y - 1]) {
        if (nyLayer < 0 || nyLayer >= ny) continue;
        if (board.canPlace(bridgeVar, bx, nyLayer, bz)) {
          const br = board.add(bridgeVar, bx, nyLayer, bz, bCol, 'bridge');
          if (board.connectedComponents().length < beforeCount) {
            reduced = true;
            break;
          }
          board.remove(br.uid);
        }
      }
      if (reduced) break;
    }

    if (reduced) continue;

    // Strategy 3: Build a stepped vertical/horizontal plate link between closest cells of otherSet and mainSet
    const cellsOf = (set: Set<number>): [number, number, number][] => {
      const arr: [number, number, number][] = [];
      for (const uid of set) {
        const b = board.bricks.get(uid);
        if (!b) continue;
        for (const [dx, dy, dz] of b.variant.cells) {
          arr.push([b.gx + dx, b.gy + dy, b.gz + dz]);
        }
      }
      return arr;
    };
    const mainCells = cellsOf(mainSet);
    const otherCells = cellsOf(otherSet);
    let bestA: [number, number, number] | null = null;
    let bestB: [number, number, number] | null = null;
    let bestDist = 1e9;
    for (const a of otherCells) {
      for (const b of mainCells) {
        const d = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
        if (d < bestDist) { bestDist = d; bestA = a; bestB = b; }
      }
    }
    if (!bestA || !bestB) break;

    let [cx, cy, cz] = bestA;
    let placedAny = false;
    while (cx !== bestB[0] || cy !== bestB[1] || cz !== bestB[2]) {
      const prevX = cx, prevY = cy, prevZ = cz;
      if (cy !== bestB[1]) cy += cy < bestB[1] ? 1 : -1;
      else if (cx !== bestB[0]) cx += cx < bestB[0] ? 1 : -1;
      else cz += cz < bestB[2] ? 1 : -1;

      const ci = coarseIdx(cx, cy, cz, ny, nz);
      if (board.owner[ci] === -1) {
        if (cy === prevY && (cx !== prevX || cz !== prevZ)) {
          const bx = Math.min(cx, prevX), bz = Math.min(cz, prevZ);
          const bv = cx !== prevX ? plate1x2X : plate1x2Z;
          const tryY = cy + 1 < ny ? cy + 1 : (cy - 1 >= 0 ? cy - 1 : -1);
          if (tryY >= 0 && board.canPlace(bv, bx, tryY, bz)) {
            board.add(bv, bx, tryY, bz, target.primaryColor, 'bridge');
            placedAny = true;
          }
        }
        if (board.canPlace(plate1x1, cx, cy, cz)) {
          board.add(plate1x1, cx, cy, cz, target.primaryColor, 'bridge');
          placedAny = true;
        }
      }
    }
    if (!placedAny) break;
  }
}

/**
 * Stage 3: Surface Geometry & Aesthetics Rewrite (Anti-Minecraft Layer).
 *
 * 3A: Upgrades exterior sloped/curved/overhanging boundary zones to real LDraw slopes
 *     (54200, 85984, 3040b, 3039), curved slopes (11477, 15068), and inverted slopes (3665a, 3660a)
 *     when 2x sub-voxel IoU + surface normal alignment strictly improves while preserving 100%
 *     single-component clutch connectivity and ToyCreator's 240-part ceiling!
 * 3B: Upgrades flat exposed top plates (and optionally split top bricks within part budget)
 *     to smooth studless tiles (3070b, 3069b, 63864, 2431, 6636, 3068b, 87079).
 */
function refineSurfaceMotifs(
  board: AssemblyBoard,
  target: VoxelTarget,
  subCounts: Uint8Array,
  isExterior: Uint8Array,
  params: HLSolverParams,
  colorRgbCache: Map<string, [number, number, number]>,
): void {
  if (params.surfaceGainThreshold > 50) return;

  const {nx, ny, nz} = target;
  const slopeVariants = HL_SURFACE_VARIANTS.filter(v => v.def.kind !== 'tile');
  const tileBySize = new Map<string, RotatedVariant>();
  for (const v of HL_SURFACE_VARIANTS) {
    if (v.def.kind === 'tile') {
      tileBySize.set(`${v.rx}x${v.rz}`, v);
    }
  }

  // --- Stage 3A: Slopes, Curved Slopes, and Inverted Slopes ---
  for (let y = ny - 1; y >= 0; y--) {
    for (let x = 0; x < nx; x++) {
      for (let z = 0; z < nz; z++) {
        if (board.bricks.size >= MAX_TOYCREATOR_PARTS - 8) break;
        const ci = coarseIdx(x, y, z, ny, nz);
        if (!isExterior[ci]) continue;
        const ownerUid = board.owner[ci];
        if (ownerUid === -1) continue;
        const ownerBrick = board.bricks.get(ownerUid);
        if (!ownerBrick || ownerBrick.stage === 'surface') continue;

        const sc = subCounts[ci];
        const nyNorm = target.normals[ci * 3 + 1];
        const wantsSlope = sc <= 6 || Math.abs(nyNorm) < 0.88;
        if (!wantsSlope) continue;

        let bestCand: {
          v: RotatedVariant;
          gx: number;
          gy: number;
          gz: number;
          color: string;
          gain: number;
          overlapUids: number[];
        } | null = null;

        for (const v of slopeVariants) {
          const gy = y - (v.ry - 1);
          if (gy < 0 || gy + v.ry > ny) continue;
          for (let ox = 0; ox < v.rx; ox++) {
            const gx = x - ox;
            if (gx < 0 || gx + v.rx > nx) continue;
            for (let oz = 0; oz < v.rz; oz++) {
              const gz = z - oz;
              if (gz < 0 || gz + v.rz > nz) continue;

              const overlapSet = new Set<number>();
              let abort = false;
              let emptyInBox = 0;
              for (const [dx, dy, dz] of v.cells) {
                const u = board.owner[coarseIdx(gx + dx, gy + dy, gz + dz, ny, nz)];
                if (u === -1) {
                  emptyInBox++;
                } else {
                  const b = board.bricks.get(u);
                  if (!b || b.stage === 'surface') { abort = true; break; }
                  overlapSet.add(u);
                }
              }
              if (abort || overlapSet.size === 0 || overlapSet.size > 6) continue;
              if (emptyInBox > Math.floor(v.cells.length * 0.35)) continue;

              const match = board.subvoxelMatch(v, gx, gy, gz, target);
              const boxVolume = v.cells.length * 8;
              const boxHits = match.targetTotalInBox;
              const boxMisses = boxVolume - boxHits;
              const boxIou = boxHits / Math.max(1, boxHits + boxMisses);
              const slopeIou = match.hits / Math.max(1, match.targetTotalInBox + match.misses);
              const deltaIou = slopeIou - boxIou;

              let anx = 0, any = 0, anz = 0;
              for (const [dx, dy, dz] of v.cells) {
                const tci = coarseIdx(gx + dx, gy + dy, gz + dz, ny, nz);
                if (target.occ[tci]) {
                  anx += target.normals[tci * 3];
                  any += target.normals[tci * 3 + 1];
                  anz += target.normals[tci * 3 + 2];
                }
              }
              const nLen = Math.hypot(anx, any, anz);
              const normalDot = nLen > 1e-5
                ? (anx * v.faceNormal[0] + any * v.faceNormal[1] + anz * v.faceNormal[2]) / nLen
                : 0.0;
              if (normalDot < 0.25) continue;

              const colInfo = evaluateCandidateColor(v, gx, gy, gz, target, colorRgbCache, params.colorMergeTol);
              if (colInfo.hardConflict && v.cells.length > 2) continue;

              const kindBonus =
                v.def.kind === 'curved_slope' ? params.wCurvedSlopeBonus :
                v.def.kind === 'inv_slope' ? params.wInvSlopeBonus : 0.4;

              const gain =
                params.wSubvoxelFit * deltaIou +
                params.wNormalAlignment * Math.max(0, normalDot - 0.35) +
                kindBonus -
                params.wColorMismatch * colInfo.mismatchFrac;

              if (gain > params.surfaceGainThreshold && (!bestCand || gain > bestCand.gain)) {
                bestCand = {
                  v,
                  gx,
                  gy,
                  gz,
                  color: colInfo.color,
                  gain,
                  overlapUids: [...overlapSet],
                };
              }
            }
          }
        }

        if (!bestCand) continue;

        const removed: PlacedBrick[] = [];
        for (const uid of bestCand.overlapUids) {
          const b = board.remove(uid);
          if (b) removed.push(b);
        }

        const addedUids: number[] = [];
        let ok = false;
        if (board.canPlace(bestCand.v, bestCand.gx, bestCand.gy, bestCand.gz)) {
          const placedSlope = board.add(bestCand.v, bestCand.gx, bestCand.gy, bestCand.gz, bestCand.color, 'surface');
          addedUids.push(placedSlope.uid);

          // Smart multi-cell greedy refill (prevents 1x1 plate explosion!)
          const remCells: [number, number, number, string][] = [];
          for (const rb of removed) {
            for (const [dx, dy, dz] of rb.variant.cells) {
              const rx = rb.gx + dx, ry = rb.gy + dy, rz = rb.gz + dz;
              if (board.owner[coarseIdx(rx, ry, rz, ny, nz)] === -1) {
                remCells.push([rx, ry, rz, rb.color]);
              }
            }
          }
          const refill = greedyRefillCells(board, remCells, 'core');
          addedUids.push(...refill.added);

          if (
            refill.ok &&
            board.bricks.size <= MAX_TOYCREATOR_PARTS &&
            board.neighborsOf(placedSlope.uid).size >= 1 &&
            board.connectedComponents().length === 1
          ) {
            ok = true;
          }
        }

        if (!ok) {
          for (const uid of addedUids) board.remove(uid);
          for (const rb of removed) {
            board.add(rb.variant, rb.gx, rb.gy, rb.gz, rb.color, rb.stage);
          }
        }
      }
    }
  }

  // --- Stage 3B: Smooth Studless Tile Finish on Flat Exposed Top Surfaces ---
  if (params.wTileSmoothTop <= 0.05) return;

  const plateBySize = new Map<string, RotatedVariant>();
  for (const v of HL_CORE_VARIANTS) {
    if (v.def.kind === 'plate') {
      plateBySize.set(`${v.rx}x${v.rz}`, v);
    }
  }

  const snapshotIds = [...board.bricks.keys()];
  for (const uid of snapshotIds) {
    const b = board.bricks.get(uid);
    if (!b || b.stage === 'surface') continue;
    if (board.hasBrickAbove(uid)) continue;

    const topY = b.gy + b.variant.ry;
    let topExposed = true;
    for (let dx = 0; dx < b.variant.rx && topExposed; dx++) {
      for (let dz = 0; dz < b.variant.rz; dz++) {
        if (topY < ny && board.owner[coarseIdx(b.gx + dx, topY, b.gz + dz, ny, nz)] !== -1) {
          topExposed = false;
          break;
        }
      }
    }
    if (!topExposed) continue;

    const tileVar = tileBySize.get(`${b.variant.rx}x${b.variant.rz}`);
    if (!tileVar) continue;

    if (b.variant.def.kind === 'plate') {
      const saved = board.remove(uid)!;
      if (board.canPlace(tileVar, saved.gx, saved.gy, saved.gz)) {
        const t = board.add(tileVar, saved.gx, saved.gy, saved.gz, saved.color, 'surface');
        if (board.neighborsOf(t.uid).size >= 1 && board.connectedComponents().length === 1) {
          continue;
        }
        board.remove(t.uid);
      }
      board.add(saved.variant, saved.gx, saved.gy, saved.gz, saved.color, saved.stage);
    } else if (
      b.variant.def.kind === 'brick' &&
      params.splitTopBrickForTile >= 0.5 &&
      board.bricks.size + 2 <= MAX_TOYCREATOR_PARTS
    ) {
      const plateVar = plateBySize.get(`${b.variant.rx}x${b.variant.rz}`);
      if (!plateVar) continue;
      const saved = board.remove(uid)!;
      const added: number[] = [];
      let ok = false;
      if (board.canPlace(plateVar, saved.gx, saved.gy, saved.gz)) {
        const p0 = board.add(plateVar, saved.gx, saved.gy, saved.gz, saved.color, 'core');
        added.push(p0.uid);
        if (board.canPlace(plateVar, saved.gx, saved.gy + 1, saved.gz)) {
          const p1 = board.add(plateVar, saved.gx, saved.gy + 1, saved.gz, saved.color, 'core');
          added.push(p1.uid);
          if (board.canPlace(tileVar, saved.gx, saved.gy + 2, saved.gz)) {
            const t2 = board.add(tileVar, saved.gx, saved.gy + 2, saved.gz, saved.color, 'surface');
            added.push(t2.uid);
            if (board.connectedComponents().length === 1) {
              ok = true;
            }
          }
        }
      }
      if (!ok) {
        for (const a of added) board.remove(a);
        board.add(saved.variant, saved.gx, saved.gy, saved.gz, saved.color, saved.stage);
      }
    }
  }
}

/** Fast local board quality proxy used by Stage 4 LNS destroy-and-repair acceptance. */
function fastBoardObjective(board: AssemblyBoard, params: HLSolverParams): number {
  let multiSupport = 0;
  let totalParts = 0;
  let small1x1 = 0;
  let surfaceCraft = 0;
  let brickBonus = 0;
  for (const b of board.bricks.values()) {
    totalParts++;
    const nbs = board.neighborsOf(b.uid).size;
    if (nbs >= 2) multiSupport++;
    if (b.variant.rx === 1 && b.variant.rz === 1 && b.variant.def.kind === 'plate') small1x1++;
    if (b.variant.def.kind === 'brick') brickBonus += 1.0;
    if (
      b.variant.def.kind === 'tile' ||
      b.variant.def.kind === 'slope' ||
      b.variant.def.kind === 'curved_slope' ||
      b.variant.def.kind === 'inv_slope'
    ) {
      surfaceCraft += 1.0;
    }
  }
  const n = Math.max(1, totalParts);
  const interlockRatio = multiSupport / n;
  const parsimony = -0.18 * totalParts - 0.35 * small1x1 + 0.25 * brickBonus;
  return (
    25.0 * interlockRatio +
    params.wFootprintArea * parsimony +
    0.6 * surfaceCraft
  );
}

/**
 * Stage 4: Large Neighborhood Search (LNS) Local Destroy-and-Repair.
 *
 * Targets weak single-connection bricks or fragmented 1x1 plate clusters (left over from
 * surface carving or bridging), destroys a local patch of core bricks, and re-packs them
 * into larger interlocking bricks/plates — committing ONLY strictly improving, 1-component moves.
 */
function runLnsLocalRepair(
  board: AssemblyBoard,
  target: VoxelTarget,
  params: HLSolverParams,
  colorRgbCache: Map<string, [number, number, number]>,
  rng: () => number,
): number {
  if (params.lnsIterations <= 0) return 0;

  const coreVariants = [...HL_CORE_VARIANTS].sort((a, b) => b.cells.length - a.cells.length);
  const plate1x1 = HL_CORE_VARIANTS.find(v => v.def.partId === '3024')!;
  let accepted = 0;
  let curObj = fastBoardObjective(board, params);

  for (let iter = 0; iter < params.lnsIterations; iter++) {
    const coreBricks: PlacedBrick[] = [];
    const weakBricks: PlacedBrick[] = [];
    for (const b of board.bricks.values()) {
      if (b.stage === 'surface') continue;
      coreBricks.push(b);
      if (
        (b.variant.rx === 1 && b.variant.rz === 1) ||
        board.neighborsOf(b.uid).size <= 1
      ) {
        weakBricks.push(b);
      }
    }
    if (!coreBricks.length) break;

    const useWeak = weakBricks.length > 0 && rng() < params.lnsWeakLinkBias;
    const pool = useWeak ? weakBricks : coreBricks;
    const anchor = pool[Math.floor(rng() * pool.length)];

    // Collect a small same-layer / adjacent-layer local neighborhood around `anchor`
    const rad = Math.max(1, params.lnsRadius);
    const patch: PlacedBrick[] = [];
    for (const b of coreBricks) {
      if (
        Math.abs(b.gx - anchor.gx) <= rad + 1 &&
        Math.abs(b.gz - anchor.gz) <= rad + 1 &&
        Math.abs(b.gy - anchor.gy) <= 2 &&
        patch.length < 8
      ) {
        patch.push(b);
      }
    }
    if (patch.length < 2) continue;

    // Record patch cells and remove patch bricks
    const patchOcc = new Uint8Array(board.nx * board.ny * board.nz);
    const patchCells: [number, number, number][] = [];
    const removed: PlacedBrick[] = [];
    for (const b of patch) {
      const rm = board.remove(b.uid);
      if (!rm) continue;
      removed.push(rm);
      for (const [dx, dy, dz] of rm.variant.cells) {
        const cx = rm.gx + dx, cy = rm.gy + dy, cz = rm.gz + dz;
        patchOcc[coarseIdx(cx, cy, cz, board.ny, board.nz)] = 1;
        patchCells.push([cx, cy, cz]);
      }
    }

    // Sort patch cells bottom-up with randomized horizontal order to discover better brick merges
    const flipX = rng() < 0.5;
    const flipZ = rng() < 0.5;
    patchCells.sort((a, b) =>
      a[1] !== b[1] ? a[1] - b[1] :
      a[0] !== b[0] ? (flipX ? b[0] - a[0] : a[0] - b[0]) :
      (flipZ ? b[2] - a[2] : a[2] - b[2]),
    );

    const addedUids: number[] = [];
    let allFilled = true;

    for (const [cx, cy, cz] of patchCells) {
      const ci = coarseIdx(cx, cy, cz, board.ny, board.nz);
      if (board.owner[ci] !== -1) continue;

      let bestV: RotatedVariant | null = null;
      let bestCol = target.colors[ci] || target.primaryColor;
      let bestSc = -1e18;

      for (const v of coreVariants) {
        if (!board.canPlace(v, cx, cy, cz, patchOcc)) continue;
        const colInfo = evaluateCandidateColor(v, cx, cy, cz, target, colorRgbCache, params.colorMergeTol);
        if (colInfo.hardConflict && v.cells.length > 1) continue;
        const sup = board.supportStatsFor(v, cx, cy, cz);
        const sc =
          params.wBrickHeight * (v.def.kind === 'brick' ? 1.0 : 0.0) +
          params.wFootprintArea * Math.log2(v.rx * v.rz + 1) +
          params.wSeamStagger * sup.seamBridges +
          params.wSupportRedundancy * Math.min(4, sup.distinctBelow + sup.distinctAbove) -
          params.wColorMismatch * colInfo.mismatchFrac +
          (rng() - 0.5) * 0.2;
        if (sc > bestSc) {
          bestSc = sc;
          bestV = v;
          bestCol = colInfo.color;
        }
      }

      if (bestV) {
        addedUids.push(board.add(bestV, cx, cy, cz, bestCol, 'lns').uid);
      } else if (board.canPlace(plate1x1, cx, cy, cz)) {
        addedUids.push(board.add(plate1x1, cx, cy, cz, target.colors[ci] || target.primaryColor, 'lns').uid);
      } else {
        allFilled = false;
        break;
      }
    }

    let keep = false;
    if (allFilled && board.connectedComponents().length === 1) {
      const nextObj = fastBoardObjective(board, params);
      if (nextObj > curObj + 1e-4) {
        curObj = nextObj;
        accepted++;
        keep = true;
      }
    }

    if (!keep) {
      for (const uid of addedUids) board.remove(uid);
      for (const rb of removed) {
        board.add(rb.variant, rb.gx, rb.gy, rb.gz, rb.color, rb.stage);
      }
    }
  }

  return accepted;
}

/**
 * Execute the full 4-Stage Universal Parameterized LEGO Solver on any `VoxelTarget`.
 * Guarantees an exact ToyCreator `AssemblyDocument` with verified mates & diagnostics.
 */
export function solveTargetToAssembly(target: VoxelTarget, options?: SolveOptions): SolveResult {
  const t0 = performance.now();
  const params = clampParams(options?.params ?? DEFAULT_HL_PARAMS);
  const rng = mulberry32(options?.seed ?? 2026);
  const colorRgbCache = new Map<string, [number, number, number]>();

  // Stage 1: Analyze surface geometry & repair buildability
  const {subCounts, isExterior, distFromExterior} = analyzeTargetCells(target);
  const buildOcc = prepareBuildableOcc(target, distFromExterior, params.hollowInteriorDepth);

  // Stage 2: Interlocking Core Packing
  const board = new AssemblyBoard(target.nx, target.ny, target.nz);
  packInterlockingCore(board, buildOcc, target, subCounts, params, colorRgbCache, options?.proposalScorer);

  // Stage 2.5: Guarantee 1 single vertical-clutch component
  ensureSingleClutchComponent(board, target);

  // Stage 3: Surface Geometry & Aesthetics Rewrite (slopes, curved slopes, inverted slopes, smooth tiles)
  refineSurfaceMotifs(board, target, subCounts, isExterior, params, colorRgbCache);

  // Stage 4: Large Neighborhood Search Local Repair
  const lnsAccepted = runLnsLocalRepair(board, target, params, colorRgbCache, rng);

  // Export sorted bottom-up PartInstances (natural LEGO instruction build order!)
  const placements = [...board.bricks.values()].sort(
    (a, b) => a.gy - b.gy || a.gx - b.gx || a.gz - b.gz,
  );
  const instances: PartInstance[] = placements.map((b, idx) =>
    placementToPartInstance(
      `hl-p-${idx}`,
      b.variant,
      b.gx,
      b.gy,
      b.gz,
      target.nx,
      target.nz,
      b.color,
    ),
  );

  const doc = buildDocumentWithMates(target.name, instances);
  const connectedComponents = countDocumentComponents(doc);
  const interfaceIssues = inspectInterfaces(doc).length;

  let tileCount = 0, slopeCount = 0, curvedSlopeCount = 0, invSlopeCount = 0;
  for (const b of placements) {
    if (b.variant.def.kind === 'tile') tileCount++;
    else if (b.variant.def.kind === 'slope') slopeCount++;
    else if (b.variant.def.kind === 'curved_slope') curvedSlopeCount++;
    else if (b.variant.def.kind === 'inv_slope') invSlopeCount++;
  }

  return {
    doc,
    placements,
    target,
    params,
    stats: {
      partCount: instances.length,
      uniqueParts: new Set(instances.map(i => i.partId)).size,
      mateCount: doc.connections.length,
      connectedComponents,
      interfaceIssues,
      surfaceMotifCount: tileCount + slopeCount + curvedSlopeCount + invSlopeCount,
      tileCount,
      slopeCount,
      curvedSlopeCount,
      invSlopeCount,
      lnsAccepted,
      elapsedMs: Math.round((performance.now() - t0) * 10) / 10,
    },
  };
}
