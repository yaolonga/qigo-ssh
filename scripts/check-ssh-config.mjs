import assert from 'node:assert/strict'
import {checkPreview} from './preview-browser.mjs'

await checkPreview(async (page,url)=>{
  const entry='.open-ssh-config'
  const all='.ssh-import-tools input'
  const confirm='.ssh-config .primary'
  const choice=name=>'[aria-label="选择 '+name+'"]'
  const server=name=>'.server:has([aria-label="'+name+' 选项"])'
  const click=async s=>{await page.waitForSelector(s,{visible:true});await page.click(s)}
  const text=s=>page.$eval(s,e=>e.innerText)
  const waitText=(s,value)=>page.waitForFunction((s,v)=>document.querySelector(s)?.innerText.includes(v),{},s,value)
  const count=n=>waitText('.ssh-config output','已选 '+n+' 条')
  const closed=()=>page.waitForSelector('dialog',{hidden:true})
  const requests=[]
  page.on('request',r=>requests.push(r.url()))
  await page.setViewport({width:1360,height:860})
  await page.goto(url)
  await page.waitForSelector('.tab .dot.on')
  requests.length=0
  await click(entry)
  await count(3)
  const body=await text('.ssh-config')
  for (const word of ['演示样例','仅本页内存','Include','通配','否定','其他别名','gateway','端口无效','跳板机不存在',
    '用户名留空','连接名称重复','地址、端口和用户名重复','harbor-gate（本批）','reports.invalid','2222','analyst','私钥','MCP'])
    assert.ok(body.includes(word),word)
  assert.doesNotMatch(body,/demo key|other\.conf/)
  assert.equal(await page.$$eval('.ssh-config tbody',els=>els.length),7)
  for (const name of ['Staging','web-copy','isolated','wrong-port'])
    assert.ok(await page.$eval(choice(name),e=>e.disabled && !e.checked))
  for (const [width,height] of [[1360,860],[940,650],[750,520]]) {
    await page.setViewport({width,height})
    assert.ok(await page.$$eval('.ssh-config,.ssh-import-list,.ssh-config footer,.open-ssh-config',nodes=>
      nodes.every(e=>e.clientWidth+1>=e.scrollWidth && e.getBoundingClientRect().bottom<=innerHeight)))
  }
  await click(choice('harbor-gate'))
  await count(1)
  assert.ok(await page.$eval(choice('reports'),e=>e.disabled && !e.checked))
  await waitText('.ssh-config','未勾选')
  await click(choice('harbor-gate'))
  await count(3)
  await click(all)
  await count(0)
  assert.ok(await page.$eval(confirm,e=>e.disabled))
  await click(all)
  await count(3)
  await page.select('#ssh-conflicts','rename')
  await count(5)
  for (const name of ['Staging (1)','web-copy (1)']) assert.ok(await page.$eval(choice(name),e=>e.checked))
  await page.select('#ssh-conflicts','skip')
  await count(3)
  await page.keyboard.press('Escape')
  await closed()
  assert.equal(await page.$(server('harbor-gate')),null)
  await page.setViewport({width:1360,height:860})
  await page.type('[aria-label="搜索服务器"]','no result')
  await click(entry)
  await count(3)
  await page.select('#ssh-conflicts','rename')
  await count(5)
  await click(choice('Staging (1)'))
  await count(4)
  await click(confirm)
  await waitText('dialog','已导入 4 条连接，跳过 5 条')
  assert.match(await text('dialog'),/未固定指纹.*MCP 已关闭/)
  await click('dialog .primary')
  await closed()
  assert.equal(await page.$eval('[aria-label="搜索服务器"]',e=>e.value),'')
  assert.equal(await page.$$('.server').then(rows=>rows.length),8)
  assert.equal(await page.$(server('Staging (1)')),null)
  assert.match(await text(server('reports')+' .server-jump'),/经 harbor-gate/)
  assert.match(await text('.top-action.mcp'),/1/)
  for (const [name,warning] of [['draft','缺少用户名'],['reports','缺少有效的 SHA256 指纹']]) {
    await click(server(name)+' .connect')
    await waitText('.toast',warning)
    await click('.toast')
  }
  await click(server('harbor-gate')+' .connect')
  await waitText('dialog','首次连接')
  assert.ok(await page.$eval('dialog .primary',e=>e.disabled))
  await page.keyboard.press('Escape')
  await closed()
  await click('[aria-label="harbor-gate 选项"]')
  await click('.menu button')
  await page.waitForSelector('[aria-label="私钥绝对路径"]')
  assert.equal(await page.$eval('[aria-label="私钥绝对路径"]',e=>e.value),'/demo/demo key')
  assert.equal(await page.$eval('dialog input[type=checkbox]',e=>e.checked),false)
  await page.keyboard.press('Escape')
  await closed()
  await click('.top-action.audit')
  await waitText('dialog','OpenSSH 导入 4 条连接，跳过 5 条')
  const audit=await page.$$eval('.audit-panel tr',rows=>rows.find(r=>r.innerText.includes('OpenSSH')).innerText)
  assert.match(audit,/harbor-gate.*reports.*web-copy \(1\).*draft/)
  assert.doesNotMatch(audit,/\.invalid|192\.0\.|demo key|analyst|Staging|other\.conf/)
  await page.keyboard.press('Escape')
  await closed()
  assert.deepEqual(requests,[])
  await page.reload()
  await page.waitForSelector('.tab .dot.on')
  assert.equal(await page.$(server('harbor-gate')),null)
  console.log('OpenSSH demo: warnings, layout, selection/rename, cancel, jumps, missing login, pins, MCP, audit, no requests, reload reset')

  await page.evaluateOnNewDocument(()=>{
    window.isTauri=true
    const state=window.mock={calls:[],saved:[],cancel:true,fail:true}
    window.__TAURI_INTERNALS__={async invoke(name,args){
      const row={line:1,name:'mock',host:'mock.invalid',port:22,username:'demo',key:false,aliases:[],jump:null,
        warnings:[],requested:true,blocked:null}
      switch (name) {
        case 'get_settings': return {fontSize:14,fontFamily:'default',theme:'light',scrollback:5000,cursorStyle:'block',cursorBlink:true}
        case 'forward_statuses': return []
        case 'list_servers': return [...state.saved]
        case 'choose_ssh_config':
          state.calls.push([name,args])
          return state.cancel ? null : {token:'first',total:1,rows:[row],rename:false,warnings:[]}
        case 'cancel_ssh_config': state.calls.push([name,args]); return
        case 'select_ssh_config':
          state.calls.push([name,args])
          return {token:'changed',total:1,rows:[row],rename:args.rename,warnings:[]}
        case 'confirm_ssh_config':
          state.calls.push([name,args])
          if (state.fail) throw '保存配置失败'
          state.saved.push({id:'added',host:row.host,port:22,name:row.name,username:row.username,
            auth:'password',keyPath:null,fingerprint:null,mcp:false,jumpProfileId:null,group:'',tags:[]})
          return {imported:1,skipped:0}
        default: throw Error('unexpected '+name)
      }
    }}
  })
  await page.reload()
  await click(entry)
  await page.waitForFunction(()=>window.mock.calls.length===1 && !document.querySelector('.open-ssh-config').disabled)
  assert.equal(await page.$('dialog,.toast'),null)
  await page.evaluate(()=>window.mock.cancel=false)
  await click(entry)
  await count(1)
  await click('.ssh-config footer button:not(.primary)')
  await closed()
  await click(entry)
  await count(1)
  await page.select('#ssh-conflicts','rename')
  await page.waitForFunction(()=>document.querySelector('#ssh-conflicts').value==='rename')
  await click(confirm)
  await waitText('dialog [role=alert]','保存配置失败')
  assert.equal(await page.$('.server'),null)
  await page.evaluate(()=>window.mock.fail=false)
  await click(confirm)
  await waitText('dialog','已导入 1 条连接')
  assert.equal(await text('.connect strong'),'mock')
  assert.deepEqual(await page.evaluate(()=>window.mock.calls),[
    ['choose_ssh_config',{}],['choose_ssh_config',{}],['cancel_ssh_config',{token:'first'}],['choose_ssh_config',{}],
    ['select_ssh_config',{token:'first',selected:[0],rename:true}],
    ['confirm_ssh_config',{token:'changed'}],['confirm_ssh_config',{token:'changed'}],
  ])
  console.log('OpenSSH mock IPC: file picker canceled, preview discarded, no frontend paths, token refresh, save failure and retry')
})
