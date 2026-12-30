import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {
  filterShortcuts, formatShortcut, groupShortcuts, isHelpShortcut, shortcuts,
} from '../src/shortcuts.ts'
import {stepMatch} from '../src/findMatches.ts'
import {splitGeometry} from '../src/terminalLayout.ts'

const rows = title => shortcuts.filter(item=>item.group===title)
const keys = items => items.map(item=>item.keys)
const actions = query => filterShortcuts(query).map(item=>item.action)

// These handlers live in separate components. Flag changes to the bindings
// for review without mounting terminals or invoking any desktop commands.
function checkSource(component,...fragments) {
  const compact = text=>text.replace(/\s+/g,'')
  const source = compact(readFileSync(new URL('../src/'+component+'.tsx',import.meta.url),'utf8'))
  for (const fragment of fragments) {
    const present = fragment instanceof RegExp ? fragment.test(source) : source.includes(compact(fragment))
    assert.ok(present,component+' — recheck '+fragment)
  }
}

test('all actions have a scope and belong to a known group in display order',()=>{
  const groups = groupShortcuts(shortcuts)
  assert.deepEqual(groups.map(g=>g.title),['工作区','快速连接','终端与搜索','分屏分隔条','对话框'])
  assert.deepEqual(groups.flatMap(g=>g.items),shortcuts)
  for (const {items} of groups) {
    assert.equal(new Set(items.map(item=>item.action)).size,items.length)
    for (const item of items) {
      assert.ok(item.action.trim() && item.scope.trim() && item.keys.length)
      assert.equal(new Set(item.keys).size,item.keys.length)
    }
  }
})

test('workspace bindings cover help, quick connect and Escape without a dialog',()=>{
  const workspace = rows('工作区')
  assert.deepEqual(keys(workspace),[['Mod+/'],['Mod+K'],['Escape']])
  assert.match(workspace[0].scope,/终端输入区.*输入框.*下拉框/)
  for (const item of workspace.slice(0,2)) assert.match(item.scope,/对话框.*核对指纹.*导入导出/)
  assert.match(workspace[2].action,/专注终端.*菜单/)
  checkSource('App',"window.addEventListener('keydown',keys,true)",'e.ctrlKey || e.metaKey',
    "key!=='k' && key!=='f'",'!dialog && !checking && !backupBusy) quickConnect()',
    "if (!dialog && e.key==='Escape') { expand(false); setMenu('') }")
})

test('quick connect cycles in the query field and only accepts a non-repeated Enter on a result',()=>{
  const quick = rows('快速连接')
  assert.deepEqual(keys(quick),[['ArrowUp','ArrowDown'],['Enter'],['Escape']])
  assert.match(quick[0].action,/循环/)
  assert.match(quick[1].action,/连接.*切换/)
  assert.match(quick[1].scope,/组字.*长按/)
  assert.match(quick[2].scope,/焦点/)
  checkSource('QuickConnect','e.nativeEvent.isComposing || e.nativeEvent.keyCode===229',
    "e.key==='Enter'",'if (active && !e.repeat) choose(active)',
    "e.key==='ArrowUp' || e.key==='ArrowDown'",'%rows.length','onCancel=', 'return ()=>panel.close()')
})

test('terminal copy requires the physical C key, Ctrl, Shift and a selection even on macOS',()=>{
  const [copy] = rows('终端与搜索')
  assert.deepEqual(copy.keys,['Ctrl+Shift+C'])
  assert.match(copy.action,/复制.*选中/)
  assert.match(copy.scope,/macOS.*Ctrl/)
  checkSource('Terminal',"event.type === 'keydown' && event.ctrlKey && event.shiftKey && event.code === 'KeyC' && term.hasSelection()",
    'navigator.clipboard.writeText(term.getSelection())')
})

