import assert from 'node:assert/strict'
import {checkPreview} from './preview-browser.mjs'

await checkPreview(async (page,url)=>{
 const click=async selector=>{await page.waitForSelector(selector,{visible:true});await page.click(selector)}
 const text=selector=>page.$eval(selector,el=>el.innerText)
 const waitText=(sel,s)=>page.waitForFunction((sel,s)=>document.querySelector(sel)?.innerText.includes(s),{},sel,s)
 const count=sel=>page.$$eval(sel,arr=>arr.length)
 const size=(sel,n)=>page.waitForFunction((s,n)=>document.querySelectorAll(s).length===n,{},sel,n)
 const close=async()=>{await click('dialog [aria-label="关闭"]');await size('dialog',0)}
 const open=()=>click('.queue-button')
 const search='.transfer-panel input[type=search]'
 const direction='[aria-label="筛选传输方向"]'
 const phase='[aria-label="筛选传输状态"]'
 const reset='.transfer-panel .reset-filters'
 const clear=async()=>{await click('.transfer-panel footer button:nth-child(2):enabled');await waitText('.transfer-list','暂无传输任务')}
 const choice='.transfer-conflict select'
 const select=async(policy,all=false)=>{
  await page.waitForSelector(choice)
  assert.equal(await page.$eval(choice,e=>e.value),'skip')
  assert.equal(await page.$eval('.transfer-conflict input',e=>e.checked),false)
  if(policy!=='skip') await page.select(choice,policy)
  if(all)await click('.transfer-conflict input')
  await click('.transfer-conflict button:enabled')
 }
 const fit=async()=>{
  const bad=await page.$$eval('.bar,.files header,.queue-button,dialog,.transfer-conflict,.transfer-list,.transfer-row,.transfer-meter,dialog button,dialog footer,dialog .snippet-tools,dialog .process-tools',els=>els.filter(e=>{
   const b=e.getBoundingClientRect()
   return e.scrollWidth>e.clientWidth+1||b.x<0||b.right>innerWidth+1||(!e.closest('.transfer-list')&&b.bottom>innerHeight+1)
  }).map(e=>[e.className,e.clientWidth,e.scrollWidth,e.getBoundingClientRect().bottom]))
  assert.deepEqual(bad,[])
  assert.ok(await page.$eval(search,e=>e.clientWidth>=180))
  assert.ok(await page.$$eval('.transfer-name',els=>els.every(e=>e.clientWidth>=80)))
  assert.ok(await page.$eval('.transfer-panel',e=>e.scrollHeight<=e.clientHeight+1))
 }
 const narrow=async()=>{
  for(const [width,height] of [[390,680],[640,580],[750,520]]){
   await page.setViewport({width,height})
   await fit()
  }
 }
 const all=async()=>{await click('[aria-label="全选普通文件"]:enabled');await click('.batch-download')}
 await page.setViewport({width:1360,height:860})
 await page.goto(url)
 await page.waitForSelector('.filename.dir')
 await open()
 await waitText('dialog','暂无传输任务')
 await close()
 await all()
 await waitText('.transfer-conflict','README.md')
 assert.equal(await count('.transfer-row.waiting'),2)
 for(const [width,height] of [[1360,860],[940,650]]){
  await page.setViewport({width,height})
  await fit()
 }
 await narrow()
 await page.type(search,' rEaD ')
 await click(phase+' button:nth-child(2)')
 await click(direction+' button:last-child')
 await size('.transfer-row',1)
 await waitText('.transfer-list','README.md')
 await waitText(phase,'等待 2')
 await waitText(phase,'显示 1 / 共 2 项')
 await click(direction+' button:nth-child(2)')
 await waitText('.transfer-list','没有匹配的传输任务')
 await waitText('.transfer-panel','有 1 项同名冲突被筛选隐藏')
 await waitText('.transfer-total','已完成 0 / 2')
 await narrow()
 await select('rename',true)
 await click(reset)
 assert.equal(await page.$eval(search,e=>e.value),'')
 await page.waitForFunction(()=>document.querySelector('.running progress')?.value>0)
 assert.equal(await count('.running'),1)
 await waitText('.transfer-list','README (1).md')
 assert.ok((await page.$eval('.transfer-total progress',p=>p.value))>0)
 assert.match(await text('.running .transfer-meter'),/[0-9.]+ [KM]?B\/s/)
 await size('.transfer-row.completed',2)
 await waitText('.transfer-list','deploy (1).sh')
 assert.equal(await page.$eval('.transfer-total progress',p=>p.value),100)
 await fit()
 await page.type(search,'(1).md')
 await size('.transfer-row',1)
 await waitText('.transfer-total','已完成 2 / 2')
 await clear(); await close()
 console.log('batch download, combined filters, hidden conflict, batch rename, FIFO, speed, aggregate, clear hidden rows, 5 viewport sizes')
 await all()
 await waitText('.transfer-conflict','README.md')
 assert.equal(await count(reset),0)
 assert.equal(await count('.transfer-row'),2)
 await select('skip')
 await waitText('.transfer-conflict','deploy.sh')
 await select('overwrite')
 await waitText('.transfer-list','已跳过同名文件')
 await size('.completed',1)
 await click('.transfer-panel footer button:first-child:enabled')
 await size('.transfer-row',1)
 assert.match(await text('.transfer-list'),/已取消/)
 await clear(); await close()
 await click('[aria-label="下载 README.md"]')
 await select('skip')
 await size('.transfer-row.cancelled',1)
 await clear(); await close()
 console.log('individual decisions, overwrite, single-file shortcut and clearing completed preserves cancellations')
 await click('[aria-label="上传文件"]:enabled')
 await size('.transfer-row.waiting',2)
 await page.waitForFunction(()=>document.querySelector('.running progress')?.value>0)
 await click('[aria-label="取消 README.md"]:enabled')
 await size('.transfer-row.cancelled',1)
 await click('[aria-label="取消 sample.csv"]:enabled')
 await size('.transfer-row.cancelled',2)
 await waitText('.failed','模拟写入中断')
 await click('[aria-label="重试 retry.zip"]')
 await waitText('.running','retry.zip')
 await close()
 await click('[aria-label="选择 deploy.sh"]')
 await page.waitForSelector('[aria-label="下载 retry.zip"]')
 assert.equal(await page.$eval('[aria-label="选择 deploy.sh"]',e=>e.checked),true)
 await open()
 await size('.transfer-row.completed',1)
 await size('.transfer-row.failed',0)
 await clear(); await close()
 await click('.top-action.audit')
 await page.select('.audit-tools select','sftp')
 const audit=await text('.audit-list')
 for(const s of ['取消上传','取消下载','上传文件','下载文件','retry.zip','失败','Web Production'])assert(audit.includes(s),s)
 assert.doesNotMatch(audit,/\/home|模拟写入中断/)
 await click('.audit-tools input[type=checkbox]')
 await size('.audit-list tbody tr',1)
 await close()
 console.log('queued and active cancellation, retry to completion in background, file list refresh, filtered audit')
 await click('[aria-label="上传文件"]:enabled')
 await waitText('.running','sample.csv')
 await close()
 await click('.server:nth-child(2) .connect')
 await waitText('.tab.current','Database')
 await page.waitForFunction(()=>document.querySelector('[aria-label="远程路径"]')?.value==='/home/admin')
 await click('[aria-label="上传文件"]:enabled')
 await size('.transfer-row.running',2)
 await close()
 await click('[aria-label="断开连接"]')
 await click('[aria-label="关闭 Web Production"]')
 await open()
 await size('.transfer-row.cancelled',6)
 assert.equal(await count('.transfer-reason'),6)
 assert.equal((await text('.transfer-list')).match(/连接已断开/g)?.length,6)
 await close()
 await page.reload()
 await waitText('.files','apps')
 await open()
 await waitText('.transfer-list','暂无传输任务')
 await close()
 await click('.settings-button')
 await click('[aria-label="主题"] button:last-child')
 await page.waitForSelector('html[data-theme=light]')
 await close()
 await all()
 await waitText('.transfer-conflict','README.md')
 await page.type(search,'production')
 await size('.transfer-row',2)
 await narrow()
 await close()
 await click('.xterm-screen')
 await page.keyboard.type('exit');await page.keyboard.press('Enter')
 await page.waitForSelector('.reconnect')
 await open()
 await size('.transfer-row.cancelled',2)
 assert.equal(await count('.transfer-conflict'),0)
 console.log('parallel sessions, explicit disconnect, remote exit while conflicted, retained reasons and empty after reload')
 await page.evaluateOnNewDocument(()=>{
  window.isTauri=true
  const p={id:'test',name:'模拟连接',host:'test.invalid',port:22,username:'fake',auth:'key',group:'',tags:[],
    keyPath:'/demo/unused',mcp:false,fingerprint:'SHA256:'+'A'.repeat(43)}
  const m=window.mock={callbacks:[],unexpected:[],rows:[]}
  window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}}
  window.__TAURI_INTERNALS__={
   transformCallback(cb){return m.callbacks.push(cb)-1},
   async invoke(name,args){
    switch(name){
     case 'get_settings': return {fontSize:14,fontFamily:'default',theme:'dark',scrollback:5000,cursorStyle:'block',cursorBlink:true}
     case 'list_servers':return [p]
     case 'forward_statuses':return []
     case 'plugin:event|listen':return args.handler
     case 'plugin:event|unlisten':
     case 'terminal_resize':
     case 'disconnect':return
     case 'connect':m.sessionId=args.sessionId;return p
     case 'list_files':return {files:[{name:'empty',size:0,kind:'file',modified:null},{name:'unknown',size:0,kind:'file',modified:null}],path:'/fixtures',truncated:false}
     case 'get_status':return {timestamp:Date.now(),cpu:22,memoryUsed:1,memoryTotal:4,diskUsed:3,diskTotal:10,load:[1,1,1],uptime:900,
       changes:[],high:[false,false,false],historyError:null,alertError:null}
     case 'metric_history':return {start:1,end:100,count:0,series:null}
     case 'upload':m.upload=args;return 0
     case 'download':
      m.download=args
      m.rows=args.files.map(({name},i)=>({id:name,sessionId:args.sessionId,serverName:p.name,direction:'download',name,destination:name,
       phase:i?'running':'completed',conflict:false,cancellable:!!i,retryable:false,reason:'',
       progress:{total:i?null:0,percent:i?null:100,bytes:i?73:0,speed:i?120:0}}))
      return 2
     case 'transfer_status':return {rows:structuredClone(m.rows),progress:{bytes:73,total:null,percent:null,speed:120}}
     case 'cancel_transfer':
      m.cancel=args
      Object.assign(m.rows[1],{phase:'cancelled',reason:'用户取消',cancellable:false});return
     default:m.unexpected.push(name);throw Error('unexpected IPC')
    }
   }
  }
 })
 await page.reload()
 await click('.connect');await click('dialog .primary')
 await waitText('.files','unknown')
 await click('[aria-label="上传文件"]')
 await page.waitForFunction(()=>window.mock.upload)
 assert.equal(await count('.transfer-panel'),0)
 await all()
 await waitText('.running','大小未知')
 assert.equal(await page.$eval('.running progress',e=>e.hasAttribute('value')),false)
 assert.equal(await page.$eval('.completed progress',e=>e.value),100)
 await click('[aria-label="取消 unknown"]')
 await waitText('.cancelled','用户取消')
 const m=await page.evaluate(()=>window.mock)
 assert.deepEqual(m.unexpected,[])
 assert.deepEqual(m.upload,{sessionId:m.sessionId,path:'/fixtures'})
 assert.deepEqual(m.download,{...m.upload,files:[{name:'empty',size:0},{name:'unknown',size:0}]})
 assert.deepEqual(m.cancel,{id:'unknown'})
 console.log('mock desktop IPC picker dismissal, no local path supplied by JS, 0 and unknown sizes, cancel, no external requests or page errors')
})
