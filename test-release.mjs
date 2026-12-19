import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const read=file=>readFileSync(file,'utf8')
const json=file=>JSON.parse(read(file))
const {version}=json('package.json')
const lock=json('package-lock.json')
const config=json('src-tauri/tauri.conf.json')
const name='ToyCreator'
assert.match(version,/^\d+\.\d+\.\d+$/)
assert.equal(config.productName,name)
assert.equal(config.identifier,'local.toycreator.user')
assert.equal(config.app.windows[0].title,name+' '+version)
assert(read('index.html').includes('<title>'+name+' '+version+'</title>'))
const cargo=read('src-tauri/Cargo.toml')
const crate=cargo.match(/^name = "([^"]+)"/m)[1]
for(const v of [config.version,lock.version,lock.packages[''].version,cargo.match(/^version = "([^"]+)"/m)[1]])assert.equal(v,version)
assert(read('src-tauri/Cargo.lock').replaceAll('\r','').includes('name = "'+crate+'"\nversion = "'+version+'"'))
console.log(name,version,'release metadata passed')

const car=json('src/f1r.json')
assert.equal(car.name,'TCX F1-R')
assert.equal(car.instances.length,180)
