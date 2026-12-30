import assert from 'node:assert/strict'
import test from 'node:test'
import {transferCsv,transferSummary,transferTotals} from '../src/transferExport.ts'
import {transferList} from '../src/transferList.ts'
import {nextSort,sortTransfers,transferColumns} from '../src/transferSort.ts'

const columns = ['name','total','percent','phase']
const progress = (total,bytes,percent)=>({total,bytes,percent,speed:0})
const task = (id,name,changes={})=>({
  id,name,destination:name,sessionId:'demo-session',serverName:'演示连接',direction:'upload',
  phase:'waiting',conflict:false,reason:'',cancellable:true,retryable:false,progress:progress(100,0,0),
  ...changes,
})
const ids = rows=>rows.map(row=>row.id)
function checkBoth(rows,column,ascending,descending) {
  assert.deepEqual(ids(sortTransfers(rows,{column,descending:false})),ascending,column+' 升序')
  assert.deepEqual(ids(sortTransfers(rows,{column,descending:true})),descending,column+' 降序')
}

test('四个排序键首次选择均升序，重复点击切换方向，切换排序键重新升序',()=>{
  assert.deepEqual(Object.keys(transferColumns),columns)
  for (const column of columns) {
    const ascending = nextSort(null,column)
    const descending = nextSort(ascending,column)
    assert.deepEqual(ascending,{column,descending:false})
    assert.deepEqual(descending,{column,descending:true})
    assert.deepEqual(nextSort(descending,column),ascending)
    const other = column==='phase'?'name':'phase'
    assert.deepEqual(nextSort(ascending,other),{column:other,descending:false})
  }
})

test('默认和恢复队列顺序都保留输入顺序，排序只重排引用，不修改快照',()=>{
  const rows = [task('3','z'),task('1','a'),task('2','m')]
  for (const row of rows) {
    Object.freeze(row.progress)
    Object.freeze(row)
  }
  Object.freeze(rows)
  assert.deepEqual(ids(sortTransfers(rows)),['3','1','2'])
  for (const column of columns) {
    const sorted = sortTransfers(rows,{column,descending:false})
    assert.equal(sorted[0],rows[1])
    assert.equal(sorted[1],rows[2])
    assert.equal(sorted[2],rows[0])
  }
  assert.deepEqual(ids(sortTransfers(rows,null)),['3','1','2'])
})

test('文件名按源名区分大小写逐码元比较，上传、下载和目标改名不影响次序',()=>{
  const rows = [
    task('1','项目.txt',{destination:'a.txt'}),
    task('2','a.txt',{direction:'download',destination:'z.txt'}),
    task('3','Z.txt',{destination:'b.txt'}),
    task('4','a.txt',{destination:'c.txt'}),
  ]
  checkBoth(rows,'name',['3','2','4','1'],['1','2','4','3'])
})

test('总大小按总字节比较，已传量不参与，零字节和大小未知均排末尾',()=>{
  const rows = [
    task('empty','b',{progress:progress(0,0,100)}),
    task('large','m',{progress:progress(1025,1,0)}),
    task('unknown','a',{progress:progress(null,2048,null)}),
    task('small','z',{progress:progress(9,9,100)}),
    task('medium','n',{progress:progress(1024,500,48)}),
  ]
  checkBoth(rows,'total',['small','medium','large','unknown','empty'],['large','medium','small','unknown','empty'])
  assert.deepEqual(transferTotals(rows),{bytes:2558n,knownTotal:2058n,unknown:1})
})

test('进度取快照百分比，保留 0%、提交前 99% 和零字节完成的 100%，缺失值两向置后',()=>{
  const rows = [
    task('missing','a',{progress:progress(null,10,null)}),
    task('full','b',{phase:'running',progress:progress(10,10,99)}),
    task('empty','a',{phase:'completed',progress:progress(0,0,100)}),
    task('start','z',{progress:progress(0,0,0)}),
    task('half','m',{progress:progress(200,100,50)}),
    task('unset','c',{progress:progress(10,5,null)}),
  ]
  checkBoth(rows,'percent',['start','half','full','empty','missing','unset'],['empty','full','half','start','missing','unset'])
})

test('非有限或越界的值与缺失值同组，升降序均在有效值之后按文件名排列',()=>{
  const rows = [
    task('bad','b',{progress:progress(NaN,0,Infinity)}),
    task('negative','a',{progress:progress(-1,0,-1)}),
    task('valid','z'),
    task('overflow','c',{progress:progress(Infinity,0,101)}),
  ]
  const expected = ['valid','negative','bad','overflow']
  for (const column of ['total','percent']) checkBoth(rows,column,expected,expected)
})

