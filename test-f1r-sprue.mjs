import {build} from 'esbuild'
import fs from 'node:fs'
import Manifold from 'manifold-3d'
await build({entryPoints:['src/sprue/geometry.ts','src/sprue/project-stock.ts'],outdir:'.sites-runtime/f1r',bundle:true,format:'esm',platform:'node',packages:'external'})
const {generateSprue}=await import('./.sites-runtime/f1r/geometry.js')
const {projectStock,prepareStock}=await import('./.sites-runtime/f1r/project-stock.js')
globalThis.ProgressEvent??=class extends Event{}
const native=fetch
globalThis.fetch=async u=>typeof u==='string'&&u.startsWith('/')?new Response(fs.readFileSync('public'+u)):native(u)
const api=await Manifold();api.setup()
const {groups}=projectStock(JSON.parse(fs.readFileSync('src/f1r.json')),JSON.parse(fs.readFileSync('public/catalog.json')))
const pass=[]
for(const group of groups){
 try{
 const source=await prepareStock(group,1)
 const boards=await generateSprue(api,{sources:[source],options:{width:220,depth:220,neckWidth:.8,neckHeight:.6}},()=>{})
 if(boards.length)pass.push(group.part.id)
 }catch(e){console.log(group.part.id,e.message)}
}
console.log(pass.length,'of',groups.length)
fs.writeFileSync('.sites-runtime/f1r-pass.json',JSON.stringify(pass))

if(pass.length!==30)throw Error('Incomplete F1-R geometry')
const sources=[]
for(const group of groups)sources.push(await prepareStock(group,group.ids.length))
const plates=await generateSprue(api,{sources,options:{width:220,depth:220,neckWidth:.8,neckHeight:.6}},console.log)
const count=plates.reduce((n,p)=>n+p.quantity,0)
console.log(plates.length,'boards',count,'parts')
if(count!==180)throw Error('Missing parts')
