import {mockSnapshot} from './mock-snapshot.mjs'
import assert from 'node:assert/strict'
import {checkPreview} from './preview-browser.mjs'

await checkPreview(async (page,url)=>{
  const open='.status-tabs button:nth-child(2)', metrics='.status-tabs button:first-child'
  const panel='.services', rows='.service-row', input=panel+' input', select=panel+' select'
  const refresh='[aria-label="刷新服务状态"]', time='.snapshot-time time'
  const journal='.services[aria-label="systemd 服务日志"]', logList=journal+' ol'
  const view=rows+' .read-only', back='[aria-label="返回服务列表"]'
  const reload='[aria-label="刷新服务日志"]', copy='[aria-label="复制可见日志"]'
  const connect=name=>'.server:has([aria-label="'+name+' 选项"]) .connect'
  const click=async s=>{await page.waitForSelector(s,{visible:true});await page.click(s)}
  const text=s=>page.$eval(s,e=>e.innerText)
  const waitText=(s,v)=>page.waitForFunction((s,v)=>document.querySelector(s)?.innerText.includes(v),{},s,v)
  const stamp=()=>page.$eval(time,e=>e.dateTime)
  const names=()=>page.$$eval(rows+' strong',els=>els.map(e=>e.textContent))
  const counts=()=>page.$$eval('.service-counts b',els=>els.map(e=>Number(e.innerText)))
  const query=async q=>{
    await click(input)
    await page.keyboard.down('Control')
    await page.keyboard.press('a')
    await page.keyboard.up('Control')
    await page.keyboard.press('Backspace')
    if (q) await page.keyboard.sendCharacter(q)
  }
  const journalHeights=[]
  const journalLayout=async()=>{
    for (const [width,height] of [[390,680],[640,580],[750,520],[940,650],[1360,860]]) {
      await page.setViewport({width,height})
      if (width===390) {
        await page.waitForSelector('.metrics[hidden]')
        await click('[aria-label="状态面板"]')
      }
      await page.waitForSelector(logList,{visible:true})
      const geometry=await page.$eval(journal,el=>({
        overflow:[el,...el.querySelectorAll(':scope > *,li,li p')].filter(e=>
          e.scrollWidth>e.clientWidth+1 || e.getBoundingClientRect().right>innerWidth+1 ||
          (e===el && e.scrollHeight>e.clientHeight+1)
        ).map(e=>[e.tagName,e.className,e.clientWidth,e.scrollWidth,e.clientHeight,e.scrollHeight]),
        inaccessible:Array.from(el.querySelectorAll('button,select,input')).filter(control=>{
          const r=control.getBoundingClientRect()
          return r.width<24 || r.height<24 || !control.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
        }).map(control=>control.getAttribute('aria-label')),
        wrapped:Array.from(el.querySelectorAll('h2,small')).filter(e=>
          e.clientHeight>parseFloat(getComputedStyle(e).lineHeight)+1).map(e=>e.tagName),
        height:el.querySelector('ol').clientHeight,
      }))
      assert.deepEqual(geometry.overflow,[],width+'×'+height+' '+JSON.stringify(geometry))
      assert.deepEqual(geometry.inaccessible,[],width+'×'+height+' '+JSON.stringify(geometry))
      assert.deepEqual(geometry.wrapped,[],width+'×'+height+' '+JSON.stringify(geometry))
      assert.ok(geometry.height>=90)
      journalHeights.push(geometry.height)
    }
  }
  async function layout() {
    for (const [width,height] of [[750,520],[940,650],[1360,860]]) {
      await page.setViewport({width,height})
      const overflow=await page.$$eval('.status-tabs,.services,.services>.metric-heading,.service-filter,.service-list,.service-row,.snapshot-time',els=>
        els.filter(e=>e.scrollWidth>e.clientWidth+1 || e.getBoundingClientRect().right>innerWidth+1 ||
          (e.className==='services' && e.scrollHeight>e.clientHeight+1)).map(e=>[e.className,e.clientWidth,e.scrollWidth]))
      assert.deepEqual(overflow,[])
    }
    const min=await page.$eval('.metrics',el=>{
      function luminance(color) {
        const [r,g,b]=color.match(/\d+/g).slice(0,3).map(n=>n/255)
          .map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
        return .2126*r+.7152*g+.0722*b
      }
      return Math.min(...Array.from(el.querySelectorAll('.service-counts b,.service-row strong,.service-row span,.service-row p,.service-row code,.snapshot-time'),node=>{
        let container=node
        while(getComputedStyle(container).backgroundColor==='rgba(0, 0, 0, 0)') container=container.parentElement
        const fg=luminance(getComputedStyle(node).color),bg=luminance(getComputedStyle(container).backgroundColor)
        return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)
      }))
    })
    assert.ok(Number.isFinite(min) && min>=4.5,String(min))
    console.log('service text min contrast',min.toFixed(2))
  }

  const requests=[]
  page.on('request',req=>requests.push(req.url()))
  await page.setViewport({width:1360,height:860})
  await page.goto(url)
  await page.waitForSelector('.metrics .chart')
  requests.length=0
  assert.equal(await page.$(panel),null)
  await click(open)
  await page.waitForSelector(time)
  assert.deepEqual(await counts(),[6,2,1])
  assert.equal((await names()).length,6)
  assert.match(await text(rows),/loaded \/ active \/ running/)
  await layout()
  await page.evaluate(()=>{
    window.clipboardWrites=0
    Object.defineProperty(navigator,'clipboard',{value:{async writeText(){window.clipboardWrites++}}})
  })
  await click(view)
  await waitText(logList,'演示任务已完成')
  await waitText(journal,'敏感')
  await journalLayout()
  await query('启动')
  await click(copy)
  await waitText(journal,'已模拟复制')
  assert.equal(await page.evaluate(()=>window.clipboardWrites),0)
  await click(back)
  await click('.settings-button')
  await click('[aria-label="主题"] button:nth-child(2)')
  await page.waitForSelector('html[data-theme=light]')
  await click('.settings-panel header button')
  await page.waitForSelector('dialog',{hidden:true})
  await layout()
  await query('GATeWay.Ser')
  assert.deepEqual(await names(),['harbor-gateway.service'])
  await query('资源同步')
  assert.deepEqual(await names(),['tide-sync.service'])
  await click(view)
  await waitText(logList,'tide-sync.service')
  await journalLayout()
  await click(back)
  assert.equal(await page.$eval(input,e=>e.value),'资源同步')
  await page.select(select,'stopped')
  await waitText(panel,'没有匹配的服务')
  await query('')
  assert.deepEqual(await names(),['beacon-export.service'])
  for (const [key,n] of [['running',2],['other',2],['failed',1]]) {
    await page.select(select,key)
    assert.equal((await names()).length,n)
    assert.deepEqual(await counts(),[6,2,1])
  }
  const first=await stamp()
  await click(refresh)
  await page.waitForSelector(refresh+':disabled')
  await page.waitForFunction((s,t)=>document.querySelector(s)?.dateTime>t,{},time,first)
  const second=await stamp()
  assert.deepEqual(await names(),['tide-sync.service'])
  await click(connect('Database 01'))
  await waitText(panel,'reef-store.service')
  assert.deepEqual(await counts(),[2,1,0])
  assert.equal(await page.$eval(select,e=>e.value),'all')
  await click('.tab:first-child .tabname')
  await waitText(panel,'tide-sync.service')
  assert.equal(await stamp(),second)
  assert.equal(await page.$eval(select,e=>e.value),'failed')
  await click(metrics)
  await page.waitForSelector('.metrics .chart')
  await click(open)
  assert.equal(await stamp(),second)
  await click('.top-action.audit')
  await page.waitForSelector('.audit-list[aria-busy=false]')
  await page.select('.audit-tools select','services')
  assert.equal(await page.$$eval('.audit-list tbody tr',els=>els.length),3)
  assert.match(await text('.audit-list'),/读取 systemd 服务状态/)
  assert.doesNotMatch(await text('.audit-list'),/\.service|资源同步|GATeWay|systemctl|running/)
  await click('dialog [aria-label="关闭"]')
  await click('[aria-label="关闭 Database 01"]')
  await click('[aria-label="关闭 Web Production"]')
  await waitText('.metrics','当前未连接')
  assert.equal(await page.$(refresh),null)
  assert.deepEqual(requests,[])
  console.log('preview: counts, search, filters, refresh time, tab isolation, audit, offline, two themes, three viewports, zero requests after load')

  // Resolve mock desktop calls out of order and exercise a failed refresh
  // without opening a socket or granting a new IPC capability.
  await mockSnapshot(page,'list_services')
  await page.reload()
  requests.length=0
  await page.evaluate(()=>{
    const bridge=window.__TAURI_INTERNALS__, invoke=bridge.invoke.bind(bridge)
    mock.logs=[]
    mock.receipts=[]
    mock.copies=[]
    Object.defineProperty(navigator,'clipboard',{value:{async writeText(text){
      if (mock.denyCopy) throw Error('fake clipboard diagnostic')
      mock.copies.push(text)
    }}})
    bridge.invoke=async(name,args)=>{
      if (name==='read_journal') return new Promise((ok,fail)=>mock.logs.push({args,ok,fail}))
      if (name==='audit_journal_copy') { mock.receipts.push(args); return }
      return invoke(name,args)
    }
  })
  await click(open)
  await waitText('.metrics','当前未连接')
  assert.equal(await page.evaluate(()=>mock.requests.length),0)
  const login=async name=>{
    await click(connect(name))
    await waitText('dialog','连接到 '+name)
    await click('dialog .primary')
    await waitText('.tab.current',name)
    await page.waitForSelector(refresh+':disabled')
  }
  const respond=(n,name)=>page.evaluate((n,name)=>mock.pending[n].ok(!name ? [] : [
    {name:name+'.service',load:'loaded',active:'active',sub:'running',description:'<img src="/fake"> & <b>普通文本</b>'},
  ]),n,name)
  await login('Alpha')
  await click(metrics)
  await click(open)
  await page.$eval(refresh,e=>{e.click();e.click()})
  assert.equal(await page.evaluate(()=>mock.requests.length),1)
  await login('Beta')
  await respond(1,'second')
  await waitText(panel,'second.service')
  const before=await stamp()
  await respond(0,'first')
  await page.waitForFunction(()=>document.querySelector('.services time')!==null)
  assert.deepEqual(await names(),['second.service'])
  assert.equal(await text(rows+' p'),'<img src="/fake"> & <b>普通文本</b>')
  assert.equal(await page.$(rows+' img,'+rows+' b'),null)
  await query('普通文本')
  await page.$eval(refresh,e=>{e.click();e.click()})
  await page.waitForSelector(refresh+':disabled')
  await page.evaluate(()=>mock.pending[2].fail('读取 systemd 服务状态超时，请稍后重试'))
  await waitText(panel,'超时')
  assert.equal(await stamp(),before)
  assert.deepEqual(await names(),['second.service'])
  await click(refresh)
  await respond(3,'')
  await waitText(panel,'暂无服务')
  assert.deepEqual(await counts(),[0,0,0])
  assert.equal(await page.$('.services .warning'),null)
  await click('.tab:first-child .tabname')
  await waitText(panel,'first.service')
  await click(refresh)
  await click('[aria-label="关闭 Alpha"]')
  await login('Alpha')
  await respond(5,'new-session')
  await waitText(panel,'new-session.service')
  await respond(4,'closed-session')
  await page.waitForFunction(()=>document.querySelector('.services time')!==null)
  assert.deepEqual(await names(),['new-session.service'])
  const {sessions,calls,unexpected}=await page.evaluate(()=>({sessions:mock.sessions,calls:mock.requests,unexpected:mock.unexpected}))
  assert.equal(new Set(sessions).size,3)
  assert.deepEqual(calls,[0,1,1,1,0,2].map(i=>({sessionId:sessions[i]})))
  assert.deepEqual(unexpected,[])
  console.log('mock IPC: sessionId only, duplicate prevention, out-of-order replies, literal text, retry, empty array and reconnect isolation')

  const logReply=(n,entries)=>page.evaluate((n,entries)=>mock.logs[n].ok(entries),n,entries)
  const logCalls=()=>page.evaluate(()=>mock.logs.map(x=>x.args))
  const entry=(message,timestamp=0)=>({timestamp,message})
  const longer='x'.repeat(247)+'.service'
  const short='new-session.service'
  const alpha=sessions[2], beta=sessions[1]
  const forTab=name=>'.tab:has([aria-label="关闭 '+name+'"]) .tabname'
  const unitView=name=>'button[aria-label="查看 '+name+' 的日志"]'
  await click(refresh)
  await page.evaluate(names=>mock.pending[6].ok(names.map(name=>({
    name,load:'loaded',active:'active',sub:'running',description:'demo',
  }))),[short,longer,'-bad.service','one\\x2dshot.service','x..y.service'])
  await page.waitForSelector(unitView(longer))
  assert.equal((await page.$$(view)).length,2)
  assert.deepEqual(await logCalls(),[])
  await click(unitView(short))
  await page.waitForSelector(reload+':disabled')
  await click(back)
  await click(unitView(longer))
  await page.waitForSelector(copy+':disabled')
  await page.$eval(reload,e=>{e.click();e.click()})
  assert.deepEqual(await logCalls(),[short,longer].map(unit=>({sessionId:alpha,unit,lines:200})))
  const markup='<img src="/fake-log"> WARN [a.b]  '
  await logReply(1,[entry(markup),entry('hidden'),entry('warn [a.b] 中文',1234)])
  await waitText(journal,'3 / 3 行')
  const logTime=await stamp()
  await logReply(0,[entry('late unit')])
  await click(metrics)
  await click(open)
  assert.equal(await stamp(),logTime)
  assert.equal(await page.$(logList+' img'),null)
  assert.doesNotMatch(await text(logList),/late unit/)
  assert.deepEqual(await page.$$eval(select+' option',els=>els.map(e=>e.value)),['50','100','200','500'])
  await query('.*')
  await waitText(logList,'没有匹配的日志')
  await page.waitForSelector(copy+':disabled')
  await query('  wArN [a.b]  ')
  await waitText(journal,'2 / 3 行')
  await click(copy)
  await waitText(journal,'已复制 2 行')
  const clipboard='1970-01-01T00:00:00.000Z '+markup+'\n1970-01-01T00:00:01.234Z warn [a.b] 中文'
  assert.deepEqual(await page.evaluate(()=>mock.copies),[clipboard])
  await page.evaluate(()=>mock.denyCopy=true)
  await click(copy)
  await waitText(journal,'复制失败')
  assert.doesNotMatch(await text(journal),/fake clipboard diagnostic/)
  assert.equal((await logCalls()).length,2)
  await page.select(select,'50')
  await page.waitForSelector(reload+':disabled')
  await page.waitForSelector(select+':disabled')
  await page.evaluate(()=>mock.logs[2].fail('读取超时 fake remote diagnostic'))
  await waitText(journal,'仍显示上次结果')
  assert.equal(await stamp(),logTime)
  assert.doesNotMatch(await text(journal),/fake remote diagnostic/)
  assert.equal(await page.$$eval(logList+' p',els=>els.map(p=>p.textContent).join('\n')),clipboard)
  await journalLayout()
  await page.$eval(reload,e=>{e.click();e.click()})
  await logReply(3,[])
  await waitText(logList,'暂无日志')
  await page.waitForSelector(copy+':disabled')
  assert.equal(await page.$(journal+' .warning'),null)
  assert.notEqual(await stamp(),logTime)
  await query('')
  await page.select(select,'100')
  await logReply(4,[entry('恢复')])
  await waitText(logList,'恢复')
  await page.select(select,'500')
  await logReply(5,Array.from({length:500},(_,i)=>entry(i===499?'x'.repeat(16000)+' tail':String(i),i)))
  await waitText(journal,'500 / 500 行')
  await journalLayout()
  await query('tail')
  await waitText(journal,'1 / 500 行')
  const retained=await stamp()
  await click(forTab('Beta'))
  await waitText(panel,'暂无服务')
  await click(refresh)
  await respond(7,'new-session')
  await click(view)
  await page.evaluate(()=>mock.logs[6].fail('demo failure'))
  await waitText(journal,'读取失败')
  assert.equal(await page.$(time),null)
  assert.doesNotMatch(await text(logList),/暂无日志|tail/)
  await click(reload)
  await click(forTab('Alpha'))
  await logReply(7,[entry('Beta only')])
  await waitText(journal,'1 / 500 行')
  assert.equal(await stamp(),retained)
  assert.equal(await page.$eval(input,e=>e.value),'tail')
  assert.equal(await page.$eval(select,e=>e.value),'500')
  assert.doesNotMatch(await text(logList),/Beta only/)
  await click(reload)
  await click('[aria-label="关闭 Alpha"]')
  await waitText(logList,'Beta only')
  assert.equal(await page.$eval(input,e=>e.value),'')
  await login('Alpha')
  await respond(8,'new-session')
  await click(view)
  await logReply(9,[entry('fresh only')])
  await waitText(logList,'fresh only')
  await logReply(8,[entry('late session')])
  await click(forTab('Beta'))
  await waitText(logList,'Beta only')
  await click(forTab('Alpha'))
  await waitText(logList,'fresh only')
  assert.equal(await page.$eval(input,e=>e.value),'')
  assert.equal(await page.$eval(select,e=>e.value),'200')
  const result=await page.evaluate(()=>({sessions:mock.sessions,receipts:mock.receipts,
    unexpected:mock.unexpected,lists:mock.requests}))
  assert.equal(new Set(result.sessions).size,4)
  const fresh=result.sessions[3]
  assert.deepEqual(await logCalls(),[
    [alpha,short,200],[alpha,longer,200],[alpha,longer,50],[alpha,longer,50],[alpha,longer,100],
    [alpha,longer,500],[beta,short,200],[beta,short,200],[alpha,longer,500],[fresh,short,200],
  ].map(([sessionId,unit,lines])=>({sessionId,unit,lines})))
  assert.deepEqual(result.lists.slice(6),[alpha,beta,fresh].map(sessionId=>({sessionId})))
  assert.deepEqual(result.receipts,[true,false].map(success=>({sessionId:alpha,success})))
  assert.deepEqual(result.unexpected,[])
  assert.deepEqual(requests,[])
  console.log('journal layout checks',journalHeights.length,'minimum list height',Math.min(...journalHeights))
  console.log('journal: 10 reads across 3 sessions, 2 copy receipts, 4 limits, 500 rows, 5 viewports, 2 themes, no unexpected IPC or post-load requests')
})