test('状态升序为传输中、等待、已完成、失败、已取消，冲突和普通等待同组',()=>{
  const rows = [
    task('cancelled','a',{phase:'cancelled'}),
    task('failed','b',{phase:'failed'}),
    task('waiting','d'),
    task('completed','c',{phase:'completed'}),
    task('conflict','a',{conflict:true}),
    task('running','z',{phase:'running'}),
  ]
  checkBoth(rows,'phase',
    ['running','conflict','waiting','completed','failed','cancelled'],
    ['cancelled','failed','completed','conflict','waiting','running'])
})

test('同值始终按文件名再按任务 ID 升序，结果与输入顺序无关',()=>{
  const tied = [task('03','a'),task('01','b'),task('02','a')]
  const expected = ['02','03','01']
  for (const rows of [tied,[...tied].reverse()]) {
    checkBoth(rows,'name',expected,['01','02','03'])
    for (const column of ['total','percent','phase']) checkBoth(rows,column,expected,expected)
    const missing = rows.map(row=>({...row,progress:progress(null,0,null)}))
    for (const column of ['total','percent']) checkBoth(missing,column,expected,expected)
  }
})

test('筛选交集只对匹配行排序，状态占比、字节汇总和隐藏冲突仍按完整队列计算',()=>{
  const rows = [
    task('large','report.csv',{phase:'failed',progress:progress(200,60,30)}),
    task('other','report.txt',{phase:'failed',direction:'download'}),
    task('conflict','report.csv',{conflict:true}),
    task('small','source.txt',{phase:'failed',destination:'REPORT (1).txt',progress:progress(80,40,50)}),
    task('hidden','log',{phase:'failed',progress:progress(null,10,null)}),
  ]
  const {counts,matches,hiddenConflicts} = transferList(rows,' RePoRt ','failed','upload')
  checkBoth(matches,'total',['small','large'],['large','small'])
  assert.deepEqual(ids(matches),['large','small'])
  assert.deepEqual(counts,{all:5,waiting:1,running:0,completed:0,failed:4,cancelled:0})
  assert.deepEqual(transferSummary(counts).failed,{count:4,percent:80})
  assert.deepEqual(transferTotals(rows),{bytes:110n,knownTotal:480n,unknown:1})
  assert.equal(hiddenConflicts,1)
})

test('CSV 按当前列表顺序输出九列，保留双向改名、零值、空值和等待选择',()=>{
  const rows = [
    task('1','b.txt',{conflict:true,progress:progress(null,0,null)}),
    task('2','a.txt',{destination:'a (1).txt',phase:'completed',progress:progress(0,0,100)}),
    task('3','c.txt',{direction:'download',destination:'c (1).txt',phase:'running',progress:progress(80,40,50)}),
    task('4','hidden.log'),
  ]
  const {matches} = transferList(rows,'.txt','all','all')
  const header = '方向,连接名,本地文件名,远程文件名,大小 (B),已传 (B),进度 (%),状态,速度 (B/s)\r\n'
  const b = '上传,演示连接,b.txt,b.txt,,0,,等待选择,0\r\n'
  const a = '上传,演示连接,a.txt,a (1).txt,0,0,100,已完成,0\r\n'
  const c = '下载,演示连接,c (1).txt,c.txt,80,40,50,传输中,0\r\n'
  assert.equal(transferCsv(sortTransfers(matches)),header+b+a+c)
  assert.equal(transferCsv(sortTransfers(matches,{column:'percent',descending:true})),header+a+c+b)
  assert.equal(transferCsv(sortTransfers(matches,{column:'total',descending:false})),header+c+a+b)
})

test('新快照按当前进度重排，原快照及实际队列顺序不变',()=>{
  const rows = [task('1','a',{progress:progress(100,10,10)}),task('2','b',{progress:progress(100,20,20)})]
  const sort = {column:'percent',descending:true}
  const before = sortTransfers(rows,sort)
  const next = [{...rows[0],progress:progress(100,30,30)},rows[1]]
  assert.deepEqual(ids(sortTransfers(next,sort)),['1','2'])
  assert.deepEqual(ids(before),['2','1'])
  assert.deepEqual(ids(rows),['1','2'])
})

test('空数组、筛选零匹配和单行在默认及所有排序方式下都可用',()=>{
  const single = [task('one','only')]
  const {matches} = transferList(single,'missing','all','all')
  for (const rows of [[],matches,single]) {
    assert.deepEqual(sortTransfers(rows),rows)
    for (const column of columns) checkBoth(rows,column,ids(rows),ids(rows))
  }
})