test('terminal find and Escape allow the history menu but exclude unrelated fields, Enter steps wrap',()=>{
  const [,find,next,previous,exit] = rows('终端与搜索')
  assert.deepEqual(keys(rows('终端与搜索').slice(1)),[['Mod+F'],['Enter'],['Shift+Enter'],['Escape']])
  assert.match(find.scope,/当前窗格.*其他输入框/)
  assert.match(next.action,/下一个/)
  assert.match(previous.action,/上一个/)
  assert.match(exit.action,/关闭.*聚焦终端/)
  checkSource('TerminalSearch','blocked || e.isComposing || e.defaultPrevented',
    `if (target instanceof HTMLElement && target.closest('input,textarea,select,[contenteditable]') &&
        !target.closest('.terminal-find') && target!==getTerminal()?.textarea) return`,
    "(e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase()==='f'",
    "term && e.key==='Escape'",
    'if (e.defaultPrevented || e.nativeEvent.isComposing || e.nativeEvent.keyCode===229 || draft!==undefined) return',
    `else if (e.key==='Enter') {
       e.preventDefault()
       move(e.shiftKey?-1:1)
     }`)
  assert.equal(stepMatch(2,1,3),0)
  assert.equal(stepMatch(0,-1,3),2)
})

test('focused split divider uses the matching axis and clamps Home and End to the pane limits',()=>{
  const divider = rows('分屏分隔条')
  assert.deepEqual(keys(divider),[['ArrowLeft','ArrowRight'],['ArrowUp','ArrowDown'],['Home','End']])
  assert.match(divider[0].scope,/左右并排.*聚焦.*5 个百分点/)
  assert.match(divider[1].scope,/上下排列.*聚焦.*5 个百分点/)
  assert.match(divider[2].scope,/最小或最大/)
  checkSource('TerminalArea','role="separator" tabIndex={0}',
    "(stacked?'ArrowUp':'ArrowLeft')) clamp(ratio-.05)","(stacked?'ArrowDown':'ArrowRight')) clamp(ratio+.05)",
    "e.key==='Home') clamp(0)","e.key==='End') clamp(1)")
  assert.deepEqual([0,1].map(n=>splitGeometry(1010,400,n).ratio),[.3,.7])
  assert.deepEqual([0,1].map(n=>splitGeometry(320,410,n).ratio),[.31,.69])
})

test('dialog cancellation distinguishes busy states, ongoing broadcasts and snippet import',()=>{
  const dialogs = rows('对话框')
  assert.deepEqual(keys(dialogs),[['Escape'],['Escape'],['Escape'],['Escape']])
  assert.match(dialogs[0].scope,/忙碌/)
  assert.match(dialogs[1].scope,/收起.*继续.*清空/)
  assert.match(dialogs[2].scope,/返回列表/)
  assert.match(dialogs[3].scope,/等待当前.*保留/)
  checkSource('Dialogs','ref.current?.showModal()','onCancel={e=>{e.preventDefault();close()}}')
  checkSource('TerminalExport','if (!busy) close()')
  checkSource('BroadcastPanel','onCancel={e=>{e.preventDefault();close()}}','if (batch?.done) setBatch(undefined)')
  checkSource('SnippetLibrary','const back = () => change()','close={back}','close={stop}','batch?.abort()')
})

test('help uses the existing modal, protects both event target and focus, and leaves terminal input blocked while open',()=>{
  checkSource('App','<Modal title={helpTitle}',"input.current?.closest('dialog')",'return ()=>panel?.close()',
    'input.current?.focus()','isHelpShortcut(e)','isInputTarget(e.target) || isInputTarget(document.activeElement)',
    'input,textarea,select,[contenteditable]','.terminal-body,.xterm',"document.querySelector('dialog[open]')",
    'aria-keyshortcuts="Control+/ Meta+/"', /\[[^\]]*'shortcuts'[^\]]*\]\.includes\(dialog\.kind\)/,
    'blocked={!!dialog}','blockInput={!!dialog}')
  checkSource('Reachability','createPortal(<SummaryDialog','panel.showModal()')
  checkSource('Terminal','live && !blocked.current')
})

test('only a single Ctrl or Cmd with slash activates help',()=>{
  for (const ctrlKey of [false,true]) for (const metaKey of [false,true]) {
    for (const altKey of [false,true]) for (const shiftKey of [false,true]) {
      const event = {key:'/',ctrlKey,metaKey,altKey,shiftKey}
      assert.equal(isHelpShortcut(event),Number(ctrlKey)+Number(metaKey)===1 && !altKey && !shiftKey)
    }
  }
})

