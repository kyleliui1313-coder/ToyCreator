import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {assemblyConnectivity, validateAssembly} from '../src/assembly';
import {inspectAssembly} from '../src/save-validation';
import {
  EVOLVED_HL_PARAMS,
  GOLDEN_TARGETS,
  NAIVE_BLOCKY_PARAMS,
  buildTargetFromSpec,
  evaluateSolveResult,
  evaluateSuite,
  evolveSolverParams,
  matchPromptToTargetSpec,
  solveAdaptive,
  solveTargetToAssembly,
} from '../src/solver-hl';
import catalog from '../public/catalog.json';

globalThis.ProgressEvent ??= class extends Event {};
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url: RequestInfo | URL) =>
  typeof url === 'string' && url.startsWith('/')
    ? new Response(readFileSync('public' + url))
    : originalFetch(url);

test('Universal HL Solver passes all 12 Golden Scenes with 1 component, 0 interface issues, and beats blocky baseline', () => {
  const naiveRep = evaluateSuite(NAIVE_BLOCKY_PARAMS);
  const evoRep = evaluateSuite(EVOLVED_HL_PARAMS);

  assert.equal(naiveRep.validCount, GOLDEN_TARGETS.length);
  assert.equal(evoRep.validCount, GOLDEN_TARGETS.length);
  assert.ok(
    evoRep.meanScore > naiveRep.meanScore + 5.0,
    `Expected evolved mean (${evoRep.meanScore}) > naive (${naiveRep.meanScore}) + 5`,
  );
  assert.ok(
    evoRep.minScore > naiveRep.minScore + 5.0,
    `Expected evolved worst-scene floor (${evoRep.minScore}) > naive (${naiveRep.minScore}) + 5`,
  );
  assert.ok(evoRep.meanSurfaceCraft > 0.65, `Expected surface craft > 65%, got ${evoRep.meanSurfaceCraft}`);
});

for (const sceneId of ['sports_car', 'arch_bridge', 'house_gable', 'duck_organic', 'coffee_mug', 'spaceship_delta']) {
  test(`HL Solver "${sceneId}" passes real 3D LDraw triangle-mesh BVH collision & ToyCreator validation`, async () => {
    const target = GOLDEN_TARGETS.find(t => t.id === sceneId)!;
    const res = solveTargetToAssembly(target, {params: EVOLVED_HL_PARAMS});
    const doc = validateAssembly(res.doc);
    assert.equal(assemblyConnectivity(doc.instances, doc.connections).groups.length, 1);
    assert.ok(res.stats.surfaceMotifCount > 0, `${sceneId} should use surface motifs (slopes/curves/tiles)`);
    assert.deepEqual(await inspectAssembly(doc, catalog as never), []);
  });
}

test('Online adaptive solver & custom prompt/primitive synthesis produce valid zero-issue assemblies', () => {
  const spec = matchPromptToTargetSpec('搭一座蓝色拱桥');
  assert.equal(spec.id, 'arch_bridge');
  assert.equal(spec.primaryColor, '#2563a8');
  const target = buildTargetFromSpec(spec);

  const ad = solveAdaptive(target, {baseParams: EVOLVED_HL_PARAMS, budget: 4, seed: 42});
  assert.equal(ad.bestEval.isPhysicallyValid, true);
  assert.ok(ad.bestEval.totalScore >= 80.0);
  assert.ok(ad.best.doc.instances.some(i => i.color === '#2563a8'));

  // Fast 2-gen smoke test of evolutionary tuner with non-regression guard
  const evo = evolveSolverParams({
    targets: GOLDEN_TARGETS.slice(0, 3),
    generations: 2,
    offspringPerGen: 3,
    seed: 99,
  });
  assert.equal(evo.bestReport.validCount, 3);
  assert.ok(evo.bestReport.meanScore >= evo.baselineReport.meanScore - 0.01);
});
