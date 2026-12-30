import test from 'node:test'
import assert from 'node:assert/strict'
import {broadcastTargets,broadcastCounts,dispatchBroadcast,terminalClosed} from '../src/broadcast.ts'
import {broadcastError,utf8Length} from '../src/commandText.ts'

const tabs = ['live','opening','closed','live'].map((phase,i)=>({id:'session-'+i,profile:{id:String(i)},phase}))

test('only live tabs qualify, with no implicit active or newly opened target',()=>{
  const available = [tabs[0],tabs[3]]
  assert.deepEqual(broadcastTargets(tabs,new Set()),{available,selected:[]})
  const all = new Set(tabs.map(t=>t.id).reverse())
  assert.deepEqual(broadcastTargets(tabs,all),{available,selected:available})
  assert.deepEqual(broadcastTargets([],all),{available:[],selected:[]})
})

test('disconnect, removal and reconnect prune session selection even for the same profile',()=>{
  const checked = new Set([tabs[0].id,tabs[3].id])
  const replacement = {...tabs[0],id:'new-session'}
  const result = broadcastTargets([{...tabs[0],phase:'closed'},replacement],checked)
  assert.deepEqual(result,{available:[replacement],selected:[]})
})

test('blank input and line breaks, control bytes, bidi overrides and invalid Unicode are rejected',()=>{
  for (const text of ['', '   ', '\u00a0\ufeff', '　']) assert.match(broadcastError(text),/不能为空/)
  for (const char of ['\r','\n','\r\n','\u2028','\u2029','\0','\t','\x1b','\x7f','\x85','\x9f','\ud800','\u061c','\u202e','\u2069']) {
    for (const text of ['id'+char,char+'id','a'+char+'b']) assert.match(broadcastError(text),/控制字符/)
  }
})

test('4096 UTF-8 bytes is inclusive and whitespace is counted',()=>{
  const full = '测'.repeat(1364)+'🌊'
  assert.equal(utf8Length(full),4096)
  assert.equal(broadcastError(full),undefined)
  assert.equal(broadcastError('a'.repeat(4096)),undefined)
  assert.match(broadcastError(' '+full),/4096/)
  assert.match(broadcastError('a'.repeat(4097)),/4096/)
})

test('one write per target with exact spaces and at most one explicitly requested CR',async()=>{
  const {available} = broadcastTargets(tabs,new Set())
  for (const enter of [false,true]) {
    const calls = []
    const rows = await dispatchBroadcast(available,'  你好  ',enter,async (...args)=>{calls.push(args)},()=>{})
    assert.deepEqual(calls,available.map(t=>[t.id,enter?'  你好  \r':'  你好  ',enter]))
    assert.deepEqual(broadcastCounts(rows),{succeeded:2,failed:0})
  }
})

test('a closed target and a rejected IPC do not skip later tabs or leak a payload into results',async()=>{
  const targets = tabs.map(t=>({...t,phase:'live'}))
  const calls = [], snapshots = []
  const rows = await dispatchBroadcast(targets,'fixture-only',false,async id=>{
    calls.push(id)
    if (id===targets[0].id) throw Error(terminalClosed)
    if (id===targets[1].id) throw Error('raw IPC fixture-only')
    if (id===targets[2].id) throw '输入队列已满或连接已断开'
  },rows=>snapshots.push(rows))
  assert.deepEqual(calls,targets.map(t=>t.id))
  assert.deepEqual(snapshots.map(r=>r.length),[1,2,3,4])
  assert.deepEqual(rows.map(r=>r.error),[terminalClosed,'终端输入失败，请检查连接状态','输入队列已满或连接已断开',undefined])
  assert.ok(!JSON.stringify(rows).includes('fixture-only'))
  assert.deepEqual(broadcastCounts(rows),{succeeded:1,failed:3})
  assert.deepEqual(broadcastCounts([]),{succeeded:0,failed:0})
})
