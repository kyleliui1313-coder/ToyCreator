import {preview} from 'vite'
import assert from 'node:assert/strict'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright-core')
const server=await preview({preview:{host:'127.0.0.1',port:4392,strictPort:true}})
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH})
try{
 const p=await browser.newPage({viewport:{width:760,height:560}})
 p.setDefaultTimeout(60000)
 const button=name=>p.getByRole('button',{name,exact:true})
 await p.goto('http://127.0.0.1:4392')
 await button('插件').click()
 const panel=p.getByRole('dialog',{name:'插件'})
 const check=async()=>{
  const overflow=await panel.evaluate(el=>[el,...el.querySelectorAll('button,form,.plugin-row')].filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.innerText))
  assert.deepEqual(overflow,[])
  assert(await button('本地导入').locator('svg').evaluate(el=>el.getBoundingClientRect().width>=14))
 }
 await check()
 await panel.locator('input[type=file]').setInputFiles({name:'local.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({id:'local',name:'本地插件',prompt:'赛车'}))})
 await panel.getByText('本地插件').waitFor()
 await check()
 await button('关闭插件').click()
 await p.setViewportSize({width:1280,height:860})
 await p.getByRole('button',{name:/切换到.*主题/}).click()
 await button('插件').click()
 await p.route('https://raw.githubusercontent.com/**',async route=>{
  await new Promise(resolve=>setTimeout(resolve,800))
  await route.fulfill({json:{name:'测试插件',id:'remote',action:'tutorial'}})
 })
 await p.getByLabel('GitHub 仓库').fill('owner/repo')
 await button('获取').click()
 await button('读取中').waitFor()
 await check()
 await panel.getByText('测试插件').waitFor()
 await check()
 await panel.screenshot({path:'.sites-runtime/plugins.png'})
 console.log('Plugin controls fit in both themes, local and mock GitHub imports passed')
} finally {await browser.close();server.httpServer.close()}