test('help ignores composition including legacy IME events, repeats, consumed events and other keys',()=>{
  for (const ctrlKey of [true,false]) {
    const event = {key:'/',ctrlKey,metaKey:!ctrlKey}
    for (const override of [{isComposing:true},{keyCode:229},{repeat:true},{defaultPrevented:true},
      {key:'?'},{key:'Process',code:'Slash'},{key:'k'},{key:'F'},{key:'Escape'}]) {
      assert.equal(isHelpShortcut({...event,...override}),false)
    }
  }
})

test('macOS shows Cmd for platform shortcuts, other and unknown platforms show Ctrl',()=>{
  for (const [platform,mod] of [['MacIntel','Cmd'],['macOS','Cmd'],['Win32','Ctrl'],['Linux x86_64','Ctrl'],['','Ctrl']]) {
    assert.deepEqual(['Mod+/','Mod+K','Mod+F','Ctrl+Shift+C','Shift+Enter'].map(key=>formatShortcut(key,platform)),
      [mod+'+/',mod+'+K',mod+'+F','Ctrl+Shift+C','Shift+Enter'])
  }
})

test('single keys and direction alternatives are distinct from simultaneous modifiers',()=>{
  const inputs = ['Escape','ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','Enter']
  assert.deepEqual(inputs.map(key=>formatShortcut(key)),['Esc','←','→','↑','↓','Home','End','Enter'])
})

test('every displayed key and action can find its own entry on both platforms',()=>{
  for (const item of shortcuts) {
    assert.ok(filterShortcuts(item.action).includes(item))
    for (const platform of ['MacIntel','Linux']) for (const key of item.keys) {
      const label = formatShortcut(key,platform)
      assert.ok(!label.includes('Mod'))
      assert.ok(filterShortcuts(label).includes(item),item.action+' '+label)
    }
  }
})

test('grouping handles interleaved results without reordering or mutating its input',()=>{
  const [first,second] = rows('工作区')
  const [other] = rows('对话框')
  const list = Object.freeze([first,other,second])
  assert.deepEqual(groupShortcuts(list),[
    {title:'工作区',items:[first,second]},{title:'对话框',items:[other]},
  ])
})

test('blank queries keep the full catalogue and clearing a query resets the results',()=>{
  const original = structuredClone(shortcuts)
  assert.deepEqual(filterShortcuts('  \t\n　'),original)
  assert.equal(filterShortcuts('广播').length,1)
  assert.deepEqual(filterShortcuts(''),original)
  assert.deepEqual(shortcuts,original)
})

test('keywords intersect across group, action and scope with stable order and no empty sections',()=>{
  assert.deepEqual(actions('  分屏\t方向键  '),['缩小或放大左侧窗格','缩小或放大上方窗格'])
  assert.deepEqual(actions('片段 等待 导入后续'),['停止导入后续片段'])
  assert.deepEqual(groupShortcuts(filterShortcuts('方向键')).map(g=>g.title),['快速连接','分屏分隔条'])
})

test('key names, glyphs and both supported primary modifiers match regardless of case or spaces',()=>{
  for (const query of ['cTrL+k',' Cmd + K ','⌘K','⌘ K']) assert.deepEqual(actions(query),['打开快速连接'])
  assert.deepEqual(actions('cmd + /'),['打开快捷键帮助'])
  assert.deepEqual(actions('Ctrl + Shift + c'),['复制选中的终端文本'])
  assert.deepEqual(actions('shift+enter'),['上一个匹配'])
  assert.deepEqual(actions('ArrowDown'),actions('↓'))
  assert.deepEqual(actions('ESC'),actions('Escape'))
  assert.deepEqual(actions('广播 esc'),['关闭命令广播'])
})

test('unmatched text and nonexistent combinations produce no entries or groups',()=>{
  for (const query of ['没有这个功能','Mod+K','Cmd+Shift+C','Ctrl+C','Ctrl+Shift+F','分屏 Enter','.*','[']) {
    const result = filterShortcuts(query)
    assert.deepEqual(result,[],query)
    assert.deepEqual(groupShortcuts(result),[])
  }
})
