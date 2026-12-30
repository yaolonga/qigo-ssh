import assert from 'node:assert/strict'
import {checkPreview} from './preview-browser.mjs'

await checkPreview(async (page,url)=>{
  const first='[data-pane=first]', second='[data-pane=second]'
  const terminal='.xterm-helper-textarea', search='.terminal-find input', trigger='.split-trigger'
  const wide={width:1360,height:860}
  const click=async s=>{await page.waitForSelector(s,{visible:true});await page.click(s)}
  const connect=name=>click('.server:has([aria-label="'+name+' 选项"]) .connect')
  const text=s=>page.$eval(s,e=>e.innerText)
  const waitText=(s,v)=>page.waitForFunction((s,v)=>document.querySelector(s)?.textContent.includes(v),{},s,v)
  const focused=s=>page.waitForFunction(s=>document.activeElement?.matches(s),{},s)
  const ctrl=async key=>{
    await page.keyboard.down('Control')
    await page.keyboard.press(key)
    await page.keyboard.up('Control')
  }
  const escape=async()=>{
    await page.keyboard.press('Escape')
    await page.waitForSelector('dialog',{hidden:true})
  }
  const enter=()=>page.keyboard.press('Enter')
  const choose=async (name,phase='已连接')=>{
    await click(trigger)
    await page.waitForSelector('.split-picker[open]')
    const options=await page.$$eval('.split-option',els=>els.map(e=>[e.querySelector('strong').textContent,e.lastChild.textContent]))
    const names=await page.$$eval('.tab:not(.current) .tabname span',els=>els.map(e=>e.textContent))
    assert.deepEqual(options.map(([name])=>name),names)
    const n=names.indexOf(name)
    assert.equal(options[n]?.[1],phase)
    await click('.split-option:nth-of-type('+(n+1)+')')
    await focused(first+' '+terminal)
    assert.equal(await text(trigger),'退出分屏')
    assert.equal(await text(second+' .pane-name bdi'),name)
  }
  const activate=async (s,name)=>{
    await click(s+' .xterm-screen')
    await focused(s+'[data-active=true] '+terminal)
    assert.equal(await text('.tab.current .tabname'),name)
    assert.equal(await text('.pane-name[aria-pressed=true] bdi'),name)
  }
  const single=async name=>{
    await page.waitForSelector('.pane-divider',{hidden:true})
    await focused('.console[data-active=true] '+terminal)
    assert.equal(await text('.tab.current .tabname'),name)
    assert.equal(await text(trigger),'分屏')
    assert.equal(await page.$$eval('.console',els=>els.filter(e=>getComputedStyle(e).visibility==='visible').length),1)
  }
  const capture=()=>page.evaluateHandle(()=>[...document.querySelectorAll('.xterm')])
  const preserved=async nodes=>assert.ok(await page.evaluate(nodes=>
    nodes.every((e,i)=>e===document.querySelectorAll('.xterm')[i]),nodes))
  const find=async (term,count,s)=>{
    await ctrl('f')
    await focused(search)
    assert.equal(await page.$eval(search,e=>e.value),'')
    await page.keyboard.type(term)
    await waitText('.terminal-find output',count)
    assert.equal(await text('.terminal-find output'),count)
    if (s) await page.waitForSelector(s+' .find-highlights i.current')
    assert.equal(await page.$('.console[data-active=false] .find-highlights'),null)
  }
  const layout=async direction=>{
    await page.waitForSelector('.terminal[data-layout='+direction+']')
    // Wait through the trailing fit and the DOM renderer's animation frame.
    await new Promise(r=>setTimeout(r,200))
    const actual=await page.evaluate(()=>{
      const panes=['first','second'].map(id=>document.querySelector('[data-pane='+id+']'))
      const bounds=panes.map(e=>e.getBoundingClientRect())
      const [a,b]=bounds
      const rect=document.querySelector('.pane-divider').getBoundingClientRect()
      const overflow=[...document.querySelectorAll('.app,.top,.bar,.tab-strip,.toolbar,.center>.terminal,.pane-heading,.pane-name,.terminal-body')]
        .filter(e=>e.scrollWidth>e.clientWidth+1 || e.getBoundingClientRect().right>innerWidth+1)
        .map(e=>e.className)
      const fits=panes.every(e=>{
        const area=e.querySelector('.terminal-body').getBoundingClientRect()
        const screen=e.querySelector('.xterm-screen').getBoundingClientRect()
        const rows=e.querySelector('.xterm-rows').childElementCount
        return rows>=2 && screen.width>0 && screen.width<=area.width+1 && area.width-screen.width<38 &&
          screen.height<=area.height+1 && area.height-screen.height<screen.height/rows+1 &&
          e.contains(document.elementFromPoint(screen.x+screen.width/2,screen.y+screen.height/2))
      })
      return {direction:a.right<=rect.left+1 && rect.right<=b.left+1?'columns':
        a.bottom<=rect.top+1 && rect.bottom<=b.top+1?'stacked':'overlap',
        minWidth:Math.min(a.width,b.width),minHeight:Math.min(a.height,b.height),fits,overflow,
        pageWidth:document.documentElement.scrollWidth,windowWidth:innerWidth}
    })
    assert.deepEqual(actual.overflow,[],JSON.stringify(actual))
    assert.equal(actual.pageWidth,actual.windowWidth)
    assert.equal(actual.direction,direction)
    assert.ok(actual.minWidth>=299 && actual.minHeight>=123 && actual.fits,JSON.stringify(actual))
  }
  const requests=[]
  page.on('request',r=>requests.push(r.url()))
  await page.setViewport(wide)
  await page.goto(url)
  await waitText('.xterm-rows','deploy@')
  requests.length=0
  assert.ok(await page.$(trigger+':disabled'))
  await page.keyboard.type('pw')
  await connect('Database 01')
  await waitText('.console:nth-child(2) .xterm-rows','admin@')
  await page.keyboard.type('who')
  const original=await capture()
  await choose('Web Production')
  await layout('columns')
  await preserved(original)
  await waitText(first+' .xterm-rows','$ who')
  await waitText(second+' .xterm-rows','$ pw')
  await page.keyboard.type('ami')
  await enter()
  await waitText(first+' .xterm-rows','whoamiadmin')
  await activate(second,'Web Production')
  await page.keyboard.type('d')
  await enter()
  await waitText(second+' .xterm-rows','/home/deploy')
  assert.doesNotMatch(await text(first+' .xterm-rows'),/deploy@/)
  await find('deploy@','1/4',second)
  await activate(first,'Database 01')
  assert.equal(await page.$('.terminal-find,.find-highlights'),null)
  await find('deploy@','无匹配')
  await escape()
  await find('admin@','1/4',first)
  await escape()
  await click('.status-tabs button:nth-child(2)')
  await waitText('.services','reef-store.service')
  await activate(second,'Web Production')
  await waitText('.services','harbor-gateway.service')
  await click('.status-tabs button:nth-child(3)')
  await waitText('.processes','tide worker')
  await layout('stacked')
  await activate(first,'Database 01')
  await waitText('.processes','reef-store')
  await click('.status-tabs button:first-child')
  await page.waitForSelector('.metrics .chart')
  console.log('demo: both pending lines, independent prompts, search count/highlights, service and process focus')
  for (const theme of ['dark','light']) {
    if (theme==='light') {
      await click('.settings-button')
      await click('[aria-label="主题"] button:last-child')
      await click('[aria-label="光标样式"] button:last-child')
      await page.select('[name=fontFamily]','dejaVu')
      await click('[name=fontSize]')
      await ctrl('a')
      await page.keyboard.type('16')
      await page.waitForFunction(()=>[...document.querySelectorAll('.xterm-rows')].every(e=>{
        const s=getComputedStyle(e)
        return s.fontSize==='16px' && s.fontFamily.includes('DejaVu Sans Mono')
      }))
      await escape()
      await focused(first+' '+terminal)
    }
    const colors=await page.$$eval('.console',els=>els.map(el=>[
      getComputedStyle(el.querySelector('.pane-heading')).backgroundColor,getComputedStyle(el).boxShadow,
      getComputedStyle(el.querySelector('.xterm-viewport')).backgroundColor,
    ]))
    assert.notEqual(colors[0][0],colors[1][0])
    assert.notEqual(colors[0][1],colors[1][1])
    assert.ok(colors.every(c=>c[2]===(theme==='light'?'rgb(248, 250, 252)':'rgb(11, 20, 35)')))
    for (const [width,height] of [[940,650],[750,520],[640,580],[390,680],[1360,860]]) {
      await page.setViewport({width,height})
      await layout(width===1360?'columns':'stacked')
    }
    await preserved(original)
    console.log(theme,'two focused states and distinct panes at five viewport sizes')
  }
  await activate(second,'Web Production')
  await click(trigger)
  await single('Web Production')
  await preserved(original)
  await connect('Dev Sandbox')
  await page.waitForSelector('.tab:nth-child(3) .dot.on')
  await choose('Database 01')
  await click('.tab:first-child .tabname')
  await single('Web Production')
  await choose('Database 01')
  await activate(second,'Database 01')
  await page.keyboard.type('exit')
  await enter()
  await waitText(second+' .pane-name','已断开')
  await waitText(second+' .xterm-rows','连接已关闭')
  await focused(second+' '+terminal)
  await activate(first,'Web Production')
  await click(trigger)
  await single('Web Production')
  await choose('Database 01','已断开 · 只读')
  await preserved(original)
  await original.dispose()
  await click('[aria-label="关闭 Database 01"]')
  await single('Web Production')
  await choose('Dev Sandbox')
  await click('[aria-label="关闭 Web Production"]')
  await single('Dev Sandbox')
  assert.ok(await page.$(trigger+':disabled'))
  assert.deepEqual(await page.evaluate(()=>[Object.entries(localStorage),sessionStorage.length]),[[['harbor-ssh.demo.palette','light']],0])
  assert.deepEqual(requests,[])
  console.log('demo: exit, outside selection, offline history, both close paths, only theme stored, no network after load')

  // Simulate only the established desktop commands. Any extra call (including
  // a second login, a persistence operation or a split audit) fails the check.
  await page.evaluateOnNewDocument(()=>{
    window.isTauri=true
    const m=window.mock={callbacks:[],events:{},sessions:[],inputs:[],resizes:[],closed:[],unexpected:[]}
    const hosts=['Alpha','Beta'].map(name=>({
      id:name,name,username:'demo',host:name+'.invalid',port:22,group:'演示',tags:[],
      auth:'key',keyPath:'/demo/unused',mcp:false,fingerprint:'SHA256:'+'A'.repeat(43),
    }))
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}}
    window.__TAURI_INTERNALS__={
      transformCallback(cb){return m.callbacks.push(cb)-1},
      async invoke(name,args) {
        switch (name) {
          case 'get_settings':return {fontSize:14,fontFamily:'default',theme:'dark',scrollback:5000,cursorStyle:'block',cursorBlink:true}
          case 'save_settings':
            await new Promise(ok=>m.finishSave=ok)
            return args.settings
          case 'list_servers':return hosts
          case 'forward_statuses':case 'list_snippets':return []
          case 'plugin:event|listen':m.events[args.event]=m.callbacks[args.handler];return args.handler
          case 'plugin:event|unlisten':return
          case 'connect':{
            const {sessionId,id}=args
            m.sessions.push(sessionId)
            if (id==='Beta') await new Promise(ok=>m.finishLogin=ok)
            const history='archive-'+id+'\r\n'+'line\r\n'.repeat(80)+'prompt-'+id+' '
            m.events['terminal-'+sessionId]({payload:{data:[...new TextEncoder().encode(history)]}})
            return hosts.find(h=>h.id===id)
          }
          case 'list_files':return {files:[],path:'/demo',truncated:false}
          case 'get_status':return {timestamp:Date.now(),cpu:args.sessionId===m.sessions[0]?12:34,
            memoryUsed:1,memoryTotal:4,diskUsed:2,diskTotal:10,load:[1,1,1],uptime:900,
            changes:[],high:[false,false,false],historyError:null,alertError:null}
          case 'metric_history':return {start:1,end:100,count:0,series:null}
          case 'terminal_input':m.inputs.push(args);return
          case 'terminal_resize':m.resizes.push(args);return
          case 'disconnect':m.closed.push(args.sessionId);return
          default:m.unexpected.push(name);throw Error('unexpected IPC')
        }
      },
    }
  })
  await page.reload()
  await page.waitForSelector('.server .connect')
  requests.length=0
  for (const name of ['Alpha','Beta']) {
    await connect(name)
    await waitText('dialog','连接到 '+name)
    await click('dialog .primary')
    await waitText('.tab.current',name)
    if (name==='Alpha') await waitText('.xterm-rows','prompt-Alpha')
  }
  await page.waitForFunction(()=>!!mock.finishLogin)
  await click('.tab:first-child .tabname')
  const nodes=await capture()
  await choose('Beta','连接中')
  await waitText(second+' .hint','正在建立')
  await layout('columns')
  await page.evaluate(()=>mock.finishLogin())
  await waitText(second+' .xterm-rows','prompt-Beta')
  await focused(first+' '+terminal)
  await waitText('.metric.cpu strong','12')
  const sessions=await page.evaluate(()=>mock.sessions)
  assert.equal(new Set(sessions).size,2)
  const [a,b]=sessions
  const calls=()=>page.evaluate(()=>mock.inputs)
  const sizes=()=>page.evaluate(()=>mock.resizes)
  const checkSizes=async direction=>{
    await layout(direction)
    const updates=await sizes()
    for (const [panel,id] of [[first,a],[second,b]]) {
      const size=updates.findLast(e=>e.sessionId===id)
      assert.ok(size && size.cols>0 && size.rows>0)
      assert.equal(await page.$eval(panel+' .xterm-rows',e=>e.childElementCount),size.rows)
      await click(panel+' .pane-name')
      await focused(panel+' '+terminal)
      assert.ok((await text('.bar')).includes(size.cols+' × '+size.rows))
    }
    return sessions.map(id=>updates.findLast(e=>e.sessionId===id))
  }
  const initial=await checkSizes('columns')
  assert.equal(initial[0].cols,initial[1].cols)
  const drag=async (dx,dy)=>{
    const {x,y,width,height}=await page.$eval('.pane-divider',e=>e.getBoundingClientRect().toJSON())
    const left=x+width/2,top=y+height/2
    await page.evaluate(()=>mock.resizes.length=0)
    await page.mouse.move(left,top)
    await page.mouse.down()
    await page.mouse.move(left+dx,top+dy,{steps:20})
    await page.mouse.up()
    const after=await checkSizes(dx?'columns':'stacked')
    const writes=await sizes()
    assert.ok(writes.length<=4,JSON.stringify(writes))
    console.log('20 drag steps, resize calls',writes.length,after.map(s=>[s.cols,s.rows]))
    return after
  }
  const dragged=await drag(78,0)
  assert.ok(dragged[0].cols>initial[0].cols && dragged[1].cols<initial[1].cols)
  await page.evaluate(()=>mock.resizes.length=0)
  await page.setViewport({width:940,height:860})
  const stacked=await checkSizes('stacked')
  assert.ok(stacked.every((s,i)=>s.rows<dragged[i].rows))
  const vertical=await drag(0,-72)
  assert.ok(vertical[0].rows<stacked[0].rows && vertical[1].rows>stacked[1].rows)
  await page.focus('.pane-divider')
  await page.keyboard.press('Home')
  assert.equal(await page.$eval(first,e=>e.clientHeight),124)
  await page.setViewport(wide)
  await layout('columns')
  await page.keyboard.press('End')
  assert.equal(await page.$eval(second,e=>e.clientWidth),300)
  await page.click('.pane-divider',{clickCount:2})
  await layout('columns')
  assert.equal(await page.$eval('.pane-divider',e=>e.ariaValueNow),'50')
  await preserved(nodes)
  assert.deepEqual(await calls(),[])

  await activate(first,'Alpha')
  await page.keyboard.type('a')
  await activate(second,'Beta')
  await waitText('.metric.cpu strong','34')
  await page.keyboard.type('b')
  const expected=[{sessionId:a,data:'a'},{sessionId:b,data:'b'}]
  assert.deepEqual(await calls(),expected)
  await find('archive-Beta','1/1',second)
  await activate(first,'Alpha')
  await find('archive-Beta','无匹配')
  await escape()
  await find('archive-Alpha','1/1',first)
  await escape()
  await activate(second,'Beta')
  await ctrl('k')
  await focused('.quick-connect input')
  await page.keyboard.type('test')
  await escape()
  await focused(second+' '+terminal)
  await click('.broadcast-trigger')
  await focused('#broadcast-input')
  await waitText('.broadcast-row:nth-child(2)','当前标签')
  await page.keyboard.type('preview')
  await escape()
  await focused(second+' '+terminal)
  await click('.settings-button')
  await click('[name=scrollback]')
  await ctrl('a')
  await page.keyboard.type('2000')
  await page.keyboard.press('Escape')
  await page.waitForFunction(()=>!!window.mock.finishSave)
  // The asynchronous close must restore focus when the dialog leaves the
  // DOM, even if the next animation frame runs before that React commit.
  assert.ok(await page.$('.settings-panel[open]'))
  await page.evaluate(()=>{
    const observer=new MutationObserver(()=>{
      if (document.querySelector('.settings-panel')) return
      observer.disconnect()
      window.mock.focusAtClose=document.activeElement.matches('[data-pane=second] .xterm-helper-textarea')
    })
    observer.observe(document.body,{childList:true,subtree:true})
    window.mock.finishSave()
  })
  await page.waitForSelector('dialog',{hidden:true})
  assert.equal(await page.evaluate(()=>window.mock.focusAtClose),true)
  await focused(second+' '+terminal)
  assert.deepEqual(await calls(),expected)
  await click('.top-action')
  await waitText('.snippet-target','Beta.invalid')
  await click('.snippet-examples button:first-child')
  await focused(second+' '+terminal)
  expected.push({sessionId:b,data:'df -h',snippetName:'磁盘空间'})
  assert.deepEqual(await calls(),expected)
  await click(trigger)
  await single('Beta')
  await preserved(nodes)
  await nodes.dispose()
  await page.keyboard.type('c')
  expected.push({sessionId:b,data:'c'})
  await choose('Alpha')
  await page.evaluate(()=>mock.events['terminal-'+mock.sessions[1]]({payload:{closed:true}}))
  await waitText(first+' .pane-name','已断开')
  await page.keyboard.type('x')
  assert.deepEqual(await calls(),expected)
  await click('[aria-label="关闭 Beta"]')
  await single('Alpha')
  await page.keyboard.type('d')
  expected.push({sessionId:a,data:'d'})
  assert.deepEqual(await calls(),expected)
  assert.deepEqual(await page.evaluate(()=>[mock.sessions,mock.closed,mock.unexpected]),[sessions,[],[]])
  await click('[aria-label="关闭 Alpha"]')
  await page.waitForFunction(()=>mock.closed.length===1)
  assert.deepEqual(await page.evaluate(()=>mock.closed),[a])
  assert.deepEqual(requests,[])
  console.log('mock IPC: 2 logins, 4 typed characters, 1 targeted snippet, 0 modal/offline writes, 1 explicit disconnect, 0 network after load')
})
