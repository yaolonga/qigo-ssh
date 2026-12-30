import assert from 'node:assert/strict'
import {checkPreview} from './preview-browser.mjs'
import {snapshotLayout} from './snapshot-layout.mjs'
import {mockSnapshot} from './mock-snapshot.mjs'

await checkPreview(async (page,url)=>{
  const tabs='.status-tabs button',open=tabs+':nth-child(7)',toggle='[aria-label="状态面板"]'
  const labels=['主机状态','系统服务','进程状态','容器','端口','磁盘','网络']
  const views=['.metric-body','.services','.processes','.containers','.ports','.disks','.interfaces']
  const panel='.interfaces', row='.interface-row', time=panel+' time', input=panel+' input'
  const refresh='[aria-label="刷新网络接口"]'
  const click=async s=>{await page.waitForSelector(s,{visible:true});await page.click(s)}
  const connect=name=>click('.server:has([aria-label="'+name+' 选项"]) .connect')
  const text=s=>page.$eval(s,e=>e.innerText)
  const waitText=(s,v)=>page.waitForFunction((s,v)=>document.querySelector(s)?.innerText.includes(v),{},s,v)
  const counts=()=>page.$$eval('.interface-counts b',nodes=>nodes.map(e=>Number(e.innerText)))
  const names=()=>page.$$eval(row+' strong',nodes=>nodes.map(e=>e.textContent))
  const stamp=()=>page.$eval(time,e=>e.dateTime)
  const value=()=>page.$eval(input,e=>e.value)
  const ctrl=async key=>{
    await page.keyboard.down('Control')
    await page.keyboard.press(key)
    await page.keyboard.up('Control')
  }
  async function query(q) {
    await click(input)
    await ctrl('a')
    await page.keyboard.press('Backspace')
    if (q) await page.keyboard.sendCharacter(q)
    assert.equal(await value(),q)
  }
  const {fits,layout}=snapshotLayout(page,'interface')

  // The column width changes with the selected view. Verify actual button
  // bounds and hit targets after each change, including the overlay layout.
  async function switchViews(width,height) {
    await page.setViewport({width,height})
    if (width<750) {
      await page.waitForSelector('.metrics[hidden]')
      await click(toggle)
    }
    await page.waitForSelector(time,{visible:true})
    for (const [i,selector] of views.entries()) {
      await click(tabs+':nth-child('+(i+1)+')')
      await page.waitForSelector(selector,{visible:true})
      const result=await page.$$eval(tabs,buttons=>{
        const bar=buttons[0].parentElement
        const box=bar.getBoundingClientRect()
        const bad=buttons.filter(b=>{
          const r=b.getBoundingClientRect()
          return r.left<box.left || r.right>box.right || r.top<box.top || r.bottom>box.bottom ||
            r.width<24 || r.height<24 || b.scrollWidth>b.clientWidth+1 || b.scrollHeight>b.clientHeight+1 ||
            document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)!==b
        })
        return {
          labels:buttons.map(b=>b.innerText),
          pressed:buttons.filter(b=>b.getAttribute('aria-pressed')==='true').map(b=>b.innerText),
          fits:box.left>=0 && box.right<=innerWidth && bar.scrollWidth<=bar.clientWidth+1,
          bad:bad.map(b=>b.innerText),
        }
      })
      assert.deepEqual(result,{labels,pressed:[labels[i]],fits:true,bad:[]})
    }
    await fits()
    await page.setViewport({width:1360,height:860})
    await page.waitForSelector(time,{visible:true})
  }

  const requests=[]
  page.on('request',req=>requests.push(req.url()))
  await page.setViewport({width:1360,height:860})
  await page.goto(url)
  await page.waitForSelector('.metrics .chart')
  requests.length=0
  const original=await page.$('.xterm')
  assert.equal(await page.$(panel),null)
  await click(open)
  await page.waitForSelector(time)
  const first=await stamp()
  assert.match(await text(panel),/网络接口[\s\S]*只读[\s\S]*IP \/ MAC 仅存内存，请勿外发/)
  assert.equal(await page.$(row+' button,'+row+' a'),null)
  assert.deepEqual(await counts(),[3,2])
  assert.deepEqual(await names(),['ens3','tunnel0','ens4'])
  assert.deepEqual(await page.$$eval(row+' span',els=>els.map(e=>e.innerText)),['已启用 UP','已启用 UP','已停用 DOWN'])
  assert.deepEqual(await page.$$eval(row+' dd',els=>els.map(e=>e.innerText)),[
    'UP','02:00:00:ab:10:01','192.0.2.10/24\n192.0.2.11/24','2001:db8:10::a/64',
    'UNKNOWN','—','2001:db8:42::2/128','DOWN','02:00:00:ab:10:02','无地址',
  ])
  await layout('dark')
  await switchViews(750,520)
  await switchViews(390,680)
  await click('.settings-button')
  await click('[aria-label="主题"] button:last-child')
  await page.waitForSelector('html[data-theme=light]')
  await click('.settings-panel header button')
  await page.waitForSelector('dialog',{hidden:true})
  await layout('light')
  await switchViews(640,580)
  await switchViews(390,680)
  assert.equal(await stamp(),first)
  for (const [needle,expected] of [[' ENS4 ',['ens4']],['2.11/24',['ens3']],['AB:10',['ens3','ens4']],['DB8:42',['tunnel0']]]) {
    await query(needle)
    assert.deepEqual(await names(),expected)
    assert.deepEqual(await counts(),[3,2])
  }
  await query('no-such-nic')
  await waitText(panel,'没有匹配的网络接口')
  await query('TuNNel')
  await page.$eval(refresh,e=>{e.click();e.click()})
  await page.waitForFunction((s,t)=>document.querySelector(s)?.dateTime>t,{},time,first)
  const second=await stamp()
  await click('[aria-label="专注终端"]')
  await page.waitForSelector(panel,{hidden:true})
  await click('[aria-label="恢复布局"]')
  await page.waitForSelector(time)
  assert.equal(await stamp(),second)
  assert.equal(await value(),'TuNNel')
  assert.ok(await page.evaluate(el=>el===document.querySelector('.xterm'),original))
  await connect('Database 01')
  await waitText(panel,'db0')
  assert.deepEqual(await counts(),[2,2])
  assert.equal(await value(),'')
  const database=await stamp()
  await click('.split-trigger')
  await click('.split-option')
  await click('[data-pane=second] .xterm-screen')
  await waitText(panel,'tunnel0')
  assert.equal(await stamp(),second)
  assert.equal(await value(),'TuNNel')
  await click('[data-pane=first] .pane-name')
  await waitText(panel,'db0')
  assert.equal(await stamp(),database)
  await click('.split-trigger')
  await connect('Staging')
  await waitText(panel,'暂无网络接口')
  assert.deepEqual(await counts(),[0,0])
  assert.ok(await stamp())
  await connect('Dev Sandbox')
  await waitText(panel,'找不到 ip')
  assert.equal(await page.$('.interface-counts,'+time),null)
  await click('.top-action.audit')
  await page.waitForSelector('.audit-list[aria-busy=false]')
  await page.select('.audit-tools select','interfaces')
  assert.deepEqual(await page.$$eval('.audit-list tbody tr',els=>els.map(e=>[
    e.querySelector('strong').textContent,e.cells[3].textContent,e.querySelector('.audit-result').textContent,
  ])),['Dev Sandbox','Staging','Database 01','Web Production','Web Production']
    .map((name,i)=>[name,'读取网络接口',i===0?'失败':'成功']))
  assert.doesNotMatch(await text('.audit-list'),/ens3|ens4|db0|tunnel|192\.0\.2|02:00|db8|no-such-nic|找不到|ip -j/i)
  await click('dialog [aria-label="关闭"]')
  assert.deepEqual(await page.evaluate(()=>[Object.entries(localStorage),sessionStorage.length]),[[['harbor-ssh.demo.palette','light']],0])
  assert.deepEqual(requests,[])
  console.log('preview: seven clickable views at narrow widths, addresses, counts, search, refresh, split focus, empty, missing ip, 5 static audit events, zero requests after load')

  await mockSnapshot(page,'list_interfaces')
  await page.reload()
  await click(open)
  await waitText('.metrics','当前未连接，连接后可查看网络接口')
  assert.equal(await page.$(refresh),null)
  requests.length=0
  const login=async name=>{
    await connect(name)
    await waitText('dialog','连接到 '+name)
    await click('dialog .primary')
    await waitText('.tab.current',name)
  }
  const calls=()=>page.evaluate(()=>mock.requests.length)
  const pending=async n=>{
    await page.waitForSelector(refresh+':disabled')
    assert.equal(await calls(),n+1)
  }
  const fail=n=>page.evaluate(n=>mock.pending[n].fail('读取网络接口超时，请稍后手动刷新'),n)
  const respond=(n,rows)=>page.evaluate((n,rows)=>mock.pending[n].ok(rows),n,rows)
  const alpha={name:'alpha0',up:true,operState:'UP',mac:'02:00:00:00:00:01',ipv4:['198.51.100.11/24'],ipv6:[]}
  const beta={name:'beta<img>',up:false,operState:'DOWN',mac:null,ipv4:[],ipv6:[]}
  await page.evaluate(()=>mock.delayLogin=true)
  await login('Alpha')
  await page.waitForFunction(()=>!!mock.login)
  assert.equal(await calls(),0)
  await click(toggle)
  await page.evaluate(()=>mock.login())
  await page.waitForSelector('.tab.current .dot.on')
  assert.equal(await calls(),0)
  await click(toggle)
  await pending(0)
  await fail(0)
  await waitText(panel,'查询失败')
  assert.equal(await page.$(time+','+row+',.interface-counts'),null)
  await click(tabs+':first-child')
  await click(open)
  await waitText(panel,'超时')
  assert.equal(await calls(),1)
  assert.equal(await page.evaluate(()=>mock.samples),1)
  await page.$eval(refresh,e=>{e.click();e.click()})
  await click(toggle)
  await click(toggle)
  await pending(1)
  await login('Beta')
  await pending(2)
  await respond(2,[beta,{...alpha,name:'other0'}])
  await waitText(panel,beta.name)
  const before=await stamp()
  await respond(1,[alpha])
  assert.deepEqual(await names(),[beta.name,'other0'])
  assert.equal(await page.$(row+' img'),null)
  await query('beTA')
  await page.keyboard.press('Enter')
  await ctrl('f')
  assert.equal(await page.$('.terminal-find'),null)
  await click(refresh)
  await pending(3)
  await fail(3)
  await waitText(panel,'仍显示上次结果')
  await page.setViewport({width:750,height:520})
  await fits()
  await page.setViewport({width:1360,height:860})
  await page.waitForFunction(()=>mock.samples>=3)
  assert.equal(await calls(),4)
  assert.equal(await stamp(),before)
  assert.equal(await value(),'beTA')
  assert.deepEqual(await names(),[beta.name])
  assert.deepEqual(await counts(),[2,1])
  await click(refresh)
  await pending(4)
  await respond(4,[{...alpha,name:'beta2'}])
  await waitText(panel,'beta2')
  assert.deepEqual(await counts(),[1,1])
  assert.equal(await page.$(panel+' .warning'),null)
  assert.ok(await stamp()>before)
  await click('.tab:first-child .tabname')
  await waitText(panel,'alpha0')
  await query('alp')
  await click(refresh)
  await pending(5)
  await page.evaluate(()=>mock.callbacks[0]({payload:{closed:true}}))
  await waitText('.metrics','连接已断开')
  assert.equal(await page.$(panel),null)
  await login('Alpha')
  await pending(6)
  await respond(6,[{...alpha,name:'fresh0'}])
  await waitText(panel,'fresh0')
  await respond(5,[alpha])
  assert.equal(await value(),'')
  assert.deepEqual(await names(),['fresh0'])
  await click(refresh)
  await pending(7)
  const long={...alpha,name:'n'.repeat(15),ipv6:Array.from({length:128},(_,i)=>
    '2001:0db8:abcd:1234:5678:90ab:cdef:'+i.toString(16).padStart(4,'0')+'/128'),ipv4:[]}
  await respond(7,[long,...Array.from({length:1023},(_,i)=>({...alpha,name:'net'+i}))])
  await waitText(panel,'显示 1024 / 1024')
  assert.equal((await names()).length,1024)
  await query('cdef:007f')
  assert.deepEqual(await names(),[long.name])
  assert.equal(await page.$$eval(row+' code',els=>els.length),128)
  await page.setViewport({width:750,height:520})
  await fits()
  const {sessions,requests:ipc,unexpected}=await page.evaluate(()=>({
    sessions:mock.sessions,requests:mock.requests,unexpected:mock.unexpected,
  }))
  assert.equal(sessions.length,3)
  assert.equal(new Set(sessions).size,3)
  assert.deepEqual(ipc,[0,0,1,1,1,0,2,2].map(i=>({sessionId:sessions[i]})))
  assert.deepEqual(unexpected,[])
  assert.deepEqual(requests,[])
  console.log('mock IPC: 8 sessionId-only calls across 3 sessions, initial failure, retained snapshot/time, recovery, reconnect, late response, 1024 rows, 128 addresses, zero terminal inputs, generic commands or network requests')
})
