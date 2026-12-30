import assert from 'node:assert/strict'
import {checkPreview} from './preview-browser.mjs'

const defaults={fontSize:14,fontFamily:'default',theme:'dark',scrollback:5000,cursorStyle:'block',cursorBlink:true}

await checkPreview(async (page,url)=>{
  const click=async selector=>{
    await page.waitForSelector(selector,{visible:true})
    await page.click(selector)
  }
  const waitText=(selector,s)=>page.waitForFunction((selector,s)=>document.querySelector(selector)?.innerText.includes(s),{},selector,s)
  const edit=async (name,value)=>{
    await click('dialog [name="'+name+'"]')
    await page.keyboard.down('Control')
    await page.keyboard.press('a')
    await page.keyboard.up('Control')
    await page.keyboard.press('Backspace')
    if(value!=='')await page.keyboard.sendCharacter(String(value))
  }
  const open=async()=>{
    await click('.settings-button:enabled')
    await page.waitForSelector('.settings-panel[open]')
  }
  const close=async()=>{
    await click('.settings-panel .primary')
    await page.waitForSelector('dialog',{hidden:true})
  }
  const theme=id=>click('[aria-label="主题"] button[data-theme="'+id+'"]')
  const cursor=n=>click('[aria-label="光标样式"] button:nth-child('+n+')')
  const blink=()=>click('[name="cursorBlink"]')
  const saved=()=>page.waitForSelector('.reset-settings:enabled')
  const reset=()=>click('.reset-settings:enabled')
  const confirm=()=>click('.settings-panel .remove')
  const read=()=>page.evaluate(()=>{
    const panel=document.querySelector('.settings-panel')
    const get=name=>panel.querySelector('[name="'+name+'"]')
    return {
      fontSize:+get('fontSize').value, fontFamily:get('fontFamily').value,
      theme:panel.querySelector('[aria-label="主题"] .selected').dataset.theme,
      scrollback:+get('scrollback').value, cursorBlink:get('cursorBlink').checked,
      cursorStyle:({块:'block',下划线:'underline',竖线:'bar'})[panel.querySelector('[aria-label="光标样式"] .selected').innerText],
    }
  })
  const panes=(count,size,light,family)=>page.waitForFunction((count,size,light,family)=>{
    const rows=document.querySelectorAll('.xterm-rows')
    return document.documentElement.dataset.theme===(light?'light':'dark') && rows.length===count &&
      [...rows].every(row=>{
        const style=getComputedStyle(row)
        const view=getComputedStyle(row.closest('.xterm').querySelector('.xterm-viewport'))
        return style.fontSize===size+'px' && style.fontFamily.includes(family) &&
          view.backgroundColor===(light?'rgb(248, 250, 252)':'rgb(11, 20, 35)') &&
          style.color===(light?'rgb(38, 54, 74)':'rgb(214, 226, 241)')
      })
  },{},count,size,light,family)
  const fits=async()=>{
    const issues=await page.$$eval('.top,.top button,dialog,.settings-fields,.settings-fields label,dialog button,dialog footer',nodes=>nodes.filter(e=>{
      const b=e.getBoundingClientRect()
      return b.x<0||b.y<0||b.right>innerWidth+1||b.bottom>innerHeight+1||e.scrollWidth>e.clientWidth+1
    }).map(e=>[e.className,e.clientWidth,e.scrollWidth,e.getBoundingClientRect().bottom]))
    assert.deepEqual(issues,[])
  }
  const activeCursor=async (style,blink)=>{
    await page.waitForFunction((style,blink)=>{
      const el=document.querySelector('.xterm-rows.xterm-focus .xterm-cursor')
      return el?.classList.contains('xterm-cursor-'+style) && el.classList.contains('xterm-cursor-blink')===blink
    },{},style,blink)
  }
  const colors=()=>page.evaluate(()=>['.top','.sidebar','.tab.current','.toolbar','.terminal','.files','.metrics','footer.bar','dialog','dialog input'].map(
    sel=>getComputedStyle(document.querySelector(sel)).backgroundColor))
  const requests=[]
  page.on('request',r=>requests.push(r.url()))
  await page.setViewport({width:1360,height:860})
  await page.goto(url)
  await waitText('.xterm-rows','deploy@')
  await panes(1,14,false,'Cascadia Mono')
  requests.length=0
  await open()
  assert.deepEqual(await read(),defaults)
  for (const [width,height] of [[1360,860],[940,650],[750,520]]){
    await page.setViewport({width,height})
    await fits()
  }
  await edit('fontSize',9)
  await waitText('dialog [role=alert]','10 到 24')
  await fits()
  await edit('fontSize','14.5')
  await waitText('dialog [role=alert]','整数')
  await panes(1,14,false,'Cascadia Mono')
  await close()
  await page.setViewport({width:1360,height:860})
  console.log('defaults, Chinese validation, 1360×860 / 940×650 / 750×520 layout')
  await click('.server:nth-child(2) .connect')
  await waitText('.console:nth-child(2) .xterm-rows','admin@')
  await page.keyboard.type('pwd')
  await waitText('.console:nth-child(2) .xterm-rows','pwd')
  const original=await page.evaluateHandle(()=>[...document.querySelectorAll('.xterm')])
  // Both the viewport change and the file panel mounting schedule a fit.
  // Sample only once both screens fill their actual height to within one row.
  const rowCounts=async()=>{
    const fitted=await page.waitForFunction(()=>{
      const panes=[...document.querySelectorAll('.terminal-body')]
      if (panes.length!==2 || !document.querySelector('.files')) return false
      const counts=[]
      for (const pane of panes) {
        const rows=pane.querySelector('.xterm-rows').childElementCount
        const height=pane.querySelector('.xterm-screen').getBoundingClientRect().height
        const gap=pane.getBoundingClientRect().height-height
        if (!rows || height<=0 || gap < -1 || gap>=height/rows+1) return false
        counts.push(rows)
      }
      return counts
    })
    const counts=await fitted.jsonValue()
    await fitted.dispose()
    assert.equal(counts[0],counts[1])
    return counts
  }
  const before=await rowCounts()
  await open()
  const dark=await colors()
  for (const [id,background,foreground] of [
    ['ink','rgb(12, 12, 14)','rgb(230, 227, 225)'],
    ['jade','rgb(240, 246, 237)','rgb(33, 63, 52)'],
  ]) {
    await theme(id)
    await saved()
    await page.waitForFunction((id,bg,fg)=>{
      const terms=document.querySelectorAll('.xterm')
      return document.documentElement.dataset.theme===id && terms.length===2 &&
        [...terms].every(term=>getComputedStyle(term.querySelector('.xterm-viewport')).backgroundColor===bg &&
          getComputedStyle(term.querySelector('.xterm-rows')).color===fg)
    },{},id,background,foreground)
    assert.equal((await read()).theme,id)
    assert.equal((await colors())[4],background)
  }
  await theme('light')
  await panes(2,14,true,'Cascadia Mono')
  const light=await colors()
  light.forEach((color,i)=>assert.notEqual(color,dark[i]))
  await edit('fontSize',20)
  await panes(2,20,true,'Cascadia Mono')
  const after=await rowCounts()
  assert.ok(after.every((n,i)=>n<before[i]))
  await page.select('[name=fontFamily]','dejaVu')
  await panes(2,20,true,'DejaVu Sans Mono')
  await edit('scrollback',50001)
  await waitText('dialog [role=alert]','1000 到 50000')
  await edit('scrollback',50000)
  await saved()
  await cursor(3)
  await blink()
  await close()
  assert.ok(await page.evaluate(nodes=>nodes.every((n,i)=>n===document.querySelectorAll('.xterm')[i]),original))
  await original.dispose()
  await activeCursor('bar',false)
  await page.keyboard.press('Enter')
  await waitText('.console:nth-child(2) .xterm-rows','/home/admin')
  await click('.tab:first-child .tabname')
  await activeCursor('bar',false)
  await open()
  assert.deepEqual(await read(),{fontSize:20,fontFamily:'dejaVu',theme:'light',scrollback:50000,cursorStyle:'bar',cursorBlink:false})
  await cursor(2)
  await blink()
  await close()
  await activeCursor('underline',true)
  await click('.serverlist section:nth-child(2) .connect')
  await panes(3,20,true,'DejaVu Sans Mono')
  await activeCursor('underline',true)
  console.log('live theme and font on both panes, refit, preserved pending input, cursor styles, blink, new tab')
  await open()
  await reset()
  await click('dialog footer button:first-child')
  assert.equal((await read()).fontSize,20)
  await reset()
  await confirm()
  await panes(3,14,false,'Cascadia Mono')
  assert.deepEqual(await read(),defaults)
  assert.deepEqual(await colors(),dark)
  assert.equal(await page.evaluate(()=>localStorage.getItem('harbor-ssh.demo.palette')),'dark')
  await theme('light')
  await saved()
  assert.deepEqual(requests,[])
  await page.reload()
  await panes(1,14,true,'Cascadia Mono')
  assert.deepEqual(await page.evaluate(()=>[Object.entries(localStorage),sessionStorage.length]),[[['harbor-ssh.demo.palette','light']],0])
  console.log('reset cancel + confirm, only palette persists across demo reload')

  // Keep the mock desktop's file in the test process across page reloads.
  let stored={...defaults,fontSize:16,fontFamily:'menlo',theme:'light',scrollback:2000}
  let corrupt=false
  const saves=[]
  let resets=0
  await page.exposeFunction('settingsIPC',(name,args)=>{
    if (name==='reset_settings') { resets++; corrupt=false; stored={...defaults} }
    if (corrupt) throw Error('应用设置文件 settings.json 损坏，已保留原文件。')
    if (name==='save_settings') {
      assert.deepEqual(Object.keys(args),['settings'])
      assert.deepEqual(Object.keys(args.settings).sort(),Object.keys(defaults).sort())
      stored=args.settings
      saves.push(stored)
      return
    }
    return stored
  })
  await page.evaluateOnNewDocument(()=>{
    window.isTauri=true
    const p={id:'one',name:'模拟终端',host:'test.invalid',port:22,username:'demo',auth:'key',group:'',tags:[],
      keyPath:'/demo/unused',mcp:false,fingerprint:'SHA256:'+'A'.repeat(43)}
    const m=window.mock={callbacks:[],connects:0,resizes:[],unexpected:[],active:0,max:0}
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}}
    window.__TAURI_INTERNALS__={
      transformCallback(cb){return m.callbacks.push(cb)-1},
      async invoke(name,args) {
        switch (name) {
          case 'get_settings':return window.settingsIPC(name,args)
          case 'reset_settings':
            if (m.fail) throw '无法写入设置文件。'
            return window.settingsIPC(name,args)
          case 'save_settings':
            m.max=Math.max(m.max,++m.active)
            try {
              if (m.hold) await new Promise(resolve=>m.release=resolve)
              if (m.fail) throw '保存应用设置失败，请检查写入权限。'
              return await window.settingsIPC(name,args)
            } finally { m.active-- }
          case 'list_servers':return [p]
          case 'forward_statuses':return []
          case 'plugin:event|listen':m.write=m.callbacks[args.handler];return args.handler
          case 'plugin:event|unlisten':
          case 'disconnect':return
          case 'connect':
            m.connects++
            m.initial=args.rows
            m.write({payload:{data:[...new TextEncoder().encode('line\r\n'.repeat(1500)+'last line')]}})
            return p
          case 'terminal_resize':m.resizes.push(args.rows);return
          case 'list_files':return {files:[],path:'/demo',truncated:false}
          case 'get_status':return {timestamp:Date.now(),cpu:10,memoryUsed:1,memoryTotal:4,diskUsed:2,diskTotal:10,load:[1,1,1],uptime:900,
            changes:[],high:[false,false,false],historyError:null,alertError:null}
          case 'metric_history':return {start:1,end:100,count:0,series:null}
          default:m.unexpected.push(name);throw Error('unexpected IPC')
        }
      },
    }
  })
  await page.reload()
  await open()
  assert.deepEqual(await read(),stored)
  await page.evaluate(()=>window.mock.fail=true)
  await reset()
  await confirm()
  await waitText('dialog [role=alert]','恢复默认设置失败')
  assert.ok(!(await page.$eval('dialog footer',el=>el.innerText)).includes('重试'))
  assert.deepEqual(await read(),stored)
  assert.equal(resets,0)
  await page.evaluate(()=>window.mock.fail=false)
  await close()
  await click('.connect')
  await click('dialog .primary')
  await panes(1,16,true,'Menlo')
  await waitText('.xterm-rows','last line')
  const historyLength=()=>page.evaluate(()=>{
    const view=document.querySelector('.xterm-viewport')
    return Math.round((view.scrollHeight-view.clientHeight)/document.querySelector('.xterm-rows>div').getBoundingClientRect().height)
  })
  assert.ok(await historyLength()>1400)
  await open()
  await edit('fontSize',25)
  await waitText('dialog [role=alert]','字号')
  await close()
  await open()
  await edit('scrollback',999)
  await waitText('dialog [role=alert]','回溯')
  await close()
  assert.equal(saves.length,0)
  await open()
  await edit('scrollback',1000)
  await saved()
  await page.waitForFunction(()=>{
    const view=document.querySelector('.xterm-viewport')
    return Math.round((view.scrollHeight-view.clientHeight)/document.querySelector('.xterm-rows>div').getBoundingClientRect().height)===1000
  })
  await edit('fontSize',24)
  await close()
  await panes(1,24,true,'Menlo')
  assert.equal(stored.scrollback,1000)
  assert.equal(stored.fontSize,24)
  assert.ok(await page.evaluate(()=>window.mock.resizes.at(-1)<window.mock.initial&&window.mock.connects===1))
  await open()
  await page.evaluate(()=>window.mock.fail=true)
  await theme('dark')
  await waitText('dialog [role=alert]','写入权限')
  assert.equal(stored.theme,'light')
  await panes(1,24,true,'Menlo')
  await page.evaluate(()=>window.mock.fail=false)
  await click('.settings-panel footer button:nth-last-child(2)')
  await panes(1,24,false,'Menlo')
  await page.evaluate(()=>window.mock.hold=true)
  await theme('light')
  await page.waitForFunction(()=>!!window.mock.release)
  await cursor(2)
  await blink()
  await click('dialog .primary')
  await page.evaluate(()=>{window.mock.hold=false;window.mock.release()})
  await page.waitForSelector('dialog',{hidden:true})
  assert.deepEqual(await page.evaluate(()=>[window.mock.max,window.mock.unexpected]),[1,[]])
  assert.deepEqual(stored,{fontSize:24,fontFamily:'menlo',theme:'light',scrollback:1000,cursorStyle:'underline',cursorBlink:false})
  await page.reload()
  await open()
  assert.deepEqual(await read(),stored)
  await close()
  console.log('mock desktop load, 1500 lines trimmed to 1000, resize, no invalid saves, write failure and retry, serialized saves and reload')

  // Variants survive a restart, but the desktop still receives the six v1 fields.
  for (const [id,base] of [['ink','dark'],['jade','light']]) {
    await open()
    await theme(id)
    await saved()
    await close()
    assert.equal(stored.theme,base)
    await page.reload()
    await open()
    assert.deepEqual(await read(),{...stored,theme:id})
    await close()
  }
  await open()
  await theme('light')
  await saved()
  await close()
  console.log('ink and jade persist across mock desktop reloads with compatible IPC values')

  corrupt=true
  const count=saves.length
  await page.reload()
  await waitText('.toast','应用设置读取失败')
  await page.waitForSelector('.settings-button.unreadable')
  await open()
  await waitText('dialog [role=alert]','已保留原文件')
  assert.equal(await page.$('.settings-fields'),null)
  await reset()
  await page.keyboard.press('Escape')
  await waitText('dialog [role=alert]','已保留原文件')
  assert.equal(resets,0)
  assert.equal(saves.length,count)
  corrupt=false
  await click('.settings-panel footer button:nth-last-child(2)')
  await page.waitForSelector('.settings-fields')
  assert.deepEqual(await read(),stored)
  await close()
  corrupt=true
  await page.reload()
  await open()
  await reset()
  await confirm()
  await page.waitForSelector('.settings-fields')
  assert.deepEqual(await read(),defaults)
  assert.deepEqual(stored,defaults)
  assert.equal(resets,1)
  assert.equal(saves.length,count)
  assert.equal(await page.$('.settings-button.unreadable'),null)
  assert.deepEqual(await page.evaluate(()=>window.mock.unexpected),[])
  console.log('mock damaged file, no silent overwrite, cancel, manual repair and reload, explicit reset only')
})
