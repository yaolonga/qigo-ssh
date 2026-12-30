import test from 'node:test'
import assert from 'node:assert/strict'
import {journalError,journalLines,serviceList,serviceState,supportsJournal} from '../src/serviceList.ts'
import {journalLimits} from '../src/api.ts'

const units = [
  ['Stream@blue','active','running','同步 Gateway'],
  ['beacon','failed','failed','同步作业'],
  ['shuttle','inactive','dead','队列'],
  ['init','active','exited','一次性'],
  ['ferry','activating','auto-restart',''],
  ['port','deactivating','stop',''],
].map(([name,active,sub,description])=>({name:name+'.service',active,sub,description,load:'loaded'}))

test('only active/running is running, exited and transitional states stay separate',()=>{
  assert.deepEqual(units.map(serviceState),['running','failed','stopped','other','other','other'])
  assert.equal(serviceState({...units[0],active:'reloading'}),'other')
  assert.equal(serviceState({...units[1],sub:'dead'}),'failed')
  assert.equal(serviceState({...units[2],load:'masked'}),'stopped')
})

test('search is a trimmed literal substring of name or description only',()=>{
  for (const [q,expected] of [['  stREAM@b ',[0]],['gateWAY',[0]],['同步',[0,1]],['  ',[0,1,2,3,4,5]],
    ['.service$' ,[]],['loaded',[]],['failed',[]],['dead',[]]]) {
    assert.deepEqual(serviceList(units,q,'all').matches,expected.map(i=>units[i]),q)
  }
})

test('status and search intersect while all counts reflect the complete snapshot',()=>{
  const totals = {all:6,running:1,failed:1,stopped:1,other:3}
  for (const [filter,n] of Object.entries(totals)) {
    const {matches,counts} = serviceList(units,'',filter)
    assert.equal(matches.length,n)
    assert.deepEqual(counts,totals)
  }
  assert.deepEqual(serviceList(units,'同步','failed'),{counts:totals,matches:[units[1]]})
  assert.deepEqual(serviceList(units,'同步','stopped'),{counts:totals,matches:[]})
})

test('empty service snapshots yield zero counts and no rows',()=>{
  assert.deepEqual(serviceList([],'test','running'),{
    counts:{all:0,running:0,failed:0,stopped:0,other:0},matches:[],
  })
})

test('journal controls offer only supported unit spellings and four sizes',()=>{
  assert.deepEqual(journalLimits,[50,100,200,500])
  for (const name of ['app.service','Net-1.2@slot:3_test.service','a'.repeat(247)+'.service'])
    assert.ok(supportsJournal(name),name)
  for (const name of ['', '.service','-n.service','a.socket','a.service\n','a b.service',"a'.service",
    'a".service','a;id.service','a$HOME.service','../a.service','a..b.service','x\\x2d.service','a*.service',
    'a\t.service','a\u202e.service','测试.service','a'.repeat(248)+'.service'])
    assert.equal(supportsJournal(name),false,name)
})

test('journal text preserves order, whitespace, duplicates and UTC millisecond times',()=>{
  const row = Object.freeze({timestamp:123,message:'  <b>同步</b>  '})
  const entries = Object.freeze([row,row,{timestamp:1001,message:''}])
  const line = '1970-01-01T00:00:00.123Z   <b>同步</b>  '
  assert.deepEqual(journalLines(entries,'  '),[line,line,'1970-01-01T00:00:01.001Z '])
  assert.equal(journalLines(entries,'同步').join('\n'),line+'\n'+line)
  assert.deepEqual(journalLines([],''),[])
})

test('journal filtering is local, case insensitive and literal within one displayed line',()=>{
  const entries = [{timestamp:0,message:'WARN [a.b] 中文'}, {timestamp:1234,message:'gateway'}]
  const lines = journalLines(entries,'')
  for (const q of ['  warn ','[a.b]','中文','00.000z'])
    assert.deepEqual(journalLines(entries,q),[lines[0]])
  assert.deepEqual(journalLines(entries,'gAteWay'),[lines[1]])
  for (const q of ['.*','a.b$','中文gateway','中文\n1970','nonexistent'])
    assert.deepEqual(journalLines(entries,q),[])
})

test('filtering a full journal preserves the source rows and the last long Unicode message',()=>{
  const entries = Array.from({length:500},(_,i)=>({timestamp:i,message:i===499?'文'.repeat(5000)+'🌊':'abc'}))
  assert.equal(journalLines(entries,'abc').length,499)
  assert.deepEqual(journalLines(entries,'🌊'),['1970-01-01T00:00:00.499Z '+entries.at(-1).message])
  assert.equal(journalLines(entries,'').length,500)
})

test('journal alerts only use local descriptions, including when IPC rejects with arbitrary details',()=>{
  for (const [detail,message] of [
    ['读取超时','读取超时'],['连接已断开','连接已断开'],['远端找不到 journalctl 命令','缺少 journalctl'],
    ['服务名不受支持','请刷新服务列表'],['请检查权限','请检查权限或版本'],['超过 16 KiB','日志超限'],
    ['日志格式异常','日志格式异常'],['unknown','读取失败'],
  ]) assert.equal(journalError(detail+' private fixture detail'),message)
  assert.equal(journalError(new Error('private fixture detail')),'读取失败')
})
