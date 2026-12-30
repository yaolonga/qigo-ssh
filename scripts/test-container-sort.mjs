import assert from 'node:assert/strict'
import test from 'node:test'
import {containerCsv,containerSummary} from '../src/containerExport.ts'
import {containerList} from '../src/containerList.ts'
import {nextSort,sortContainers} from '../src/containerSort.ts'

function row(id,name,{state='running',image='demo.invalid/app:1',status=state}={}) {
  const group = state==='running' ? 'running' : state==='exited' ? 'stopped' : 'other'
  return Object.freeze({
    id:id.toString(16).padStart(12,'0'),name,image,state,group,status,
    createdAt:'2026-12-28 10:00:00 +0000 UTC',ports:'',
  })
}

// A refresh may send the same snapshot in a different order.
function checkOrder(rows,column,ascending,descending) {
  for (const input of [Object.freeze(rows),Object.freeze(rows.toReversed())]) {
    assert.deepEqual(sortContainers(input,{column,descending:false}),ascending)
    assert.deepEqual(sortContainers(input,{column,descending:true}),descending)
  }
}

test('首次选择和切换字段均升序，再点当前字段反转方向',()=>{
  for (const column of ['name','image','state']) {
    const asc = nextSort(null,column)
    assert.deepEqual(asc,{column,descending:false})
    const desc = nextSort(asc,column)
    assert.deepEqual(desc,{column,descending:true})
    assert.deepEqual(nextSort(desc,column),asc)
    const other = column==='name' ? 'image' : 'name'
    assert.deepEqual(nextSort(asc,other),{column:other,descending:false})
    assert.deepEqual(nextSort(desc,other),{column:other,descending:false})
  }
})

test('默认和恢复默认沿用运行优先与原有字典序，显式按名称排序不修改原列表',()=>{
  const a = row(1,'alpha',{state:'exited'})
  const b = row(2,'worker-2')
  const c = row(3,'Worker-10')
  const d = row(4,'beta',{state:'paused'})
  const {matches} = containerList(Object.freeze([d,b,a,c]),'','all')
  assert.deepEqual(sortContainers(matches,null),[c,b,a,d])
  assert.deepEqual(sortContainers(matches,nextSort(null,'name')),[a,d,b,c])
  assert.deepEqual(sortContainers(matches,null),[c,b,a,d])
})

test('名称忽略大小写，多个数字段逐段自然排序，降序反转主键',()=>{
  const a = row(1,'alpha')
  const b = row(2,'Beta')
  const c = row(3,'node-2-2')
  const d = row(4,'NODE-2-10')
  const e = row(5,'Node-10-1')
  checkOrder([e,b,d,a,c],'name',[a,b,c,d,e],[e,d,c,b,a])
})

test('名称大小写、数字前导零等价时，两个方向都按短 ID 文本升序',()=>{
  const a = row(0x10,'Worker-2',{state:'paused'})
  const b = row(0x1a,'worker-02')
  const c = row(0xff,'WORKER-2')
  checkOrder([b,c,a],'name',[a,b,c],[a,b,c])
})

test('镜像按完整名称和数字标签自然排序，忽略大小写',()=>{
  const a = row(1,'z',{image:'demo.invalid/api:1.9'})
  const b = row(2,'y',{image:'demo.invalid/api:1.10'})
  const c = row(3,'x',{image:'demo.invalid/api:2'})
  const d = row(4,'w',{image:'demo.invalid/api:10'})
  const e = row(5,'a',{image:'demo.invalid/Cache:1'})
  checkOrder([d,e,b,a,c],'image',[a,b,c,d,e],[e,d,c,b,a])
})

test('镜像或状态相同，升降序均回退到名称自然升序、短 ID 升序',()=>{
  const a = row(1,'unit-2',{image:'demo.invalid/app:V2'})
  const b = row(2,'UNIT-2',{image:'demo.invalid/app:v2'})
  const c = row(3,'unit-10',{image:'demo.invalid/app:v2'})
  for (const column of ['image','state']) {
    checkOrder([b,c,a],column,[a,b,c],[a,b,c])
  }
})

test('按 Docker 原始状态区分七种优先级，健康说明不参与排序',()=>{
  const states = ['running','restarting','paused','created','exited','removing','dead']
  const rows = states.map((state,i)=>row(i,'app-'+(7-i),{
    state,status:state==='running' ? 'Up 1 hour (unhealthy)' : state,
  }))
  checkOrder([rows[4],rows[1],rows[3],rows[6],rows[0],rows[5],rows[2]],'state',rows,rows.toReversed())
})

test('未知和空状态在两个方向都排在已知状态之后，仍按名称与 ID 打破平局',()=>{
  const a = row(1,'web')
  const b = row(2,'db',{state:'dead'})
  const c = row(3,'app-2',{state:'future'})
  const d = row(4,'APP-2',{state:'constructor'})
  const e = row(5,'app-10',{state:''})
  checkOrder([e,d,b,c,a],'state',[a,b,c,d,e],[b,a,c,d,e])
})

test('空数组和单行在所有键及方向下均可用',()=>{
  const one = row(1,'solo')
  assert.deepEqual(sortContainers([],null),[])
  for (const column of ['name','image','state']) {
    checkOrder([],column,[],[])
    checkOrder([one],column,[one],[one])
  }
})

test('组合筛选后只重排匹配行，汇总保留完整快照，七列 CSV 跟随列表',()=>{
  const a = row(1,'a',{state:'paused',image:'demo.invalid/tide:10'})
  const b = row(2,'b',{state:'created',image:'demo.invalid/tide:2'})
  const snapshot = [a,b,row(3,'c',{image:a.image}),row(4,'d',{state:'dead'}),row(5,'e',{state:'exited'})]
  const {counts,matches} = containerList(snapshot,'  TiDe: ','other')
  assert.deepEqual(matches,[a,b])
  const visible = sortContainers(matches,nextSort(null,'image'))
  assert.deepEqual(visible,[b,a])
  assert.deepEqual(containerSummary(counts),{
    all:{count:5,percent:100},running:{count:1,percent:20},
    stopped:{count:1,percent:20},other:{count:3,percent:60},
  })
  assert.equal(containerCsv(visible),'短 ID,名称,镜像,状态,状态说明,创建时间,端口摘要\r\n'+
    '000000000002,b,demo.invalid/tide:2,created,created,2026-12-28 10:00:00 +0000 UTC,\r\n'+
    '000000000001,a,demo.invalid/tide:10,paused,paused,2026-12-28 10:00:00 +0000 UTC,\r\n')
  const none = containerList(snapshot,'tide:','stopped')
  assert.deepEqual(none.counts,counts)
  assert.deepEqual(sortContainers(none.matches,{column:'state',descending:true}),[])
})

test('2,048 个容器名称的数字部分完整排序，无遗漏或重复',()=>{
  const rows = Array.from({length:2048},(_,i)=>row(i,'job-'+(i+1)))
  const {matches} = containerList(rows,'','all')
  checkOrder(matches,'name',rows,rows.toReversed())
})
