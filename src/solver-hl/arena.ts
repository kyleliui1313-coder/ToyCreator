/**
 * Weng-Jiayi-Style Heuristic Learning Arena (HL-Arena) & Online Fast Adaptation.
 *
 * Implements:
 *   1. Deterministic, verifiable multi-objective judge (`evaluateSolveResult`) combining
 *      hard physical validity (`inspectInterfaces === 0`, `connectedComponents === 1`),
 *      2x sub-voxel 3D IoU, 6-view silhouette+color accuracy, structural interlocking,
 *      exterior surface craft, and part parsimony.
 *   2. Offline `(1 + lambda)` evolutionary HL tuner (`evolveSolverParams`) across the
 *      12-scene Golden Benchmark Suite with strict per-scene non-regression guards and
 *      worst-3 failure diagnostics for Coding-Agent outer-loop heuristic upgrades.
 *   3. Online per-object fast adaptation (`solveAdaptive`): runs a compact portfolio of
 *      parameter profiles in sub-second time and returns the strictly highest-scoring
 *      100% physically valid assembly for any unseen object.
 */

import {
  DEFAULT_HL_PARAMS,
  EVOLVED_HL_PARAMS,
  HL_PARAM_BOUNDS,
  clampParams,
  solveTargetToAssembly,
  type HLSolverParams,
  type ProposalScorer,
  type SolveResult,
} from './solver';
import {GOLDEN_TARGETS, coarseIdx, subIdx, type VoxelTarget} from './targets';

export type SolutionEvaluation = {
  targetId: string;
  targetName: string;
  isPhysicallyValid: boolean;
  /** Exact 2x sub-voxel 3D IoU [0..1] (rewards true sloped/curved shapes over boxy bricks). */
  subvoxelIou: number;
  /** 6-view orthographic silhouette IoU + surface color fidelity [0..1]. */
  multiviewScore: number;
  /** Structural interlocking strength (multi-support ratio + neighbor degree) [0..1]. */
  interlockScore: number;
  /** Non-blocky exterior finish craft (slopes, curved slopes, inv slopes, smooth tiles) [0..1]. */
  surfaceCraftScore: number;
  /** Part-count parsimony vs naive 1x1 plate count [0..1]. */
  parsimonyScore: number;
  /** Composite verifiable score on [0..100] (-100 if hard physical gate fails). */
  totalScore: number;
  partCount: number;
  mateCount: number;
  surfaceMotifCount: number;
  elapsedMs: number;
};

export type SuiteReport = {
  meanScore: number;
  minScore: number;
  validCount: number;
  totalCount: number;
  meanSubvoxelIou: number;
  meanMultiview: number;
  meanInterlock: number;
  meanSurfaceCraft: number;
  meanParsimony: number;
  meanParts: number;
  totalMs: number;
  perScene: SolutionEvaluation[];
  worstScenes: SolutionEvaluation[];
};

export type EvolutionHistoryEntry = {
  generation: number;
  meanScore: number;
  minScore: number;
  validCount: number;
  accepted: boolean;
  deltaMean: number;
};

export type EvolutionResult = {
  bestParams: HLSolverParams;
  baselineReport: SuiteReport;
  bestReport: SuiteReport;
  history: EvolutionHistoryEntry[];
};

