import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { sortServers } from '../src/connectionList.ts'
import { nextSort, sortQuickConnect } from '../src/quickConnectSort.ts'

// Resolve the same extensionless import as in test-quick-connect-summary.mjs.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(id==='./connectionList'?'./connectionList.ts':id,ctx) }"
))
const {quickConnectMatches,quickConnectSummary} = await import('../src/quickConnectSummary.ts')

const server = (id,name,group,extra={})=>Object.freeze({
  id,name,group,username:'demo',host:id+'.example.invalid',port:22,tags:[],...extra,
})
const ids = rows=>rows.map(p=>p.id)
const ordered = (rows,column,descending=false)=>ids(sortQuickConnect(rows,{column,descending}))
const columns = ['name','group']
const ranked = Object.freeze(sortServers([
  server('a','节点1','',{lastUsedAt:100}),
  server('b','节点2','机房2',{favorite:true,lastUsedAt:0}),
  server('z','节点10','机房10',{favorite:true,lastUsedAt:1}),
  server('c','节点02','机房10'),
]))

test('默认及恢复顺序沿用收藏、最近使用和名称排名，不重新计算排名',()=>{
  assert.deepEqual(ids(sortQuickConnect(ranked)),['z','b','a','c'])
  const reversed = [...ranked].reverse()
  assert.deepEqual(ids(sortQuickConnect(reversed,null)),['c','a','b','z'])
  for (const column of columns) {
    for (const descending of [false,true]) {
      const sorted = sortQuickConnect(ranked,{column,descending})
      assert.notEqual(sorted,ranked)
      assert.ok(sorted.every(p=>ranked.includes(p)))
      assert.deepEqual(ids(sortQuickConnect(ranked,null)),['z','b','a','c'])
    }
  }
})

test('首次和换键升序，同键反转，切回旧键从升序开始',()=>{
  for (const column of columns) {
    const asc = Object.freeze(nextSort(null,column))
    const desc = Object.freeze(nextSort(asc,column))
    assert.deepEqual(asc,{column,descending:false})
    assert.deepEqual(desc,{column,descending:true})
    assert.deepEqual(nextSort(desc,column),asc)
    const other = column==='name'?'group':'name'
    assert.deepEqual(nextSort(asc,other),{column:other,descending:false})
    assert.deepEqual(nextSort(desc,other),{column:other,descending:false})
    assert.deepEqual(nextSort(nextSort(desc,other),column),asc)
  }
})

test('名称双向按数字段排序，空分组不影响名称，同值和前导零保留原序',()=>{
  assert.deepEqual(ordered(ranked,'name'),['a','b','c','z'])
  assert.deepEqual(ordered(ranked,'name',true),['z','b','c','a'])
  const rows = [server('x','web10-db1',''),server('y','web2-db10',''),server('z','web2-db2','')]
  assert.deepEqual(ordered(rows,'name'),['z','y','x'])
  assert.deepEqual(ordered(rows,'name',true),['x','y','z'])
})

test('按分组双向自然排序，同组不按名称或 ID 重排，空组始终置尾',()=>{
  assert.deepEqual(ordered(ranked,'group'),['b','z','c','a'])
  assert.deepEqual(ordered(ranked,'group',true),['z','c','b','a'])
  const rows = [server('x','a','区10-2'),server('y','b','区2-10'),server('z','c','区2-2')]
  assert.deepEqual(ordered(rows,'group'),['z','y','x'])
  assert.deepEqual(ordered(rows,'group',true),['x','y','z'])
})

test('空串、缺失、null 和纯空白稳定置尾，名为未分组的自定义组正常参与排序',()=>{
  const rows = [
    server('empty','z',''),server('custom','y','未分组'),server('missing','x'),
    server('blank','w',' 　'),server('named','v','未分组2'),server('null','u',null),
  ]
  const tail = ['empty','missing','blank','null']
  assert.deepEqual(ordered(rows,'group'),['custom','named',...tail])
  assert.deepEqual(ordered(rows,'group',true),['named','custom',...tail])
})

