import test from 'node:test'
import assert from 'node:assert/strict'
import { allForwards, filterForwards, forwardJson } from '../src/forwardList.ts'
import { nextForwardSort, sortForwards } from '../src/forwardSort.ts'

const profileId = 'demo-profile'
const local = {id:'l2',profileId,name:'Zulu',type:'local',localHost:'localhost',localPort:15432,
  targetHost:'db.example.invalid',targetPort:5432}
const remote = {id:'r1',profileId,name:'Alpha',type:'remote',localHost:'::1',localPort:8080,remotePort:18080}
const proxy = {id:'d1',profileId,name:'Bravo',type:'dynamic',localHost:'127.0.0.1',localPort:1080}
const idle = {...proxy,id:'d2',name:'Echo',localPort:1081}
const stopped = {...local,id:'l1',localPort:25432}
const rules = [proxy,local,remote,idle,stopped]
const statuses = new Map([
  [local.id,{rule:local,phase:'running',listenAddr:'127.0.0.1:15432',activeConnections:0,lastError:'模拟警告'}],
  [proxy.id,{rule:proxy,phase:'starting'}],
  [stopped.id,{rule:stopped,phase:'stopped',message:'模拟停止原因'}],
  [remote.id,{rule:remote,phase:'error',message:'模拟失败'}],
])
const columns = ['name','type','phase']
const ids = rows=>rows.map(row=>row.id)

function checkOrder(rows,snapshot,column,ascending,descending) {
  assert.deepEqual(ids(sortForwards(rows,snapshot,{column,descending:false})),ascending)
  assert.deepEqual(ids(sortForwards(rows,snapshot,{column,descending:true})),descending)
}

test('default and reset keep the original filtered order including equal names',()=>{
  const filtered = filterForwards(rules,statuses,{...allForwards,query:'Zulu'})
  assert.deepEqual(ids(sortForwards(rules,statuses)),['d1','l2','r1','d2','l1'])
  assert.deepEqual(ids(sortForwards(filtered,statuses,null)),['l2','l1'])
})

test('each key starts ascending, toggles both ways and resets direction on switching keys',()=>{
  for (const column of columns) {
    const asc = nextForwardSort(null,column)
    const desc = nextForwardSort(asc,column)
    assert.deepEqual(asc,{column,descending:false})
    assert.deepEqual(desc,{column,descending:true})
    assert.deepEqual(nextForwardSort(desc,column),asc)
    for (const other of columns.filter(key=>key!==column)) {
      for (const current of [asc,desc]) assert.deepEqual(nextForwardSort(current,other),{column:other,descending:false})
    }
  }
})

test('name reverses only the primary key and always breaks ties by ascending ID',()=>{
  checkOrder(rules,statuses,'name',['r1','d1','d2','l1','l2'],['l1','l2','d2','d1','r1'])
})

test('names compare as raw strings including blanks, case, numeric suffixes and Unicode',()=>{
  const names = ['', ' ', ' A', 'A', 'A ', 'A10', 'A2', 'a', 'e\u0301', 'é', '中文', '😀'.repeat(32)]
  const rows = names.map((name,i)=>({...proxy,id:String(i),name})).reverse()
  for (const descending of [false,true]) {
    const sorted = sortForwards(rows,undefined,{column:'name',descending})
    assert.deepEqual(sorted.map(row=>row.name),descending ? [...names].reverse() : names)
  }
})

test('type uses the filter menu order and keeps names and IDs ascending within each group',()=>{
  checkOrder(rules,undefined,'type',['l1','l2','r1','d1','d2'],['d1','d2','r1','l1','l2'])
})

test('phase orders running, starting, stopped and error including warnings and missing entries',()=>{
  checkOrder(rules,statuses,'phase',['l2','d1','d2','l1','r1'],['r1','d2','l1','d1','l2'])
})

test('phase follows refreshed IDs and keeps equal-phase names and IDs ascending',()=>{
  const next = new Map(statuses)
  next.delete(local.id)
  next.set(idle.id,{rule:{...idle,name:'older name'},phase:'running',listenAddr:'127.0.0.1:1081',activeConnections:1})
  checkOrder(rules,next,'phase',['d2','d1','l1','l2','r1'],['r1','l1','l2','d1','d2'])
})

test('unknown types stay last in either direction with the same tie breakers',()=>{
  const rows = [remote,{...proxy,type:'constructor'},local,{...idle,type:'future',name:'Bravo'},
    {...stopped,type:'__proto__',name:'A'}]
  checkOrder(rows,statuses,'type',['l2','r1','l1','d1','d2'],['r1','l2','l1','d1','d2'])
})

test('unknown phases stay last in either direction while a missing entry ranks as stopped',()=>{
  const next = new Map(statuses)
  next.set(proxy.id,{rule:proxy,phase:'future'})
  next.set(remote.id,{rule:remote,phase:'constructor'})
  checkOrder(rules,next,'phase',['l2','d2','l1','r1','d1'],['d2','l1','l2','r1','d1'])
})

test('an unavailable snapshot never reuses old phases and all phase ties fall back to name and ID',()=>{
  const expected = ['r1','d1','d2','l1','l2']
  checkOrder(rules,undefined,'phase',expected,expected)
  checkOrder(rules,new Map(),'phase',expected,expected)
  assert.deepEqual(filterForwards(rules,undefined,{...allForwards,phase:'stopped'}),[])
})

test('sorting copies the list and preserves the original rules, statuses and row identities',()=>{
  const rows = Object.freeze(rules.map(rule=>Object.freeze({...rule})))
  const snapshot = structuredClone(statuses)
  for (const column of columns) for (const descending of [true,false]) {
    const sorted = sortForwards(rows,snapshot,{column,descending})
    assert.notEqual(sorted,rows)
    assert.equal(sorted.length,rows.length)
    for (const row of rows) assert.ok(sorted.includes(row))
  }
  assert.deepEqual(snapshot,statuses)
})

test('complete ties preserve input order without comparing endpoints',()=>{
  const rows = [local,{...local,localPort:1}]
  for (const column of columns) for (const descending of [true,false]) {
    assert.deepEqual(sortForwards(rows,statuses,{column,descending}),rows)
  }
})

test('empty lists, zero matches and singletons are safe for every key and direction',()=>{
  const empty = filterForwards(rules,statuses,{...allForwards,query:'no-match'})
  for (const column of columns) {
    checkOrder([],undefined,column,[],[])
    checkOrder(empty,statuses,column,[],[])
    checkOrder([idle],statuses,column,['d2'],['d2'])
  }
})

test('endpoint search, type and phase filters intersect before sorting and exporting',()=>{
  const second = {...local,id:'l3',name:'Beta',localPort:35432}
  const next = new Map(statuses)
  next.set(second.id,{...statuses.get(local.id),rule:second})
  const rows = [...rules,second]
  const filtered = filterForwards(rows,next,{query:' DB.EXAMPLE.invalid:5432 ',type:'local',phase:'running'})
  const sorted = sortForwards(filtered,next,nextForwardSort(null,'name'))
  assert.deepEqual(ids(filtered),['l2','l3'])
  assert.deepEqual(JSON.parse(forwardJson(sorted)),[second,local])
})

test('JSON follows the sorted rows across types and retains only the existing export fields',()=>{
  const rows = rules.map(rule=>({...rule,extra:'ignored',phase:'ignored'}))
  const sorted = sortForwards(rows,statuses,{column:'phase',descending:true})
  assert.deepEqual(JSON.parse(forwardJson(sorted)),[remote,idle,stopped,proxy,local])
})
