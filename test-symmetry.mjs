import {build} from 'esbuild'
await build({entryPoints:['tests/symmetry.test.ts'],outfile:'.sites-runtime/symmetry.mjs',bundle:true,format:'esm',platform:'node',packages:'external'})
await import('./.sites-runtime/symmetry.mjs')