test('两键自然序等价时双向保留输入顺序和重复行，不用另一键、地址或 ID 打破并列',()=>{
  const x = server('z','同名','组02')
  const y = server('a','同名','组2',{favorite:true,lastUsedAt:42})
  const z = server('b','同名','组2')
  for (const rows of [[x,y,z,x],[z,y,x,x]]) {
    for (const column of columns) {
      for (const descending of [false,true]) assert.deepEqual(ordered(rows,column,descending),ids(rows))
    }
  }
})

test('2,048 条交错记录中，换键后按原始匹配顺序处理并列，保留所有空组记录',()=>{
  const names = ['节点10','节点02','节点2','节点1']
  const groups = ['区2','','区10']
  const rows = Object.freeze(Array.from({length:2048},(_,i)=>server(String(i),names[i%4],groups[i%3])))
  const byName = [1,2,10].map(n=>rows.filter(p=>Number(p.name.slice(2))===n))
  const byGroup = ['区2','区10',''].map(g=>rows.filter(p=>p.group===g))
  for (const descending of [false,true]) {
    const [one,two,ten] = byName
    const [first,second,empty] = byGroup
    assert.deepEqual(ordered(rows,'name',descending),ids(descending?[...ten,...two,...one]:[...one,...two,...ten]))
    assert.deepEqual(ordered(rows,'group',descending),ids(descending?[...second,...first,...empty]:[...first,...second,...empty]))
  }
})

test('空库、零匹配和单行可使用全部顺序',()=>{
  for (const rows of [[],quickConnectMatches(ranked,'不存在','group:机房2'),[ranked[0]]]) {
    assert.deepEqual(sortQuickConnect(rows),rows)
    for (const column of columns) {
      for (const descending of [false,true]) assert.deepEqual(sortQuickConnect(rows,{column,descending}),rows)
    }
  }
})

test('先取精确分组与多词搜索交集，排序与恢复不改变全量汇总和分组选项顺序',()=>{
  const fields = {username:'Admin',host:'2001:db8::1',port:2222,tags:['主库']}
  const rows = Object.freeze([
    server('x','Database 10','Ops',{...fields,favorite:true}),
    server('y','Database 1','ops',fields),
    server('z','Database 2','Ops',{...fields,lastUsedAt:0}),
    server('skip','Database 3','Ops',{...fields,tags:['副本']}),
  ])
  const open = new Set(['x','skip','other'])
  const summary = quickConnectSummary(rows,open)
  const query = '  dB  主库  admin@[2001:db8::1]:2222 '
  const matches = Object.freeze(quickConnectMatches(rows,query,'group:Ops'))
  assert.deepEqual(ordered(matches,'name'),['z','x'])
  assert.deepEqual(ordered(matches,'name',true),['x','z'])
  assert.deepEqual(ordered(matches,'group',true),['x','z'])
  assert.deepEqual(ids(sortQuickConnect(matches,null)),['x','z'])
  assert.deepEqual(ordered(quickConnectMatches(rows,query,''),'name'),['y','z','x'])
  assert.deepEqual(quickConnectSummary(rows,open),summary)
  assert.deepEqual(summary,{total:4,favorites:1,opened:2,used:1,groups:[
    {value:'group:Ops',label:'Ops'},{value:'group:ops',label:'ops'},
  ]})
})

test('未分组和自定义同名组仍能分别筛选，零匹配后清除分组沿用排序',()=>{
  const rows = [server('x','Web10',''),server('y','Web1','未分组'),server('z','Web2')]
  const sort = nextSort(null,'name')
  const matches = (query,group)=>ids(sortQuickConnect(quickConnectMatches(rows,query,group),sort))
  assert.deepEqual(matches('未分组','group:'),['z','x'])
  assert.deepEqual(matches('未分组','group:未分组'),['y'])
  assert.deepEqual(matches('Web','group:已移除'),[])
  assert.deepEqual(matches('Web',''),['y','z','x'])
})
