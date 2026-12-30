import assert from 'node:assert/strict'
import {checkPreview} from './preview-browser.mjs'
import {mockSnapshot} from './mock-snapshot.mjs'

await checkPreview(async(page,url)=>{
  const open='.export-trigger', box='.terminal-export', pre=box+' pre'
  const copy=box+' footer button:first-child', save=box+' footer .primary'
  const click=async s=>{await page.waitForSelector(s,{visible:true});await page.click(s)}
  const text=s=>page.$eval(s,e=>e.textContent)
  const wait=(s,v)=>page.waitForFunction((s,v)=>document.querySelector(s)?.textContent.includes(v),{},s,v)
  const close=async()=>{await page.keyboard.press('Escape');await page.waitForSelector('dialog',{hidden:true})}
  const requests=[]
  page.on('request',req=>requests.push(req.url()))
  await page.setViewport({width:1360,height:860})
  await page.goto(url)
  await wait('.xterm-rows','deploy@')
  requests.length=0
  await page.evaluate(()=>{
    window.clipWrites=0
    Object.defineProperty(navigator,'clipboard',{value:{writeText(){window.clipWrites++}}})
  })
  for (const theme of ['dark','light']) {
    if (theme==='light') {
      await click('.settings-button')
      await click('[aria-label="主题"] button:last-child')
      await page.waitForSelector('html[data-theme=light]')
      await close()
    }
    await click(open)
    await wait(box,'敏感信息')
    assert.match(await text(pre),/^Welcome to Ubuntu[\s\S]*deploy@[^\n]+:~\$$/)
    assert.doesNotMatch(await text(pre),/[\x1b\r]/)
    assert.match(await text(box+' strong'),/^Web Production-\d{8}-\d{6}\.txt$/)
    await click(copy)
    await wait(box,'已模拟复制')
    await click(save)
    await wait(box,'已模拟保存')
    for (const [width,height] of [[390,680],[750,520],[1360,860]]) {
      await page.setViewport({width,height})
      assert.ok(await page.$eval(box,e=>e.scrollWidth<=e.clientWidth+1 && e.getBoundingClientRect().right<=innerWidth))
    }
    await close()
  }
  assert.equal(await page.evaluate(()=>window.clipWrites),0)
  await click('.server:has([aria-label="Database 01 选项"]) .connect')
  await wait('.console[data-active=true] .xterm-rows','admin@')
  await click('.split-trigger')
  await click('.split-option')
  await page.waitForSelector('[data-pane=first]')
  for (const [pane,expected,forbidden] of [['first','admin@','deploy@'],['second','deploy@','admin@']]) {
    await click('[data-pane='+pane+'] .xterm-screen')
    await click(open)
    await wait(pre,expected)
    assert.ok(!(await text(pre)).includes(forbidden))
    await close()
    assert.ok(await page.evaluate(()=>document.activeElement?.matches(".console[data-active=true] .xterm-helper-textarea")),"restore active terminal focus")
  }
  await click('.top-action.audit')
  await page.waitForSelector('.audit-list[aria-busy=false]')
  await page.select('.audit-tools select','terminal')
  const log=await text('.audit-list')
  assert.equal(log.match(/复制终端文本/g)?.length,2)
  assert.equal(log.match(/导出终端文本/g)?.length,2)
  assert.doesNotMatch(log,/deploy@|Ubuntu|\.txt/)
  assert.deepEqual(requests,[])
  console.log('preview: text, simulated copy/save, two themes and three widths, split focus, static audit, no clipboard writes or requests')

  await mockSnapshot(page,'unused')
  await page.reload()
  await page.waitForSelector('.server')
  requests.length=0
  await click(open)
  await wait('.toast','没有可导出的终端标签')
  await click('.server:has([aria-label="Alpha 选项"]) .connect')
  await click('dialog .primary')
  await page.waitForSelector('.tab.current .dot.on')
  // Login mounts the file panel and xterm fits after the resize debounce.
  // Establish the baseline only after that unrelated layout change.
  await page.waitForSelector('.files',{visible:true})
  await new Promise(resolve=>setTimeout(resolve,300))
  await click(open)
  await wait('.toast','没有可导出的文本')
  assert.equal(await page.$(box),null)
  await page.evaluate(()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke
    mock.copies=[];mock.saves=[];mock.audit=[];mock.resizes=0
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{
      if (mock.copies.push(text)===1) throw Error('mock denial')
    }}})
    window.__TAURI_INTERNALS__.invoke=async(name,args)=>{
      if (name==='terminal_resize') mock.resizes++
      if (name==='audit_terminal_copy') {mock.audit.push(args);return}
      if (name==='export_terminal_text') {
        mock.saves.push(args)
        if (mock.saves.length===2) throw Error('mock refusal')
        return mock.saves.length>2
      }
      return invoke(name,args)
    }
    mock.send=text=>mock.callbacks[0]({payload:{data:[...new TextEncoder().encode(text)]}})
    mock.send('earlier\r\n'.repeat(60)+'\x1b[31m中文\x1b[0m   \r\n$ pending')
  })
  await wait('.xterm-rows','pending')
  const dims=await text('.bar')
  await click(open)
  const snapshot='earlier\n'.repeat(60)+'中文\n$ pending'
  assert.equal(await text(pre),snapshot)
  await page.evaluate(()=>mock.send(' later'))
  await click(copy)
  await wait(box,'无法写入剪贴板')
  await click(copy)
  await wait(box,'已复制终端文本')
  for (const msg of ['已取消保存','保存失败','已保存终端文本']) {
    await click(save)
    await wait(box,msg)
  }
  await close()
  await wait('.xterm-rows','pending later')
  assert.equal(await text('.bar'),dims)
  await page.evaluate(()=>mock.callbacks[0]({payload:{closed:true}}))
  await page.waitForSelector('.console .reconnect',{visible:true})
  await click(open)
  assert.match(await text(pre),/连接已关闭/)
  assert.ok((await text(pre)).startsWith(snapshot+' later'))
  await click(copy)
  await wait(box,'已复制终端文本')
  const result=await page.evaluate(()=>({copies:mock.copies,saves:mock.saves,audit:mock.audit,
    resizes:mock.resizes,unexpected:mock.unexpected,sessions:mock.sessions.length}))
  assert.equal(result.sessions,1)
  assert.deepEqual(result.copies,[snapshot,snapshot,await text(pre)])
  assert.deepEqual(result.audit,[false,true,true].map(success=>({profileId:'Alpha',success})))
  assert.equal(result.saves.length,3)
  for (const item of result.saves) {
    assert.deepEqual(Object.keys(item).sort(),['fileName','profileId','text'])
    assert.equal(item.text,snapshot)
    assert.equal(item.profileId,'Alpha')
    assert.match(item.fileName,/^Alpha-\d{8}-\d{6}\.txt$/)
  }
  assert.deepEqual(result.unexpected,[])
  assert.equal(result.resizes,0)
  assert.deepEqual(requests,[])
  console.log('mock IPC: empty states, scrollback, frozen snapshot, copy failure/success, save cancel/failure/success, disconnected history, zero PTY writes/resizes and requests')
})
