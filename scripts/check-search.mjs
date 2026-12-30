import assert from 'node:assert/strict'
import {checkPreview} from './preview-browser.mjs'

await checkPreview(async (page,url)=>{
  const input='.terminal-find input'
  const current='.find-highlights i.current'
  const button=label=>'[aria-label="'+label+'"]'
  const click=async s=>{await page.waitForSelector(s,{visible:true});await page.click(s)}
  const shortcut=async (modifier,key)=>{
    await page.keyboard.down(modifier)
    await page.keyboard.press(key)
    await page.keyboard.up(modifier)
  }
  const open=async (key='Control')=>{
    await shortcut(key,'f')
    await page.waitForFunction(s=>document.activeElement===document.querySelector(s),{},input)
  }
  const count=value=>page.waitForFunction(v=>document.querySelector('.terminal-find output')?.textContent===v,{},value)
  const search=async value=>{
    await shortcut('Control','a')
    await page.keyboard.sendCharacter(value)
  }
  const escape=async()=>{
    await page.keyboard.press('Escape')
    await page.waitForFunction(()=>!document.querySelector('.terminal-find,.find-highlights') &&
      document.activeElement.classList.contains('xterm-helper-textarea'))
  }
  const position=()=>page.$eval(current,e=>[e.offsetLeft,e.offsetTop])
  const requests=[]
  page.on('request',r=>requests.push(r.url()))
  await page.setViewport({width:1360,height:860})
  await page.goto(url)
  await page.waitForFunction(()=>document.querySelector('.xterm-rows')?.textContent.includes('Ubuntu'))
  requests.length=0
  const content=()=>page.$eval('.xterm-rows',e=>e.textContent)
  const original=await content()
  await open()
  await search('deploy@')
  await count('1/3')
  assert.equal(await page.$$eval('.find-highlights i',nodes=>nodes.length),3)
  const first=await position()
  await page.keyboard.press('Enter')
  await count('2/3')
  assert.notDeepEqual(await position(),first)
  await shortcut('Shift','Enter')
  await count('1/3')
  await shortcut('Shift','Enter')
  await count('3/3')
  await click(button('下一个匹配'))
  await count('1/3')
  await search('ubuntu')
  await count('1/2')
  await click(button('区分大小写'))
  await count('1/1')
  await search('Ubuntu')
  await count('1/1')
  await search('没有这一行')
  await count('无匹配')
  assert.equal(await page.$(current),null)
  await escape()
  assert.equal(await content(),original)
  await open('Meta')
  await search('Ubuntu')
  await count('1/2')
  await click('.server:nth-child(2) .connect')
  await page.waitForFunction(()=>document.querySelectorAll('.tab').length===2 && document.querySelector('.tab.current .dot.on'))
  assert.equal(await page.$('.terminal-find,.find-highlights'),null)
  await click(button('搜索终端'))
  assert.equal(await page.$eval(input,e=>e.value),'')
  await search('admin@')
  await page.waitForSelector(current)
  await click('.tab:first-child .tabname')
  assert.equal(await page.$('.terminal-find,.find-highlights'),null)
  await open()
  assert.equal(await page.$eval(input,e=>e.value),'')
  await search('admin@')
  await count('无匹配')
  for (const [width,height] of [[940,650],[750,520]]) {
    await page.setViewport({width,height})
    assert.ok(await page.$eval('.terminal-find',e=>e.scrollWidth<=e.clientWidth+1 && e.querySelector('input').clientWidth>50))
  }
  await escape()
  assert.deepEqual(requests,[])
  console.log('demo shortcuts, live count and highlight, navigation and wrap, case, no results, focus, tab isolation, layout, no requests')

  await page.evaluateOnNewDocument(()=>{
    window.isTauri=true
    const m=window.mock={callbacks:[],inputs:0,unexpected:[]}
    const p={id:'one',name:'模拟终端',host:'test.invalid',port:22,username:'demo',auth:'key',group:'',tags:[],
      keyPath:'/demo/unused',mcp:false,fingerprint:'SHA256:'+'A'.repeat(43)}
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}}
    window.__TAURI_INTERNALS__={
      transformCallback(cb){return m.callbacks.push(cb)-1},
      async invoke(name,args) {
        switch(name){
          case 'get_settings':return {fontSize:14,fontFamily:'default',theme:'light',scrollback:1000,cursorStyle:'block',cursorBlink:true}
          case 'list_servers':return [p]
          case 'forward_statuses':return []
          case 'plugin:event|listen':
            m.write=text=>m.callbacks[args.handler]({payload:{data:[...new TextEncoder().encode(text)]}})
            return args.handler
          case 'plugin:event|unlisten':case 'disconnect':case 'terminal_resize':return
          case 'terminal_input':m.inputs++;return
          case 'connect':
            m.write('expired\r\n'+'older\r\n'.repeat(60)+'中文abc查找\r\n'+'filler\r\n'.repeat(980)+'末行查找')
            return p
          case 'list_files':return {files:[],path:'/demo',truncated:false}
          case 'get_status':return {timestamp:Date.now(),cpu:10,memoryUsed:1,memoryTotal:4,diskUsed:2,diskTotal:10,load:[1,1,1],uptime:900,
            changes:[],high:[false,false,false],historyError:null,alertError:null}
          case 'metric_history':return {start:1,end:100,count:0,series:null}
          default:m.unexpected.push(name);throw Error('unexpected IPC')
        }
      },
    }
  })
  await page.setViewport({width:1360,height:860})
  await page.reload()
  await click('.connect')
  await click('dialog .primary')
  const rowContains=s=>page.waitForFunction(s=>document.querySelector('.xterm-rows')?.textContent.includes(s),{},s)
  await rowContains('末行查找')
  assert.ok(!(await content()).includes('中文abc'))
  await open()
  await search('expired')
  await count('无匹配')
  await search('查找')
  await count('1/2')
  await rowContains('中文abc')
  await page.waitForSelector(current)
  const coords=await page.$eval(current,e=>{
    const rows=document.querySelector('.xterm-rows')
    const row=[...rows.children].findIndex(r=>r.textContent.includes('中文abc'))
    return [row,Math.round(e.offsetTop/rows.children[row].getBoundingClientRect().height),e.style.left,e.style.width]
  })
  assert.equal(coords[0],coords[1])
  assert.ok(Math.abs(parseFloat(coords[2])/parseFloat(coords[3])-7/4)<0.01)
  await page.keyboard.press('Enter')
  await count('2/2')
  await rowContains('末行查找')
  await page.evaluate(()=>window.mock.write('\r\n追加查找'))
  await count('2/3')
  await click(button('上一个匹配'))
  await count('1/3')
  await rowContains('中文abc')
  await escape()
  assert.deepEqual(await page.evaluate(()=>[window.mock.inputs,window.mock.unexpected]),[0,[]])
  console.log('mock desktop 1000-line limit, offscreen and newly appended hits, Chinese cell placement, no PTY input')
})
