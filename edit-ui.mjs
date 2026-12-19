import {preview} from 'vite'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright-core')
const server=await preview({preview:{host:'127.0.0.1',port:4388,strictPort:true}})
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--enable-gpu','--use-angle=d3d11']})
const p=await browser.newPage()
const errors=[]
p.on('pageerror',e=>errors.push(e.message))
const click=name=>p.getByRole('button',{name,exact:true}).click()
try{
 p.setDefaultTimeout(60000)
 await p.addInitScript(()=>localStorage.setItem('toycreator-tutorial-video-settings',JSON.stringify({motion:'tnt'})))
 if(process.env.MOCK_AI)await p.addInitScript(()=>{
  window.isTauri=true
  window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:'main'}},transformCallback:()=>1,invoke:async(cmd,args)=>{
   if(cmd==='configured')return true
   if(cmd==='design'){
    const req=args.request
    if(req.text==='飞机')return {kind:'plane',color:'#ff7919'}
    if(req.mode!=='editPart'||req.part.partId!=='32524'||!req.allowedHoles.includes(9))throw Error('Unexpected target')
    return req.text==='越界测试'?{id:'beam-0',holes:9}:{color:'#0000ff',holes:9}
   }
   return false
  }}
 })
 await p.goto('http://127.0.0.1:4388')
 await p.getByText(/检查通过/).waitFor()
 await p.getByLabel('描述作品').fill('飞机')
 await click('发送')
 await p.locator('.model-info').getByText('9 件',{exact:true}).waitFor()
 await p.getByText(/检查通过/).waitFor()
 await click('零件清单')
 await p.locator('.bom').getByText(/mm/).first().waitFor()
 await click('关闭清单')
 await click('局部修改')
 await p.getByLabel('修改目标').selectOption('beam-2')
 const send=async text=>{await p.getByLabel('描述作品').fill(text);await click('发送')}
 if(process.env.MOCK_AI){
  await send('越界测试')
  await p.getByText(/只能修改所选零件/).waitFor()
  assert.equal(await p.getByLabel('修改目标').inputValue(),'beam-2')
 }
 await send('换成9孔梁并改成蓝色')
 await p.getByText(/7 孔梁.*换成9孔梁/).first().waitFor()
 await click('零件清单')
 await p.locator('.bom').getByText(/40490/).waitFor()
 await click('关闭清单')
 await click('撤销')
 await click('零件清单')
 assert.equal(await p.locator('.bom').getByText(/40490/).count(),0)
 assert.deepEqual(errors,[])
 console.log('Scoped edit, dimensions and undo passed')
}finally{await browser.close();server.httpServer.close()}
