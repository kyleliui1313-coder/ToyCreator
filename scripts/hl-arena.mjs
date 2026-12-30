#!/usr/bin/env node
/**
 * ToyCreator Universal HL-Arena CLI:
 *   node scripts/hl-arena.mjs bench    -> Compare Naive Blocky vs Default vs Evolved + real 3D mesh check
 *   node scripts/hl-arena.mjs evolve   -> Run live evolutionary HL optimization over 12 Golden Scenes
 */

import fs from 'node:fs';
import path from 'node:path';
import {build} from 'esbuild';

const root = process.cwd();
const tmpBundle = path.join(root, '.hl-arena-runner.mjs');

// Bundle the TS modules in-memory/temp via esbuild (already installed by Vite) so Node runs directly
await build({
  entryPoints: [path.join(root, 'src/solver-hl/index.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: tmpBundle,
  external: ['three', 'three-mesh-bvh', 'manifold-3d', 'onnxruntime-web'],
});

const hl = await import('file://' + tmpBundle);
const mode = process.argv[2] || 'bench';

function printSuite(title, rep) {
  console.log(`\n=== ${title} ===`);
  console.log(
    `Mean Score: ${rep.meanScore.toFixed(2)} | Min: ${rep.minScore.toFixed(2)} | Valid: ${rep.validCount}/${rep.totalCount} | ` +
    `SubIoU: ${(rep.meanSubvoxelIou * 100).toFixed(1)}% | 6-View: ${(rep.meanMultiview * 100).toFixed(1)}% | ` +
    `Interlock: ${(rep.meanInterlock * 100).toFixed(1)}% | Craft: ${(rep.meanSurfaceCraft * 100).toFixed(1)}% | ` +
    `Parsimony: ${(rep.meanParsimony * 100).toFixed(1)}% | AvgParts: ${rep.meanParts} | Total: ${rep.totalMs.toFixed(0)}ms`
  );
  console.log('Scene                  | Valid | Score | SubIoU | 6View  | Interl | Craft  | Parsim | Parts | Motifs');
  console.log('-----------------------+-------+-------+--------+--------+--------+--------+--------+-------+-------');
  for (const s of rep.perScene) {
    console.log(
      `${s.targetId.padEnd(22)} | ${s.isPhysicallyValid ? '  OK ' : ' FAIL'} | ${s.totalScore.toFixed(2).padStart(5)} | ` +
      `${(s.subvoxelIou * 100).toFixed(1).padStart(5)}% | ${(s.multiviewScore * 100).toFixed(1).padStart(5)}% | ` +
      `${(s.interlockScore * 100).toFixed(1).padStart(5)}% | ${(s.surfaceCraftScore * 100).toFixed(1).padStart(5)}% | ` +
      `${(s.parsimonyScore * 100).toFixed(1).padStart(5)}% | ${String(s.partCount).padStart(5)} | ${String(s.surfaceMotifCount).padStart(6)}`
    );
  }
  console.log('Worst-3 Diagnostic Targets:', rep.worstScenes.map(w => `${w.targetId}(${w.totalScore.toFixed(1)})`).join(', '));
}

try {
  if (mode === 'evolve') {
    const gens = Number(process.argv[3] || 18);
    const lambda = Number(process.argv[4] || 8);
    console.log(`Running HL-Arena Evolution: ${gens} generations x ${lambda} offspring across ${hl.GOLDEN_TARGETS.length} Golden Scenes...`);
    const naiveRep = hl.evaluateSuite(hl.NAIVE_BLOCKY_PARAMS);
    printSuite('0. Naive Blocky Baseline (Pure Bricks/Plates, No Surface/LNS)', naiveRep);

    const evo = hl.evolveSolverParams({
      initialParams: hl.DEFAULT_HL_PARAMS,
      generations: gens,
      offspringPerGen: lambda,
      maxSceneDrop: 2.0,
      seed: 2026,
      onGeneration: (entry) => {
        const mark = entry.accepted ? `ACCEPT (+${entry.deltaMean.toFixed(2)})` : 'keep';
        console.log(`  Gen ${String(entry.generation).padStart(2)}: mean=${entry.meanScore.toFixed(2)} min=${entry.minScore.toFixed(2)} valid=${entry.validCount}/${hl.GOLDEN_TARGETS.length} [${mark}]`);
      },
    });
    printSuite('1. Default 4-Stage Genome (Before HL Evolution)', evo.baselineReport);
    printSuite('2. HL-Evolved Genome (After Evolution)', evo.bestReport);
    console.log('\nEvolved HLSolverParams JSON:\n' + JSON.stringify(evo.bestParams, null, 2));

    // Also test Online Per-Object Fast Adaptation on all 12 scenes!
    let adaptSum = 0, adaptValid = 0, adaptMs = 0;
    console.log('\n=== 3. Online Per-Object Fast Adaptation (budget=5) ===');
    for (const t of hl.GOLDEN_TARGETS) {
      const t0 = performance.now();
      const ad = hl.solveAdaptive(t, {baseParams: evo.bestParams, budget: 5});
      const dt = performance.now() - t0;
      adaptMs += dt;
      adaptSum += ad.bestEval.totalScore;
      if (ad.bestEval.isPhysicallyValid) adaptValid++;
      console.log(`  ${t.id.padEnd(20)} -> score=${ad.bestEval.totalScore.toFixed(2)} valid=${ad.bestEval.isPhysicallyValid} profile=${ad.profileUsed.padEnd(32)} (${dt.toFixed(0)}ms)`);
    }
    console.log(`Online Adaptive Mean: ${(adaptSum / hl.GOLDEN_TARGETS.length).toFixed(2)} | Valid: ${adaptValid}/${hl.GOLDEN_TARGETS.length} | AvgTime: ${(adaptMs / hl.GOLDEN_TARGETS.length).toFixed(0)}ms/obj`);
  } else {
    const naiveRep = hl.evaluateSuite(hl.NAIVE_BLOCKY_PARAMS);
    const defRep = hl.evaluateSuite(hl.DEFAULT_HL_PARAMS);
    const evoRep = hl.evaluateSuite(hl.EVOLVED_HL_PARAMS);
    printSuite('Naive Blocky Baseline', naiveRep);
    printSuite('Default 4-Stage Solver', defRep);
    printSuite('Evolved HL Solver', evoRep);
  }
} finally {
  if (fs.existsSync(tmpBundle)) fs.unlinkSync(tmpBundle);
}
