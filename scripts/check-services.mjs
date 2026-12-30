import {mockSnapshot} from './mock-snapshot.mjs'
import assert from 'node:assert/strict'
import {checkPreview} from './preview-browser.mjs'

await checkPreview(async (page,url)=>{
  const open='.status-tabs button:nth-child(2)', metrics='.status-tabs button:first-child'
  const panel='.services', rows='.service-row', input=panel+' input', select=panel+' select'
  const refresh='[aria-label="刷新服务状态"]', time='.snapshot-time time'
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
})
