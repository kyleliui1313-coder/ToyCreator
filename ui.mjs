import pkg from './package.json' with {type:'json'}
const {version}=pkg
import {preview} from 'vite'
import assert from 'node:assert/strict'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright-core')
const server=await preview({preview:{host:'127.0.0.1',port:4381,strictPort:true}})
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--enable-unsafe-swiftshader']})
try{
 const p=await browser.newPage({viewport:{width:1140,height:740}})
 p.on('pageerror',e=>console.log(e.message))
 p.on('response',r=>{if(!r.ok())console.log(r.url())})
 p.setDefaultTimeout(60000)
 await p.goto('http://127.0.0.1:4381')
 const click=name=>p.getByRole('button',{name,exact:true}).click()
 const ready=()=>p.getByText(/检查通过/).waitFor()
 try{
 await ready()
 await p.locator('#app-splash').waitFor({state:'detached'})
 assert.equal(await p.locator('.brief nav button').count(),1)
 await p.locator('.brief nav').getByText(/TCX F1-R/).waitFor()
 await p.locator('.model-info').getByText('180 件',{exact:true}).waitFor()
 assert.equal(await p.getByRole('button',{name:/^(摩托车|小狗|飞机|机器人)$/}).count(),0)
 assert.equal(await p.locator('.model-info b').innerText(),'TCX F1-R')
 await p.screenshot({path:'preview.png'})
 assert.equal(await p.title(),'ToyCreator '+version)
 assert.equal(await p.locator('.workbench-wordmark').innerText(),'ToyCreator '+version)
 assert(await p.evaluate(()=>document.fonts.check('14px HowlingEqHiSans')))
 await click('我的作品');await p.getByText('还没有保存的作品').waitFor();assert.equal(await p.locator('.gallery>button').count(),1);await click('关闭作品')
 await p.getByRole('combobox').selectOption('42036')
 await p.getByLabel('描述作品').fill('小狗');await click('发送');await p.getByText('11 件',{exact:true}).waitFor()
 await click('保存作品');await p.getByText('已保存').waitFor()
 await p.reload();await ready();await click('我的作品')
 await p.getByRole('button',{name:/小狗 11 件/}).click()
 await p.getByText('11 件',{exact:true}).waitFor()
 await p.getByRole('combobox').selectOption('all')
 await p.getByLabel('描述作品').fill('摩托车');await click('发送');await p.getByText('52 件',{exact:true}).waitFor()
 await ready()
 await p.setViewportSize({width:760,height:560})
 await p.getByRole('button',{name:/深色/}).click();await p.waitForTimeout(800)
 assert(await p.evaluate(()=>document.documentElement.dataset.theme==='dark'&&document.body.scrollWidth<=innerWidth))
 await p.screenshot({path:'compact.png'})
 console.log('Desktop UI passed')
 }catch(e){console.log(await p.locator('body').innerText());throw e}
}finally{await browser.close();server.httpServer.close()}
