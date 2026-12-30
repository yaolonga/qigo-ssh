import assert from 'node:assert/strict'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {Children,createElement,isValidElement,useState} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {runnerImport} from 'vite'
import {blank} from '../src/api.ts'
import {broadcastCounts,dispatchBroadcast} from '../src/broadcast.ts'
import {broadcastError,utf8Length} from '../src/commandText.ts'
import {clearBroadcastHistory,exceedsHistoryLimit,historyPreview,recordBroadcast} from '../src/broadcastHistory.ts'

const save = (history,command)=>recordBroadcast(history,command,1)

test('空命令和全空白不记录，原历史保持不变',()=>{
  const before = Object.freeze(['demo'])
  for (const command of ['','  ','\u00a0\ufeff','　','\t\r\n']) {
    assert.equal(save(before,command),before)
  }
})

test('没有成功入队就不新增也不置顶',()=>{
  const before = Object.freeze(['recent','older'])
  for (const command of ['new','older']) assert.equal(recordBroadcast(before,command,0),before)
})

test('部分或全部成功均只存一条原文，不带目标、结果和附加回车',async ()=>{
  const targets = ['one','two','three'].map(id=>({id,profile:{id:'profile-'+id}}))
  const command = '  示例命令  '
  for (const enter of [false,true]) {
    for (const count of [0,1,2,3]) {
      const writes = []
      const rows = await dispatchBroadcast(targets,command,enter,async (id,data)=>{
        writes.push(data)
        if (writes.length>count) throw Error('模拟失败')
      },()=>{})
      assert.deepEqual(writes,Array(3).fill(enter ? command+'\r' : command))
      const {succeeded} = broadcastCounts(rows)
      assert.deepEqual(recordBroadcast([],command,succeeded),count ? [command] : [])
    }
  }
})

test('保留首尾和内部空格，区分大小写及不同 Unicode 序列',()=>{
  const commands = ['a b','a B',' a b','a b ','a  b','é','e\u0301']
  assert.deepEqual(commands.reduce(save,[]),commands.toReversed())
})

test('重复命令移动到最新，首项重复不改变顺序，输入数组不变',()=>{
  const before = Object.freeze(['third','second','first'])
  const after = save(before,'second')
  assert.deepEqual(after,['second','third','first'])
  assert.deepEqual(save(after,'second'),after)
  assert.deepEqual(before,['third','second','first'])
})

test('满 20 条时先去重，新增第 21 条才淘汰最旧项',()=>{
  const commands = Array.from({length:20},(_,i)=>'item-'+i)
  const full = Object.freeze(commands.reduce(save,[]))
  assert.deepEqual(full,commands.toReversed())
  const moved = save(full,commands[0])
  assert.deepEqual(moved,[commands[0],...full.slice(0,19)])
  assert.deepEqual(save(moved,'new'),['new',...moved.slice(0,19)])
})

test('恰好 1024 码点可完整记录，包括占满 4096 字节的代理对',()=>{
  for (const command of ['a'.repeat(1024),'测'.repeat(1023)+'🚢','🚢'.repeat(1024),'e\u0301'.repeat(512)]) {
    assert.equal(broadcastError(command),undefined)
    assert.equal(exceedsHistoryLimit(command),false)
    assert.deepEqual(save([],command),[command])
  }
  assert.equal(utf8Length('🚢'.repeat(1024)),4096)
})

test('超限仍允许合法广播，整条跳过，不移动同前缀记录也不挤掉旧项',()=>{
  const prefix = '测'.repeat(1024)
  const before = Object.freeze(['latest',prefix])
  for (const command of [prefix+' ', '🚢'.repeat(1023)+'ab','e\u0301'.repeat(512)+'x','a'.repeat(4096)]) {
    assert.equal(broadcastError(command),undefined)
    assert.equal(exceedsHistoryLimit(command),true)
    assert.equal(save(before,command),before)
  }
  assert.match(broadcastError('a'.repeat(4097)),/4096/)
})

