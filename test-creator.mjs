import {build} from 'esbuild'
await build({entryPoints:['tests/creator.test.ts'],outfile:'.sites-runtime/creator.mjs',bundle:true,format:'esm',platform:'node',packages:'external'})
await import('./.sites-runtime/creator.mjs')

