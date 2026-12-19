import {preview} from 'vite'
import assert from 'node:assert/strict'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright-core')
const server=await preview({preview:{host:'127.0.0.1',port:4385,strictPort:true}})
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--enable-unsafe-swiftshader']})
const p=await browser.newPage({viewport:{width:1280,height:860}})
const click=name=>p.getByRole('button',{name,exact:true}).click()
const ready=()=>p.locator('.model-info').getByText('180 件',{exact:true}).waitFor({timeout:60000})
try{
 p.setDefaultTimeout(20000)
 await p.goto('http://127.0.0.1:4385')
 await click('我的作品')
 await click('打开 TCX F1-R 范例')
 await ready()
 await p.screenshot({path:'f1r-preview.png'})
 await click('保存作品')
 await p.getByText('已保存',{exact:true}).waitFor()
 await p.reload()
 await click('我的作品')
 await p.locator('.gallery>button').last().click()
 await ready()
 await click('零件清单')
 assert.equal(await p.locator('.bom b').evaluateAll(ns=>ns.reduce((n,e)=>n+Number(e.textContent.slice(1)),0)),180)
 console.log('F1-R opened, saved, reopened with 180 parts')
}finally{await browser.close();server.httpServer.close()}