test('清空可重复，重新入队独立于旧历史和其他实例',()=>{
  const before = save(clearBroadcastHistory(),'old')
  const cleared = clearBroadcastHistory()
  assert.deepEqual(cleared,[])
  assert.deepEqual(save(cleared,'new'),['new'])
  assert.deepEqual(before,['old'])
  assert.deepEqual(clearBroadcastHistory(),[])
})

test('下拉预览限制长度并保留首尾码点，同预览的长命令仍各自完整保存',()=>{
  const left = '🚢'.repeat(23), right = '测'.repeat(8)
  const first = left+'ab'+right, second = left+'cd'+right
  assert.equal(historyPreview(left+'x'+right),left+'x'+right)
  assert.equal(historyPreview(first),left+'…'+right)
  assert.equal(historyPreview(second),historyPreview(first))
  assert.deepEqual([first,second].reduce(save,[]),[second,first])
})

// Use React's server renderer to exercise the actual JSX handlers. Render-phase
// updates give us the next draft without mounting a browser or a terminal.
function elements(node) {
  return [node,...Children.toArray(node.props.children).filter(isValidElement).flatMap(elements)]
}

test('历史回填完整原文、清空与取消均不发送，核对编辑后的草稿才可确认',async ()=>{
  const path = fileURLToPath(new URL('../src/BroadcastPanel.tsx',import.meta.url))
  const {module:{BroadcastPanel}} = await runnerImport(path)
  const text = '  '+'🚢'.repeat(1020)+'  '
  const edited = 'x'.repeat(1025)
  const sent = []
  const original = Object.freeze(['first',text])
  const tabs = [{id:'demo',phase:'live',profile:blank}]
  let step = 0
  function Scenario() {
    const [history,setHistory] = useState(original)
    const broadcast = {history,start:(...args)=>sent.push(args),clearHistory:()=>setHistory(clearBroadcastHistory())}
    const panel = BroadcastPanel({api:{},tabs,current:'demo',broadcast})
    const nodes = elements(panel)
    const button = label=>nodes.find(n=>n.type==='button' && n.props.children===label).props
    const picker = nodes.find(n=>n.props['aria-label']==='从历史填入')?.props
    const input = nodes.find(n=>n.props.id==='broadcast-input')?.props
    const boxes = nodes.filter(n=>n.props.type==='checkbox')
    if (step<7) assert.equal(sent.length,0)
    switch (step++) {
      case 0:
        assert.equal(input.value,'')
        assert.equal(picker.value,'')
        assert.equal(button('核对并发送').disabled,true)
        boxes[0].props.onChange()
        boxes[1].props.onChange({target:{checked:true}})
        picker.onChange({currentTarget:{selectedIndex:2}})
        break
      case 1:
        assert.equal(input.value,text)
        assert.ok(boxes.every(n=>n.props.checked))
        assert.equal(history,original)
        assert.equal(button('核对并发送').disabled,false)
        button('核对并发送').onClick()
        break
      case 2:
        assert.equal(nodes.find(n=>n.type==='code').props.children,text)
        assert.equal(picker,undefined)
        button('取消').onClick()
        break
      case 3:
        assert.equal(input.value,text)
        button('清空历史').onClick()
        break
      case 4:
        assert.ok(picker.disabled && button('清空历史').disabled)
        assert.equal(input.value,text)
        input.onChange({target:{value:edited}})
        break
      case 5:
        assert.equal(input.value,edited)
        assert.ok(nodes.some(n=>n.props.role==='status' && String(n.props.children).includes('本次不记入历史')))
        assert.equal(button('核对并发送').disabled,false)
        button('核对并发送').onClick()
        break
      case 6:
        assert.equal(nodes.find(n=>n.type==='code').props.children,edited)
        button('确认发送').onClick({detail:1})
        break
    }
    return null
  }
  renderToStaticMarkup(createElement(Scenario))
  assert.deepEqual(sent,[[tabs,edited,true]])
})
