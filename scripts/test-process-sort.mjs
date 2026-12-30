import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { defaultSort, nextSort as previousNextSort, processList } from '../src/processList.ts'
import { nextSort, sortProcesses } from '../src/processSort.ts'

// Resolve processExport's extensionless import as in test-process-export.mjs.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(id==='./processList'?'./processList.ts':id,ctx) }"
))
const {processCsv,processSummary} = await import('../src/processExport.ts')

function row(pid,fields={}) {
  return Object.freeze({
    pid,ppid:1,user:'sample',cpu:1.5,memory:8,rssKib:4096,stat:'S',elapsed:'01:20',name:'worker',...fields,
  })
}

const columns = ['cpu','memory','pid','name']
const ids = rows=>rows.map(r=>r.pid)

// Equal values must keep the same PID order after a refresh with a different input order.
function checkOrder(rows,column,ascending,descending) {
  for (const input of [Object.freeze(rows),Object.freeze(rows.toReversed())]) {
    assert.deepEqual(ids(sortProcesses(input,{column,descending:false})),ascending)
    assert.deepEqual(ids(sortProcesses(input,{column,descending:true})),descending)
  }
}

test('默认 CPU 降序，换列时 CPU 和内存降序、PID 和进程名升序，同列反转',()=>{
  assert.deepEqual(defaultSort,{column:'cpu',descending:true})
  for (const column of columns) {
    for (const from of columns) {
      for (const descending of [false,true]) {
        const current = Object.freeze({column:from,descending})
        const next = nextSort(current,column)
        assert.deepEqual(next,{column,descending:column===from ? !descending : ['cpu','memory'].includes(column)})
        if (from!=='name' && column!=='name') assert.deepEqual(next,previousNextSort(current,column))
      }
    }
  }
})

test('CPU 支持零、多核和百分比上限，并列时始终按 PID 数值升序',()=>{
  checkOrder([row(10),row(1,{cpu:0}),row(2),row(3,{cpu:125.4}),row(4,{cpu:99_999_999.9})],
    'cpu',[1,2,10,3,4],[4,3,2,10,1])
})

test('内存先比百分比，同值按精确 RSS 同向排列，仍同值按 PID 升序',()=>{
  checkOrder([row(10),row(2),row(8,{rssKib:4097}),row(3,{memory:100,rssKib:0}),row(1,{memory:0})],
    'memory',[1,2,10,8,3],[3,8,2,10,1])
})

test('PID 按数字排序，支持最小和最大合法值',()=>{
  checkOrder([row(10),row(2),row(1),row(2_147_483_647)],'pid',[1,2,10,2_147_483_647],[2_147_483_647,10,2,1])
})

test('进程名按完整 comm 自然排序，忽略大小写，数字和前导零等价时按 PID 升序',()=>{
  checkOrder([row(10,{name:'Node 2-2'}),row(2,{name:'node 02-2'}),row(7,{name:'NODE 2-10'}),
    row(5,{name:'node 10-1'}),row(1,{name:'alpha'})],
    'name',[1,2,10,7,5],[5,7,2,10,1])
})

test('进程名区分重音，中文名中的数字也按数值比较',()=>{
  checkOrder([row(1,{name:'résumé'}),row(2,{name:'resume'})],'name',[2,1],[1,2])
  checkOrder([row(3,{name:'任务10'}),row(7,{name:'任务2'})],'name',[7,3],[3,7])
})

const invalid = [undefined,null,NaN,Infinity,-Infinity,-1,'7']
for (const [column,extra] of [['cpu',[100_000_000]],['memory',[100.1]],['rssKib',[0.5,2**53]]]) {
  test(column+' 缺失、非数值、非有限及越界时始终沉底，无效项按 PID 升序',()=>{
    const bad = [...invalid,...extra].map((value,i)=>row(i+1,{rssKib:i,[column]:value}))
    const low = row(80,{[column]:0})
    const high = row(90,{[column]:column==='rssKib' ? Number.MAX_SAFE_INTEGER : 99})
    checkOrder([high,...bad,low],column==='rssKib' ? 'memory' : column,
      [80,90,...ids(bad)],[90,80,...ids(bad)])
  })
}

test('缺失、零、小数和越界 PID 在主排序和并列回退时都置后，完全相同的键保留输入顺序',()=>{
  const bad = [...invalid,0,1.5,2_147_483_648].map((pid,i)=>row(pid,{user:'user-'+i}))
  const first = row(2,{user:'first'}), second = row(2,{user:'second'}), last = row(10)
  const rows = Object.freeze([bad[0],last,first,...bad.slice(1),second])
  for (const column of columns) {
    for (const descending of [false,true]) {
      const valid = column==='pid' && descending ? [last,first,second] : [first,second,last]
      assert.deepEqual(sortProcesses(rows,{column,descending}),[...valid,...bad])
    }
  }
})

test('四键双向处理空数组和单行，返回副本且不改写原行',()=>{
  const one = row(1)
  for (const column of columns) {
    checkOrder([],column,[],[])
    checkOrder([one],column,[1],[1])
    const input = Object.freeze([one])
    const sorted = sortProcesses(input,{column,descending:true})
    assert.notEqual(sorted,input)
    assert.equal(sorted[0],one)
  }
})

test('名称、用户、PID 搜索后的三个原排序键与旧列表逐行一致',()=>{
  const snapshot = Object.freeze([row(4,{name:'Tide 2',cpu:0}),row(12,{user:'tide',rssKib:4097}),
    row(2,{name:'TIDE 10'}),row(7,{cpu:120}),row(3,{user:'TIDE'})])
  for (const query of ['','  TiDe ','2','sample','no-match']) {
    const filtered = query ? processList(snapshot,query,defaultSort) : snapshot
    for (const column of ['cpu','memory','pid']) {
      for (const descending of [false,true]) {
        const sort = {column,descending}
        assert.deepEqual(sortProcesses(filtered,sort),processList(snapshot,query,sort))
      }
    }
  }
})

test('四键双向排序与九列 CSV 共用全部匹配行，两组前三名独立于显示方向',()=>{
  const rows = [
    row(4,{name:'Tide 10',cpu:90,memory:5}),row(5,{name:'Tide 2',cpu:70,memory:10}),
    row(8,{user:'tide',cpu:20,memory:50}),row(3,{name:'TIDE 1',cpu:0,memory:20}),
    row(1,{name:'hidden',cpu:500,memory:100}),
  ]
  const filtered = Object.freeze(processList(rows,' TiDe ',defaultSort))
  const summary = processSummary(filtered)
  assert.equal(summary.count,4)
  assert.deepEqual(ids(summary.cpu),[4,5,8])
  assert.deepEqual(ids(summary.memory),[8,3,5])
  for (const column of columns) {
    for (const descending of [false,true]) {
      const visible = sortProcesses(filtered,{column,descending})
      if (column==='name') assert.deepEqual(ids(visible),descending ? [8,4,5,3] : [3,5,4,8])
      assert.deepEqual(processSummary(visible),summary)
      const lines = processCsv(visible).trimEnd().split('\r\n')
      assert.equal(lines[0],'PID,父 PID,用户,CPU%,内存%,RSS,状态,运行时长,进程名')
      assert.deepEqual(lines.slice(1).map(line=>Number(line.split(',')[0])),ids(visible))
    }
  }
})

test('2,048 个同前缀进程按名称双向排序，无遗漏、重复或快照改写',()=>{
  const rows = Array.from({length:2048},(_,i)=>row(i+1,{name:'job '+(i+1)}))
  checkOrder(rows,'name',ids(rows),ids(rows).toReversed())
})
