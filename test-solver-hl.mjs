import {build} from 'esbuild';
import {spawnSync} from 'node:child_process';
import {rmSync} from 'node:fs';

const out = '.solver-hl.test.mjs';
await build({
  entryPoints: ['tests/solver-hl.test.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  external: ['three', 'three-mesh-bvh', 'manifold-3d', 'onnxruntime-web'],
});
const res = spawnSync(process.execPath, ['--test', out], {stdio: 'inherit'});
rmSync(out, {force: true});
process.exit(res.status ?? 1);
