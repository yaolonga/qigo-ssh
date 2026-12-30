import assert from 'node:assert/strict'
import {checkPreview} from './preview-browser.mjs'

await checkPreview(async (page,url)=>{
  const panel='.broadcast-panel', input='#broadcast-input', trigger='.broadcast-trigger'
  const box=n=>'.broadcast-list label:nth-child('+n+') input'
  const enter=panel+' footer input', review=panel+' footer button.primary'
  const confirm=panel+'[aria-label="确认命令广播"] footer button:first-child'
  const result=panel+'[aria-label="广播结果"]'
  const connect=name=>'.server:has([aria-label="'+name+' 选项"]) .connect'
  const click=async s=>{await page.waitForSelector(s,{visible:true});await page.click(s)}
  const text=s=>page.$eval(s,e=>e.innerText)
  const value=s=>page.$eval(s,e=>e.value)
  const disabled=s=>page.$eval(s,e=>e.disabled)
  const waitText=(s,v)=>page.waitForFunction((s,v)=>document.querySelector(s)?.innerText.includes(v),{},s,v)
  const focused=s=>page.waitForFunction(s=>document.activeElement?.matches(s),{},s)
  const shortcut=async key=>{
    await page.keyboard.down('Control')
    await page.keyboard.press(key)
    await page.keyboard.up('Control')
  }
  const escape=async()=>{
    await page.keyboard.press('Escape')
    await page.waitForSelector(panel,{hidden:true})
  }
  const open=async()=>{
    await click(trigger)
    await focused(input)
    assert.equal(await value(input),'')
    assert.equal(await page.$(panel+' input:checked'),null)
    assert.equal(await disabled(review),true)
  }
  const command=async text=>{
    await click(input)
    await shortcut('a')
    await page.keyboard.sendCharacter(text)
  }
  const selected=async (n,available)=>{
    await waitText('.broadcast-summary','可选 '+available+' 个目标')
    await waitText('.broadcast-summary','已选 '+n)
    assert.equal(await page.$$eval('.broadcast-row input:checked',els=>els.length),n)
  }
  const summary=async(ok,failed)=>{
    await page.waitForSelector(result)
    await waitText(result,'成功 '+ok)
    await waitText(result,'失败 '+failed)
    assert.equal(await page.$$eval(result+' .broadcast-row',els=>els.length),ok+failed)
    assert.equal(await page.$(input+','+panel+' code'),null)
  }
  async function layout() {
    for (const [width,height] of [[750,520],[940,650],[1360,860]]) {
      await page.setViewport({width,height})
      const issues=await page.$$eval('.broadcast-trigger,.broadcast-panel,.broadcast-list,.broadcast-row,.broadcast-panel footer,.broadcast-panel header,.broadcast-tools',
        els=>els.filter(e=>e.scrollWidth>e.clientWidth+1 || e.getBoundingClientRect().right>innerWidth+1 ||
          e.getBoundingClientRect().left<0 || (e.matches('dialog') && e.getBoundingClientRect().bottom>innerHeight))
          .map(e=>[e.className,e.clientWidth,e.scrollWidth]))
      assert.deepEqual(issues,[])
    }
    const min=await page.$eval(panel,el=>{
      const luminance=color=>{
        const [r,g,b]=color.match(/\d+/g).slice(0,3).map(v=>v/255)
          .map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
        return .2126*r+.7152*g+.0722*b
      }
      const sample='h2,strong,bdi,small,.broadcast-row>span:last-child,.broadcast-summary span:not(.grow),#broadcast-input,select,p,code,footer label,footer button:enabled'
      return Math.min(...Array.from(el.querySelectorAll(sample),e=>{
        let bg=e
        while (getComputedStyle(bg).backgroundColor==='rgba(0, 0, 0, 0)') bg=bg.parentElement
        const a=luminance(getComputedStyle(e).color),b=luminance(getComputedStyle(bg).backgroundColor)
        return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)
      }))
    })
    assert.ok(Number.isFinite(min) && min>=4.5,String(min))
    return min
  }

  const requests=[]
  page.on('request',r=>requests.push(r.url()))
  await page.setViewport({width:1360,height:860})
  await page.goto(url)
  await page.waitForSelector('.metrics .chart')
  requests.length=0
  assert.equal(await page.$(panel),null)
  for (const name of ['Dev Sandbox','Database 01']) {
    await click(connect(name))
    await waitText('.tab.current',name)
    await page.waitForSelector('.tab.current .dot.on')
  }
  const search='.terminal-find input'
  await shortcut('f')
  await focused(search)
  await page.keyboard.type('Ubuntu')
  await open()
  await shortcut('k')
  await shortcut('f')
  await focused(input)
  await escape()
  await focused(search)
  assert.equal(await value(search),'Ubuntu')
  await page.keyboard.press('Escape')
  await focused('.xterm-helper-textarea')
  for (const theme of ['dark','light']) {
    if (theme==='light') {
      await click('.settings-button')
      await click('[aria-label="主题"] button:nth-child(2)')
      await page.waitForSelector('html[data-theme=light]')
      await click('.settings-panel header button')
      await page.waitForSelector('dialog',{hidden:true})
    }
    await open()
    await selected(0,3)
    assert.match(await text('.broadcast-row:nth-child(3)'),/当前标签/)
    await click(box(1))
    await click(box(2))
    await selected(2,3)
    assert.equal(await disabled(review),true)
    await command('   ')
    await waitText('.warning','不能为空')
    assert.equal(await disabled(review),true)
    await command('a'.repeat(4097))
    await waitText('.warning','4096')
    assert.equal(await disabled(review),true)
    await command('demo')
    await page.keyboard.sendCharacter('first\nsecond')
    await waitText('.warning','已拒绝输入')
    assert.equal(await value(input),'demo')
    assert.equal(await disabled(review),true)
    for (const v of ['ls\r\nid','id\n','id\u0003']) {
      const prevented=await page.$eval(input,(el,v)=>{
        const clip=new DataTransfer()
        clip.setData('text/plain',v)
        return !el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:clip}))
      },v)
      assert.equal(prevented,true)
      assert.equal(await value(input),'demo')
      assert.equal(await disabled(review),true)
    }
    await page.select(panel+' select','2')
    assert.equal(await value(input),'uptime')
    await selected(2,3)
    await click(review)
    await waitText(panel,'发送后回车 · 否')
    await waitText(panel,'不发送回车')
    assert.doesNotMatch(await text(panel),/Database 01/)
    await click(panel+' footer button:last-child')
    await focused(input)
    await click(box(3))
    await click(enter)
    const draft=await layout()
    await click(review)
    await waitText(panel,'发送后回车 · 是')
    assert.match(await text(panel),/请勿广播密码、密钥.*每台目标主机立即执行/)
    assert.deepEqual(await page.$$eval('.broadcast-list strong bdi',els=>els.map(e=>e.textContent)),
      ['Web Production','Dev Sandbox','Database 01'])
    const check=await layout()
    await click(confirm)
    await summary(2,1)
    await waitText('.broadcast-row:nth-child(2)','输入队列已满')
    await waitText('.broadcast-row:nth-child(3)','已入队')
    const report=await layout()
    console.log(theme,'min sampled contrast',Math.min(draft,check,report).toFixed(2))
    await click(result+' footer button')
    await page.waitForSelector(panel,{hidden:true})
  }
  await click('.top-action.audit')
  await page.waitForSelector('.audit-list[aria-busy=false]')
  await page.select('.audit-tools select','terminal')
  await page.type('.audit-tools input[type=search]','广播')
  await waitText('.audit-list','终端命令广播 · 成功 2 · 失败 1')
  assert.equal(await page.$$eval('.audit-list tbody tr',els=>els.length),2)
  assert.match(await text('.audit-list'),/Web Production、Dev Sandbox、Database 01/)
  assert.doesNotMatch(await text('.audit-list'),/uptime|系统负载|输入队列|回车/)
  await click('dialog [aria-label="关闭"]')
  await page.waitForFunction(()=>document.querySelectorAll('.xterm-rows').length===3)
  const echoes=await page.$$eval('.xterm-rows',els=>els.map(e=>(e.textContent.match(/uptime/g)||[]).length))
  assert.deepEqual(echoes,[3,1,3])
  assert.deepEqual(requests,[])
  console.log('preview: 2 batches, fixed middle failure, terminal echoes, focus, validation, snippet, audit, 3 viewport sizes, zero requests after load')

  await page.evaluateOnNewDocument(()=>{
    window.isTauri=true
    const m=window.mock={events:{},callbacks:[],sessions:[],inputs:[],audit:[],unexpected:[],delayLogin:true,delayInput:true}
    const hosts=['Alpha','Beta','Gamma'].map((name,i)=>({
      id:'fixture-'+i,name,username:'demo',host:name.toLowerCase()+'.invalid',port:22,group:'演示',tags:[],
      auth:'key',keyPath:'/demo/unused',mcp:false,fingerprint:'SHA256:'+'A'.repeat(43),
    }))
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}}
    window.__TAURI_INTERNALS__={
      transformCallback(cb){return m.callbacks.push(cb)-1},
      async invoke(name,args) {
        switch (name) {
          case 'get_settings':return {fontSize:14,fontFamily:'default',theme:'dark',scrollback:1000,cursorStyle:'block',cursorBlink:true}
          case 'list_servers':return hosts
          case 'list_snippets':return [{id:'fixture',name:'个人示例',command:'  例子  ',description:'',updatedAt:1}]
          case 'forward_statuses':return []
          case 'plugin:event|listen':m.events[args.event]=m.callbacks[args.handler];return args.handler
          case 'plugin:event|unlisten':case 'terminal_resize':case 'disconnect':return
          case 'connect':
            m.sessions.push(args.sessionId)
            if (m.delayLogin) {
              m.delayLogin=false
              await new Promise(ok=>m.login=ok)
            }
            return hosts.find(h=>h.id===args.id)
          case 'list_files':return {files:[],path:'/demo',truncated:false}
          case 'get_status':return {timestamp:Date.now(),cpu:10,memoryUsed:1,memoryTotal:4,diskUsed:2,diskTotal:10,
            load:[1,1,1],uptime:900,changes:[],high:[false,false,false],historyError:null,alertError:null}
          case 'metric_history':return {start:1,end:100,count:0,series:null}
          case 'terminal_input':
            m.inputs.push(args)
            if (m.delayInput) {
              m.delayInput=false
              await new Promise(ok=>m.release=ok)
            }
            if (m.inputs.length===2) throw Error('mock raw '+args.data)
            return
          case 'audit_broadcast':m.audit.push(args);return
          default:m.unexpected.push(name);throw Error('unexpected IPC')
        }
      },
    }
  })
  await page.reload()
  const login=async (name,pending=false)=>{
    await click(connect(name))
    await waitText('dialog','连接到 '+name)
    await click('dialog .primary')
    await waitText('.tab.current',name)
    if (!pending) await page.waitForSelector('.tab.current .dot.on')
  }
  const disconnect=n=>page.evaluate(i=>mock.events['terminal-'+mock.sessions[i]]({payload:{closed:true}}),n)
  const calls=()=>page.evaluate(()=>mock.inputs)
  const audit=()=>page.evaluate(()=>mock.audit)
  await open()
  await waitText(panel,'暂无已连接')
  await escape()
  await login('Alpha',true)
  await open()
  await selected(0,0)
  assert.equal(await disabled(box(1)),true)
  await page.evaluate(()=>mock.login())
  await selected(0,1)
  await focused(input)
  await escape()
  await login('Beta')
  await login('Gamma')
  await focused('.xterm-helper-textarea')
  await open()
  await shortcut('f')
  await shortcut('k')
  await focused(input)
  await page.keyboard.type('demo')
  await page.keyboard.press('Enter')
  await escape()
  await focused('.xterm-helper-textarea')
  assert.equal(await page.$('.terminal-find,.quick-connect'),null)
  await open()
  await page.select(panel+' select','4')
  assert.equal(await value(input),'  例子  ')
  assert.equal(await disabled(review),true)
  for (const i of [3,2,1]) await click(box(i))
  await selected(3,3)
  await click(enter)
  await click(review)
  await click(panel+' footer button:last-child')
  assert.deepEqual(await calls(),[])
  assert.deepEqual(await audit(),[])
  await click(review)
  await page.$eval(confirm,e=>{e.click();e.click()})
  await page.waitForFunction(()=>mock.inputs.length===1)
  await waitText(panel,'正在广播')
  assert.equal(await page.$(confirm),null)
  await page.evaluate(()=>mock.release())
  await summary(2,1)
  await waitText('.broadcast-row:nth-child(2)','终端输入失败')
  assert.doesNotMatch(await text(panel),/raw|例子/)
  const sessions=await page.evaluate(()=>mock.sessions)
  const first=sessions.map(sessionId=>({sessionId,data:'  例子  \r',broadcastEnter:true}))
  assert.deepEqual(await calls(),first)
  await escape()

  await open()
  await click(box(2))
  await click(box(3))
  await command('  pwd  ')
  await click(review)
  await disconnect(2)
  await selected(1,2)
  assert.equal(await disabled(box(3)),true)
  await waitText(panel,'已移除断开的目标')
  assert.deepEqual(await calls(),first)
  await click(review)
  await waitText(panel,'发送后回车 · 否')
  await click(confirm)
  await summary(1,0)
  const second=[...first,{sessionId:sessions[1],data:'  pwd  ',broadcastEnter:false}]
  assert.deepEqual(await calls(),second)
  await escape()
  await login('Gamma')
  await open()
  await selected(0,3)
  for (const i of [1,2,3]) await click(box(i))
  await command('id')
  await click(review)
  await page.evaluate(()=>mock.delayInput=true)
  await click(confirm)
  await page.waitForFunction(()=>mock.inputs.length===5)
  await disconnect(1)
  await escape()
  await click(trigger)
  await waitText(panel,'正在广播')
  assert.equal(await page.$(input),null)
  await page.evaluate(()=>mock.release())
  await summary(2,1)
  await waitText('.broadcast-row:nth-child(2)','终端连接已关闭')
  const all=await page.evaluate(()=>mock.sessions)
  assert.equal(new Set(all).size,4)
  assert.deepEqual(await calls(),[...second,...[0,3].map(i=>({sessionId:all[i],data:'id',broadcastEnter:false}))])
  const totals=[true,false,true].map((ok,i)=>['fixture-'+i,ok])
  assert.deepEqual(await audit(),[{outcomes:totals},{outcomes:[['fixture-1',true]]},{outcomes:totals}])
  assert.deepEqual(await page.evaluate(()=>mock.unexpected),[])
  await escape()
  await open()
  await selected(0,2)
  await escape()
  const inputs=await calls()
  const counts=all.map(id=>inputs.filter(c=>c.sessionId===id).length)
  assert.deepEqual(counts,[2,2,1,1])
  console.log('verified',counts,'3 metadata-only receipts, cancel, duplicate guard, closed during review and dispatch, reconnect, Esc and shortcuts')
})