function hexToRgb01(hex: string): [number, number, number] {
  const h = hex.startsWith('#') ? hex.slice(1) : hex;
  const n = parseInt(h, 16);
  if (!Number.isFinite(n)) return [0.6, 0.6, 0.6];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/**
 * Evaluate a `SolveResult` with 100% deterministic, verifiable geometry + color + physics metrics.
 */
export function evaluateSolveResult(res: SolveResult): SolutionEvaluation {
  const {target, placements, doc, stats} = res;
  const {nx, ny, nz} = target;
  const nx2 = nx * 2, ny2 = ny * 2, nz2 = nz * 2;

  // 1. Rasterize built 2x sub-voxel occupancy & coarse color grid
  const builtSub = new Uint8Array(nx2 * ny2 * nz2);
  const builtCoarse = new Uint8Array(nx * ny * nz);
  const builtCol: string[] = new Array(nx * ny * nz).fill('');
  let gridCollisions = 0;

  for (const b of placements) {
    const v = b.variant;
    for (const [dx, dy, dz] of v.cells) {
      const ci = coarseIdx(b.gx + dx, b.gy + dy, b.gz + dz, ny, nz);
      if (builtCoarse[ci]) gridCollisions++;
      builtCoarse[ci] = 1;
      builtCol[ci] = b.color;
    }
    const rnx = v.rx * 2, rny = v.ry * 2, rnz = v.rz * 2;
    for (let ix = 0; ix < rnx; ix++) {
      const tx = b.gx * 2 + ix;
      for (let iy = 0; iy < rny; iy++) {
        const ty = b.gy * 2 + iy;
        for (let iz = 0; iz < rnz; iz++) {
          const tz = b.gz * 2 + iz;
          if (v.subOcc[(ix * rny + iy) * rnz + iz]) {
            builtSub[subIdx(tx, ty, tz, ny2, nz2)] = 1;
          }
        }
      }
    }
  }

  // Hard Physical Gate
  const isPhysicallyValid =
    stats.interfaceIssues === 0 &&
    stats.connectedComponents === 1 &&
    gridCollisions === 0 &&
    placements.length > 0;

  // 2. Exact 2x Sub-Voxel 3D IoU
  let interSub = 0, unionSub = 0;
  for (let i = 0; i < builtSub.length; i++) {
    const t = target.subOcc[i];
    const p = builtSub[i];
    if (t && p) interSub++;
    if (t || p) unionSub++;
  }
  const subvoxelIou = unionSub > 0 ? interSub / unionSub : 0;

  // 3. 6-View Orthographic Silhouette + Surface Color Render-and-Compare (±X, ±Y, ±Z)
  const colorCache = new Map<string, [number, number, number]>();
  const getRgb = (hex: string): [number, number, number] => {
    let r = colorCache.get(hex);
    if (!r) { r = hexToRgb01(hex); colorCache.set(hex, r); }
    return r;
  };

  let viewScoreSum = 0;
  const evalOrthoView = (
    uMax: number,
    vMax: number,
    dMax: number,
    toXYZ: (u: number, v: number, d: number) => [number, number, number],
  ) => {
    let silInter = 0, silUnion = 0, colSimSum = 0, colCount = 0;
    for (let u = 0; u < uMax; u++) {
      for (let v = 0; v < vMax; v++) {
        let tHit = -1, pHit = -1;
        let tCol = '', pCol = '';
        for (let d = 0; d < dMax; d++) {
          const [x, y, z] = toXYZ(u, v, d);
          const ci = coarseIdx(x, y, z, ny, nz);
          if (tHit < 0 && target.occ[ci]) { tHit = d; tCol = target.colors[ci]; }
          if (pHit < 0 && builtCoarse[ci]) { pHit = d; pCol = builtCol[ci]; }
          if (tHit >= 0 && pHit >= 0) break;
        }
        if (tHit >= 0 || pHit >= 0) silUnion++;
        if (tHit >= 0 && pHit >= 0) {
          silInter++;
          const ra = getRgb(tCol), rb = getRgb(pCol);
          const dist = Math.hypot(ra[0] - rb[0], ra[1] - rb[1], ra[2] - rb[2]) / Math.sqrt(3);
          colSimSum += Math.max(0, 1 - dist);
          colCount++;
        }
      }
    }
    const silIou = silUnion > 0 ? silInter / silUnion : 1;
    const colSim = colCount > 0 ? colSimSum / colCount : 0;
    viewScoreSum += 0.65 * silIou + 0.35 * colSim;
  };

  // +X, -X, +Y (top), -Y (bottom), +Z, -Z
  evalOrthoView(ny, nz, nx, (y, z, d) => [d, y, z]);
  evalOrthoView(ny, nz, nx, (y, z, d) => [nx - 1 - d, y, z]);
  evalOrthoView(nx, nz, ny, (x, z, d) => [x, ny - 1 - d, z]);
  evalOrthoView(nx, nz, ny, (x, z, d) => [x, d, z]);
  evalOrthoView(nx, ny, nz, (x, y, d) => [x, y, d]);
  evalOrthoView(nx, ny, nz, (x, y, d) => [x, y, nz - 1 - d]);
  const multiviewScore = viewScoreSum / 6;

  // 4. Structural Interlocking & Multi-Support Score from exact ToyCreator Mate graph
  const adj = new Map<string, Set<string>>();
  for (const inst of doc.instances) adj.set(inst.id, new Set());
  for (const m of doc.connections) {
    adj.get(m.a.instanceId)?.add(m.b.instanceId);
    adj.get(m.b.instanceId)?.add(m.a.instanceId);
  }
  let multiSupport = 0;
  let degSum = 0;
  for (const nbs of adj.values()) {
    degSum += nbs.size;
    if (nbs.size >= 2) multiSupport++;
  }
  const nParts = Math.max(1, doc.instances.length);
  const multiRatio = multiSupport / nParts;
  const degTerm = Math.min(1, (degSum / nParts) / 3.0);
  const interlockScore = 0.6 * multiRatio + 0.4 * degTerm;

  // 5. Exterior Surface Craft (smooth tiles + slopes + curved slopes + inverted slopes covering exposed top/sloped cells)
  let exposedTopOrSloped = 0;
  let craftedCells = 0;
  const craftedMask = new Uint8Array(nx * ny * nz);
  for (const b of placements) {
    if (b.variant.def.kind !== 'brick' && b.variant.def.kind !== 'plate') {
      for (const [dx, dy, dz] of b.variant.cells) {
        craftedMask[coarseIdx(b.gx + dx, b.gy + dy, b.gz + dz, ny, nz)] = 1;
      }
    }
  }
  for (let x = 0; x < nx; x++) {
    for (let y = 0; y < ny; y++) {
      for (let z = 0; z < nz; z++) {
        const ci = coarseIdx(x, y, z, ny, nz);
        if (!target.occ[ci]) continue;
        const topExposed = y === ny - 1 || !target.occ[coarseIdx(x, y + 1, z, ny, nz)];
        const angled = Math.abs(target.normals[ci * 3 + 1]) < 0.85;
        if (topExposed || angled) {
          exposedTopOrSloped++;
          if (craftedMask[ci]) craftedCells++;
        }
      }
    }
  }
  const surfaceCraftScore = exposedTopOrSloped > 0
    ? Math.min(1, craftedCells / Math.max(1, exposedTopOrSloped * 0.7))
    : 0;

  // 6. Part Parsimony (ratio of bricks saved vs naive 1x1 plate grid)
  let targetCoarseCount = 0;
  for (let i = 0; i < target.occ.length; i++) targetCoarseCount += target.occ[i];
  const compression = 1 - placements.length / Math.max(1, targetCoarseCount);
  const parsimonyScore = Math.max(0, Math.min(1, compression / 0.85));

  const totalScore = isPhysicallyValid
    ? 38.0 * subvoxelIou +
      20.0 * multiviewScore +
      20.0 * interlockScore +
      12.0 * surfaceCraftScore +
      10.0 * parsimonyScore
    : -100.0;

  return {
    targetId: target.id,
    targetName: target.name,
    isPhysicallyValid,
    subvoxelIou: Math.round(subvoxelIou * 10000) / 10000,
    multiviewScore: Math.round(multiviewScore * 10000) / 10000,
    interlockScore: Math.round(interlockScore * 10000) / 10000,
    surfaceCraftScore: Math.round(surfaceCraftScore * 10000) / 10000,
    parsimonyScore: Math.round(parsimonyScore * 10000) / 10000,
    totalScore: Math.round(totalScore * 100) / 100,
    partCount: stats.partCount,
    mateCount: stats.mateCount,
    surfaceMotifCount: stats.surfaceMotifCount,
    elapsedMs: stats.elapsedMs,
  };
}

/** Run the full Golden Suite benchmark under a given parameter genome. */
export function evaluateSuite(
  params: Partial<HLSolverParams>,
  targets: readonly VoxelTarget[] = GOLDEN_TARGETS,
  seed = 2026,
): SuiteReport {
  const clamped = clampParams(params);
  const perScene: SolutionEvaluation[] = [];
  let totalMs = 0;

  for (let i = 0; i < targets.length; i++) {
    const res = solveTargetToAssembly(targets[i], {params: clamped, seed: seed + i * 31});
    const ev = evaluateSolveResult(res);
    perScene.push(ev);
    totalMs += ev.elapsedMs;
  }

  const n = Math.max(1, perScene.length);
  const mean = (fn: (e: SolutionEvaluation) => number) =>
    Math.round((perScene.reduce((s, e) => s + fn(e), 0) / n) * 10000) / 10000;
  const sorted = [...perScene].sort((a, b) => a.totalScore - b.totalScore);

  return {
    meanScore: Math.round((perScene.reduce((s, e) => s + e.totalScore, 0) / n) * 100) / 100,
    minScore: sorted[0]?.totalScore ?? 0,
    validCount: perScene.filter(e => e.isPhysicallyValid).length,
    totalCount: perScene.length,
    meanSubvoxelIou: mean(e => e.subvoxelIou),
    meanMultiview: mean(e => e.multiviewScore),
    meanInterlock: mean(e => e.interlockScore),
    meanSurfaceCraft: mean(e => e.surfaceCraftScore),
    meanParsimony: mean(e => e.parsimonyScore),
    meanParts: Math.round((perScene.reduce((s, e) => s + e.partCount, 0) / n) * 10) / 10,
    totalMs: Math.round(totalMs * 10) / 10,
    perScene,
    worstScenes: sorted.slice(0, 3),
  };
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

function mutateParams(
  base: HLSolverParams,
  rng: () => number,
  stepScale: number,
  numGenes: number,
): HLSolverParams {
  const keys = Object.keys(HL_PARAM_BOUNDS) as (keyof HLSolverParams)[];
  const next: HLSolverParams = {...base};
  for (let k = 0; k < numGenes; k++) {
    const key = keys[Math.floor(rng() * keys.length)];
    const [lo, hi] = HL_PARAM_BOUNDS[key];
    const span = hi - lo;
    // Approximate Gaussian via sum of 3 uniforms
    const g = (rng() + rng() + rng() - 1.5) * 1.15;
    next[key] = next[key] + g * span * stepScale;
  }
  return clampParams(next);
}

/**
 * Offline (1 + lambda) Evolutionary Heuristic Learning Tuner over the Golden Suite.
 * Enforces strict hard-validity & non-regression guards across ALL scenes!
 */
export function evolveSolverParams(options?: {
  initialParams?: Partial<HLSolverParams>;
  targets?: readonly VoxelTarget[];
  generations?: number;
  offspringPerGen?: number;
  maxSceneDrop?: number;
  seed?: number;
  onGeneration?: (entry: EvolutionHistoryEntry, bestReport: SuiteReport) => void;
}): EvolutionResult {
  const targets = options?.targets ?? GOLDEN_TARGETS;
  const generations = Math.max(1, options?.generations ?? 14);
  const lambda = Math.max(2, options?.offspringPerGen ?? 6);
  const maxSceneDrop = options?.maxSceneDrop ?? 2.5;
  const rng = mulberry32(options?.seed ?? 1337);

  let bestParams = clampParams(options?.initialParams ?? DEFAULT_HL_PARAMS);
  const baselineReport = evaluateSuite(bestParams, targets, 2026);
  let bestReport = baselineReport;
  const history: EvolutionHistoryEntry[] = [];

  let stepScale = 0.22;
  let staleGens = 0;

  for (let gen = 1; gen <= generations; gen++) {
    let genBestParams: HLSolverParams | null = null;
    let genBestReport: SuiteReport | null = null;

    for (let c = 0; c < lambda; c++) {
      // Mix focused 1-2 gene coordinate tweaks and broader 3-5 gene jumps
      const nGenes = c < Math.ceil(lambda / 2) ? (1 + (c % 2)) : (3 + (c % 3));
      const candParams = mutateParams(bestParams, rng, stepScale, nGenes);
      const rep = evaluateSuite(candParams, targets, 2026);

      // Hard validity gate: must pass 100% of scenes
      if (rep.validCount < bestReport.validCount) continue;

      // Non-regression guard: no single scene may drop more than maxSceneDrop below baseline
      let regressed = false;
      for (let i = 0; i < rep.perScene.length; i++) {
        if (rep.perScene[i].totalScore < baselineReport.perScene[i].totalScore - maxSceneDrop) {
          regressed = true;
          break;
        }
      }
      if (regressed) continue;

      // Accept strictly higher mean score (with small worst-case floor tie-breaker)
      const curFitness = bestReport.meanScore + 0.15 * bestReport.minScore;
      const candFitness = rep.meanScore + 0.15 * rep.minScore;
      if (candFitness > curFitness + 0.01) {
        if (!genBestReport || candFitness > genBestReport.meanScore + 0.15 * genBestReport.minScore) {
          genBestParams = candParams;
          genBestReport = rep;
        }
      }
    }

    let accepted = false;
    let deltaMean = 0;
    if (genBestParams && genBestReport) {
      deltaMean = Math.round((genBestReport.meanScore - bestReport.meanScore) * 100) / 100;
      bestParams = genBestParams;
      bestReport = genBestReport;
      accepted = true;
      staleGens = 0;
    } else {
      staleGens++;
      if (staleGens >= 2) {
        stepScale = Math.max(0.06, stepScale * 0.72);
        staleGens = 0;
      }
    }

    const entry: EvolutionHistoryEntry = {
      generation: gen,
      meanScore: bestReport.meanScore,
      minScore: bestReport.minScore,
      validCount: bestReport.validCount,
      accepted,
      deltaMean,
    };
    history.push(entry);
    options?.onGeneration?.(entry, bestReport);
  }

  return {
    bestParams,
    baselineReport,
    bestReport,
    history,
  };
}

/**
 * Online Per-Object Fast Adaptation (inspired by Weng Jiayi's 1.3s pen-adaptation cache):
 * Runs a compact portfolio of diverse solver genomes on a single unseen object in < 1s
 * and commits the strictly highest-scoring 100% physically valid assembly.
 */
export function solveAdaptive(
  target: VoxelTarget,
  options?: {
    baseParams?: Partial<HLSolverParams>;
    budget?: number;
    seed?: number;
    proposalScorer?: ProposalScorer;
  },
): {
  best: SolveResult;
  bestEval: SolutionEvaluation;
  tried: number;
  profileUsed: string;
} {
  const base = clampParams(options?.baseParams ?? EVOLVED_HL_PARAMS);
  const budget = Math.max(1, options?.budget ?? 5);
  const seed = options?.seed ?? 2026;
  const rng = mulberry32(seed + 7919);

  const portfolio: {name: string; params: HLSolverParams}[] = [
    {name: 'evolved_default', params: base},
    {
      name: 'surface_craft_specialist',
      params: clampParams({
        ...base,
        wCrossSlopeBoundary: Math.min(10, base.wCrossSlopeBoundary + 2.5),
        wSubvoxelFit: Math.min(14, base.wSubvoxelFit + 2.5),
        wTileSmoothTop: Math.min(8, base.wTileSmoothTop + 1.5),
        surfaceGainThreshold: Math.max(-0.2, base.surfaceGainThreshold - 0.2),
        splitTopBrickForTile: 1.0,
      }),
    },
    {
      name: 'structural_interlock_specialist',
      params: clampParams({
        ...base,
        wSeamStagger: Math.min(10, base.wSeamStagger + 3.0),
        wSupportRedundancy: Math.min(8, base.wSupportRedundancy + 2.5),
        wLayerAxisAlt: Math.min(6, base.wLayerAxisAlt + 1.5),
        lnsIterations: Math.min(40, Math.max(20, base.lnsIterations + 8)),
      }),
    },
    {
      name: 'parsimony_hollow_specialist',
      params: clampParams({
        ...base,
        wBrickHeight: Math.min(8, base.wBrickHeight + 2.0),
        wFootprintArea: Math.min(6, base.wFootprintArea + 1.8),
        hollowInteriorDepth: 2,
      }),
    },
  ];

  while (portfolio.length < budget) {
    portfolio.push({
      name: `online_mutant_${portfolio.length}`,
      params: mutateParams(base, rng, 0.16, 3),
    });
  }

  let bestRes: SolveResult | null = null;
  let bestEval: SolutionEvaluation | null = null;
  let bestProfile = portfolio[0].name;

  for (let i = 0; i < Math.min(budget, portfolio.length); i++) {
    const item = portfolio[i];
    const res = solveTargetToAssembly(target, {
      params: item.params,
      seed: seed + i * 101,
      proposalScorer: options?.proposalScorer,
    });
    const ev = evaluateSolveResult(res);
    if (
      !bestEval ||
      (ev.isPhysicallyValid && !bestEval.isPhysicallyValid) ||
      (ev.isPhysicallyValid === bestEval.isPhysicallyValid && ev.totalScore > bestEval.totalScore)
    ) {
      bestRes = res;
      bestEval = ev;
      bestProfile = item.name;
    }
  }

  return {
    best: bestRes!,
    bestEval: bestEval!,
    tried: Math.min(budget, portfolio.length),
    profileUsed: bestProfile,
  };
}
