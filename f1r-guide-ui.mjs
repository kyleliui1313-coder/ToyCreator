import {preview} from 'vite'
import assert from 'node:assert/strict'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright-core')
const server=await preview({preview:{host:'127.0.0.1',port:4385,strictPort:true}})
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--use-angle=d3d11']})
const p=await browser.newPage({viewport:{width:1280,height:860}})
const click=name=>p.getByRole('button',{name,exact:true}).click()
const ready=()=>p.locator('.model-info').getByText('180 件',{exact:true}).waitFor({timeout:60000})
try{
 p.setDefaultTimeout(20000)
 await p.goto('http://127.0.0.1:4385')
 await click('我的作品')
 await click('打开 TCX F1-R 范例')
 await ready()
 await click('视频教程');await click('开始预览')
 await p.getByText(/正在校验拼装路径 · [0-9]+ \/ 180/).waitFor({timeout:60000})
 await p.getByText(/碰撞路径校验 \d+\/180/).waitFor({timeout:90000})
 console.log(await p.getByText(/碰撞路径校验/).innerText())
 await click('暂停')
 await p.getByLabel('定位零件').selectOption('120')
 await p.getByText(/第 121 \/ 180 步/).waitFor()
 assert(await p.locator('.tutorial-video-sidebar').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
 await p.screenshot({path:'.sites-runtime/check-guide.jpg'})
 for(const step of [7,58,59,60,61,63,152,176]){
  await p.getByLabel('定位零件').selectOption(String(step-1))
  await p.locator('.tutorial-video-canvas').screenshot({path:`.sites-runtime/zoom-${step}.jpg`})
 }
 await p.getByLabel('视频进度').press('End')
 await click('上一步')
 await p.getByText(/第 180 \/ 180 步/).waitFor()
 await click('重播这一步')
 await p.getByRole('button',{name:'播放',exact:true}).waitFor()
 await p.getByText(/第 180 \/ 180 步/).waitFor()
 console.log('F1-R final step replay passed')
}finally{await browser.close();server.httpServer.close()}

