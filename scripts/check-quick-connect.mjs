import assert from 'node:assert/strict'
import {checkPreview} from './preview-browser.mjs'

await checkPreview(async (page,url)=>{
  const panel='.quick-connect', input=panel+' input', option='.quick-list [role=option]'
  const selected=option+'[aria-selected=true]'
  const terminal='.xterm-helper-textarea'
  const sidebar='[aria-label="搜索服务器"]'
  const click=async s=>{await page.waitForSelector(s,{visible:true});await page.click(s)}
  const text=s=>page.$eval(s,e=>e.innerText)
  const waitText=(s,v)=>page.waitForFunction((s,v)=>document.querySelector(s)?.innerText.includes(v),{},s,v)
  const names=(s='.connect')=>page.$$eval(s+' strong',els=>els.map(e=>e.innerText))
  const focused=s=>page.waitForFunction(s=>document.activeElement?.matches(s),{},s)
  const shortcut=async (key,modifier='Control')=>{
    await page.keyboard.down(modifier)
    await page.keyboard.press(key)
    await page.keyboard.up(modifier)
  }
  const open=async modifier=>{await shortcut('k',modifier);await focused(input)}
  const closed=()=>page.waitForSelector(panel,{hidden:true})
  const escape=async ()=>{await page.keyboard.press('Escape');await closed()}
  const query=async value=>{
    await shortcut('a')
    await page.keyboard.sendCharacter(value)
  }
  const row=name=>'.server:has([aria-label="'+name+' 选项"])'
  const star=name=>row(name)+' .favorite'
  const current=async (name,count)=>{
    await waitText('.tab.current',name)
    await page.waitForSelector('.tab.current .dot.on')
    await focused(terminal)
    assert.equal(await page.$$eval('.tab',els=>els.length),count)
  }
  const fits=async()=>{
    assert.ok(await page.$$eval('.quick-connect,.quick-list,.quick-list button,.quick-connect footer,.server-actions',els=>
      els.every(e=>e.scrollWidth<=e.clientWidth+1)))
    assert.ok(await page.$eval(panel,e=>e.getBoundingClientRect().bottom<=innerHeight && e.scrollHeight<=e.clientHeight+1))
    assert.ok(await page.$eval(selected,e=>{
      const luminance=color=>{
        const channels=color.match(/\d+/g).slice(0,3).map(v=>v/255)
          .map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
        return .2126*channels[0]+.7152*channels[1]+.0722*channels[2]
      }
      const bg=luminance(getComputedStyle(e).backgroundColor)
      return [...e.querySelectorAll('strong,small,.quick-labels,.quick-status span,.starred')].every(el=>{
        const fg=luminance(getComputedStyle(el).color)
        return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)>=4.5
      })
    }))
  }
  const requests=[]
  page.on('request',r=>requests.push(r.url()))
  const web='Web Production',db='Database 01',dev='Dev Sandbox',stage='Staging'
  await page.setViewport({width:1360,height:860})
  await page.goto(url)
  await current(web,1)
  requests.length=0
  await open()
  assert.deepEqual(await names(option),[web,db,stage,dev])
  assert.match(await text(panel),/刚刚/)
  assert.match(await text(panel),/3 小时前/)
  assert.match(await text(panel),/从未使用/)
  assert.match(await text(selected),/生产环境 · Web · 华东/)
  assert.match(await text(selected),/切换标签/)
  for (const [width,height] of [[1360,860],[940,650],[750,520]]) {
    await page.setViewport({width,height})
    await fits()
  }
  await page.keyboard.press('ArrowUp')
  assert.equal(await text(selected+' strong'),dev)
  await page.keyboard.press('ArrowDown')
  assert.equal(await text(selected+' strong'),web)
  await page.setViewport({width:1360,height:860})
  for (const [q,results] of [['DB01',[db]],['192.0.2.24',[db]],['uBuNtU',[stage]],['生产',[web,db]],
    ['华东',[web,db]],['生产 AdmiN',[db]],['未分组',[dev]],['没有这台主机',[]]]) {
    await query(q)
    assert.deepEqual(await names(option),results,q)
  }
  await waitText(panel,'没有匹配的连接')
  await page.keyboard.press('Enter')
  await focused(input)
  await escape()
  await focused(terminal)
  await shortcut('f')
  await focused('.terminal-find input')
  await page.keyboard.type('Ubuntu')
  await open('Meta')
  await shortcut('f')
  await focused(input)
  await escape()
  await focused('.terminal-find input')
  assert.equal(await page.$eval('.terminal-find input',e=>e.value),'Ubuntu')
  await page.keyboard.press('Escape')
  await focused(terminal)
  await click(sidebar)
  await open()
  await escape()
  await focused(sidebar)
  console.log('shortcuts, focus, Ctrl+F coexistence, navigation, field matching, time, Chinese empty state, 3 viewport sizes')

  await click(star(stage))
  await page.waitForSelector(star(stage)+'[aria-pressed=true]')
  assert.equal(await page.$eval(star(stage),e=>e.title),'取消收藏')
  assert.deepEqual(await names(),[stage,web,db,dev])
  await page.select('select[aria-label="筛选标签"]','Web')
  assert.deepEqual(await names(),[stage,web])
  await click('.quick-trigger')
  await focused(input)
  assert.deepEqual(await names(option),[stage,web,db,dev])
  assert.ok(await page.$(selected+' .starred'))
  await escape()
  await click(star(stage))
  assert.deepEqual(await names(),[web,stage])
  await click('.reset-filters')
  await click(star(db))
  await page.select('select[aria-label="筛选分组"]','group:生产环境')
  assert.deepEqual(await names(),[db,web])
  await click(star(db))
  await click('.reset-filters')
  await open()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await closed()
  await current(db,2)
  assert.deepEqual(await names(),[db,web,stage,dev])
  await open()
  await query('dEploy')
  await click(selected)
  await current(web,2)
  assert.deepEqual(await names(),[db,web,stage,dev])
  await open()
  await page.keyboard.press('Enter')
  await current(db,2)
  await click(star(dev))
  await click('.settings-button')
  await click('[aria-label="主题"] button:nth-child(2)')
  await page.waitForSelector('html[data-theme=light]')
  await click('.settings-panel header button')
  await page.waitForSelector('dialog',{hidden:true})
  await open()
  await fits()
  assert.equal(await text(selected+' strong'),dev)
  assert.ok(await page.$eval(selected+' .starred svg',e=>getComputedStyle(e).fill!=='none'))
  await click(selected)
  await current(dev,3)
  assert.equal((await names())[0],dev)
  console.log('favorite toggle, filtered and global ordering, Enter and click, existing tab reuse without changing time, light theme')

  await click('.open-ssh-config')
  await click('.ssh-config .primary')
  await waitText('dialog','导入完成')
  await click('dialog .primary')
  for (const [name,warning] of [['reports','缺少有效的 SHA256 指纹'],['draft','缺少用户名']]) {
    await open()
    await query(name)
    await page.keyboard.press('Enter')
    await closed()
    await waitText('.toast',warning)
    await click('.toast')
  }
  const gate='harbor-gate'
  const firstLogin=async()=>{
    await open()
    await query(gate)
    assert.match(await text(selected),/从未使用/)
    await page.keyboard.press('Enter')
    await waitText('dialog','首次连接')
    assert.ok(await page.$eval('dialog .primary',e=>e.disabled))
    await shortcut('k')
    assert.equal(await page.$(panel),null)
  }
  await firstLogin()
  await page.keyboard.press('Escape')
  await page.waitForSelector('dialog',{hidden:true})
  await firstLogin()
  await click('dialog input[type=checkbox]')
  await click('dialog .primary')
  await current(gate,4)
  await open()
  await query(gate)
  assert.match(await text(selected),/刚刚/)
  await escape()
  await click('[aria-label="关闭 Dev Sandbox"]')
  await click(row(dev)+' .more')
  await click('.menu .danger')
  await waitText('dialog','最近使用时间')
  await click('dialog .remove')
  await page.waitForSelector('dialog',{hidden:true})
  await open()
  await query(dev)
  await waitText(panel,'没有匹配的连接')
  await escape()
  assert.equal(await page.$(row(dev)),null)
  assert.deepEqual(requests,[])
  await page.reload()
  await current(web,1)
  assert.equal(await page.$('.server .starred'),null)
  assert.equal(await page.$(row(gate)),null)
  console.log('missing username and jump pin rejection, first trust, cancel and retry, no requests, reload reset')

  await page.evaluateOnNewDocument(()=>{
    window.isTauri=true
    const m=window.mock={callbacks:[],inputs:0,connects:[],stars:[],unexpected:[],failStar:true}
    const rows=['Alpha','Beta','Gamma'].map((name,i)=>({
      id:'mock'+i,name,username:'demo',host:name.toLowerCase()+'.invalid',port:22,group:'演示',tags:[],
      auth:'key',keyPath:'/demo/unused',mcp:false,fingerprint:'SHA256:'+'A'.repeat(43),
    }))
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}}
    window.__TAURI_INTERNALS__={
      transformCallback(cb){return m.callbacks.push(cb)-1},
      async invoke(name,args) {
        switch (name) {
          case 'get_settings':return {fontSize:14,fontFamily:'default',theme:'dark',scrollback:1000,cursorStyle:'block',cursorBlink:true}
          case 'list_servers':return structuredClone(rows)
          case 'forward_statuses':return []
          case 'plugin:event|listen':return args.handler
          case 'plugin:event|unlisten':case 'terminal_resize':case 'disconnect':return
          case 'terminal_input':m.inputs++;return
          case 'set_favorite':
            m.stars.push(args)
            if (m.failStar) throw '写入配置失败'
            rows.find(p=>p.id===args.id).favorite=args.favorite
            return
          case 'connect': {
            m.connects.push(args.id)
            if (args.id==='mock2') throw '模拟登录失败'
            const profile=structuredClone(rows.find(p=>p.id===args.id))
            if (args.id==='mock1') {
              await new Promise(resolve=>{m.finish=resolve})
              return {...profile,usageWarning:'已连接，最近使用时间保存失败'}
            }
            return {...profile,lastUsedAt:Date.now()}
          }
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
  await page.waitForSelector('.connect')
  await click(star('Beta'))
  await waitText('.toast','收藏状态保存失败')
  assert.deepEqual(await names(),['Alpha','Beta','Gamma'])
  await page.evaluate(()=>window.mock.failStar=false)
  const login=async name=>{
    await open()
    await query(name)
    await page.keyboard.press('Enter')
    await waitText('dialog','连接到 '+name)
    assert.ok(await page.$('dialog input[type=password]'))
    await click('dialog .primary')
  }
  await login('Alpha')
  await current('Alpha',1)
  await open()
  await page.keyboard.type('no-match')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await shortcut('f')
  await escape()
  await focused(terminal)
  await login('Beta')
  await page.waitForFunction(()=>!!window.mock.finish)
  await click(star('Beta'))
  await page.waitForSelector(star('Beta')+'[aria-pressed=true]')
  await open()
  await query('演示')
  await page.evaluate(()=>window.mock.finish())
  await waitText('.toast','最近使用时间保存失败')
  await focused(input)
  assert.equal(await text(selected+' strong'),'Beta')
  assert.ok(await page.$(selected+' .starred'))
  await shortcut('a')
  await page.keyboard.type('alpha')
  await page.keyboard.press('Enter')
  await current('Alpha',2)
  await login('Gamma')
  await waitText('.toast','模拟登录失败')
  await open()
  await query('gamma')
  assert.match(await text(selected),/从未使用/)
  await query('alpha')
  await click(selected)
  await current('Alpha',3)
  assert.deepEqual(await page.evaluate(()=>{
    const {inputs,connects,stars,unexpected}=window.mock
    return {inputs,connects,stars,unexpected}
  }),{inputs:0,connects:['mock0','mock1','mock2'],stars:Array(2).fill({id:'mock1',favorite:true}),unexpected:[]})
  await page.keyboard.type('x')
  await page.waitForFunction(()=>window.mock.inputs===1)
  console.log('mock desktop login, failed login, write failures, concurrent favorite, tab reuse and zero PTY input until focus returns')
})
