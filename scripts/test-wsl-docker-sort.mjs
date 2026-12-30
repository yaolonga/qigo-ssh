import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { nextWslContainerSort, sortWslContainers } from '../src/wslDockerSort.ts'

// Resolve the existing extensionless import in wslDockerFilter.ts under Node 22.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(id==='./wslDocker'?'./wslDocker.ts':id,ctx) }"
))
const {filterWslContainers} = await import('../src/wslDockerFilter.ts')

const columns = ['name','image','state']
const row = (id,fields={})=>Object.freeze({
  id:id.toString(16).padStart(64,'0'),name:'worker-'+id,image:'demo.invalid/api:1',
  state:'running',status:'Up 2 minutes',ports:'',...fields,
})

function checkOrder(rows,column,ascending,descending) {
  Object.freeze(rows)
  for (const [reverse,expected] of [[false,ascending],[true,descending]]) {
    const actual = sortWslContainers(rows,{column,descending:reverse})
    assert.deepEqual(actual,expected)
    actual.forEach((item,i)=>assert.equal(item,expected[i]))
  }
}

test('首次选键和换键从升序开始，重复点击只反转当前键',()=>{
  for (const column of columns) {
    const asc = nextWslContainerSort(null,column)
    assert.deepEqual(asc,{column,descending:false})
    const desc = nextWslContainerSort(asc,column)
    assert.deepEqual(desc,{column,descending:true})
    assert.deepEqual(nextWslContainerSort(desc,column),asc)
    for (const other of columns.filter(key=>key!==column)) {
      assert.deepEqual(nextWslContainerSort(asc,other),{column:other,descending:false})
      assert.deepEqual(nextWslContainerSort(desc,other),{column:other,descending:false})
    }
  }
})

test('默认保留传入顺序，恢复默认仍按运行中优先、名称自然序和完整 ID 排列',()=>{
  const a = row(9,{name:'alpha',state:'exited'})
  const b = row(2)
  const c = row(3,{name:'WORKER-02'})
  const d = row(10)
  const snapshot = Object.freeze([a,d,c,b])
  assert.deepEqual(sortWslContainers(snapshot),snapshot)
  const {matches} = filterWslContainers(snapshot,'','all')
  assert.deepEqual(matches,[b,c,d,a])
  checkOrder(matches,'name',[a,b,c,d],[d,b,c,a])
  assert.deepEqual(sortWslContainers(matches,null),[b,c,d,a])
})

test('名称跨状态比较，忽略大小写，多个数字段逐段按数值排列',()=>{
  const a = row(1,{name:'node-2-9',state:'paused'})
  const b = row(2,{name:'NODE-2-10'})
  const c = row(3,{name:'Node-10-1',state:'exited'})
  checkOrder([b,c,a],'name',[a,b,c],[c,b,a])
})

test('完整镜像按仓库、路径与标签中的数字自然排列',()=>{
  const a = row(4,{image:'demo2.invalid/app2:v1.9'})
  const b = row(3,{image:'demo2.invalid/app2:V1.10'})
  const c = row(2,{image:'demo2.invalid/app10:v1.1'})
  const d = row(1,{image:'demo10.invalid/app1:v1.1'})
  checkOrder([c,a,d,b],'image',[a,b,c,d],[d,c,b,a])
})

test('七种 Docker 状态按机器状态排列，健康和状态说明不参与',()=>{
  const states = ['running','restarting','paused','created','exited','removing','dead']
  const rows = states.map((state,i)=>row(7-i,{state,status:i===0?'Up (unhealthy)':'Up (healthy)'}))
  checkOrder([rows[3],rows[5],rows[0],rows[2],rows[6],rows[4],rows[1]],'state',rows,rows.toReversed())
})

test('未知状态在已知状态之后自然排列，空状态始终在最后',()=>{
  const a = row(1)
  const b = row(2,{state:'dead'})
  const c = row(3,{state:'future-2'})
  const d = row(4,{state:'future-10'})
  const e = row(5,{state:' '})
  checkOrder([e,d,b,c,a],'state',[a,b,c,d,e],[b,a,d,c,e])
})

for (const column of columns) {
  test(column+' 等值行在两个方向都保留输入顺序，名称和 ID 不打破并列',()=>{
    const a = row(9,{name:column==='name'?'worker-2':'beta',image:'demo.invalid/api:1',status:'Up 8 hours'})
    const b = row(2,{name:'WORKER-02',image:'demo.invalid/api:01'})
    const c = row(6,{name:column==='name'?'worker-2':'alpha',image:'demo.invalid/API:1'})
    const d = row(3,{name:'worker-10',image:'demo.invalid/api:2',state:'exited'})
    checkOrder([a,d,b,c],column,[a,b,c,d],[d,a,b,c])
  })

  test(column+' 的空串、缺失、纯空白和 null 双向稳定置尾',()=>{
    const blanks = ['',undefined,' \t ',null].map((value,i)=>row(i+1,{[column]:value}))
    const a = row(5)
    const b = row(10,{state:'paused',image:'demo.invalid/api:10'})
    checkOrder([blanks[0],b,blanks[1],blanks[2],a,blanks[3]],column,[a,b,...blanks],[b,a,...blanks])
  })
}

test('同一镜像跨状态并列时保留筛选结果的运行中优先和完整 ID 顺序',()=>{
  const a = row(9,{name:'zulu'})
  const b = row(3,{name:'alpha',state:'paused'})
  const c = row(7,{name:'alpha',state:'exited'})
  const d = row(2,{image:'demo.invalid/api:2'})
  const {matches} = filterWslContainers(Object.freeze([c,b,d,a]),'api:','all')
  assert.deepEqual(matches,[d,a,b,c])
  checkOrder(matches,'image',[a,b,c,d],[d,a,b,c])
})

test('只重排状态与关键词交集，保留全量计数、原对象和日志所需的完整 ID',()=>{
  const a = row(1,{state:'paused',image:'demo.invalid/build:10'})
  const b = row(2,{state:'created',image:'demo.invalid/build:2'})
  const snapshot = Object.freeze([b,row(3,{image:a.image}),row(4,{state:'exited'}),row(5,{state:'dead'}),a])
  const {counts,matches} = filterWslContainers(snapshot,'  BUILD: ','other')
  checkOrder(matches,'image',[b,a],[a,b])
  assert.deepEqual(matches,[a,b])
  assert.deepEqual(counts,{all:5,running:1,stopped:1,other:3})
  const first = sortWslContainers(matches,nextWslContainerSort(null,'image'))[0]
  assert.equal(first.id,'0'.repeat(63)+'2')
  const none = filterWslContainers(snapshot,'build:','stopped')
  assert.deepEqual(none.counts,counts)
  assert.deepEqual(sortWslContainers(none.matches,nextWslContainerSort(null,'image')),[])
})

test('空数组和单行兼容默认、三键升降序',()=>{
  for (const rows of [[],[row(1)]]) {
    assert.deepEqual(sortWslContainers(rows),rows)
    for (const column of columns) checkOrder(rows,column,rows,rows)
  }
})

test('2,048 个容器交错输入后按名称完整重排，无遗漏或重复',()=>{
  const rows = Array.from({length:2048},(_,i)=>row(i+1))
  const mixed = rows.map((_,i)=>rows[i*17%rows.length])
  checkOrder(mixed,'name',rows,rows.toReversed())
})
