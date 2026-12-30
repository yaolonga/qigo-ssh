import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { diskCsv, diskTotals } from '../src/diskExport.ts'
import { defaultSort, diskList, highUsage } from '../src/diskList.ts'
import { sortDisks } from '../src/diskSort.ts'

// Resolve the same highUsage import as Vite when running TypeScript directly in Node.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(id==='./diskList'?'./diskList.ts':id,ctx) }"
))
const { diskFilters, diskUsage, filterDisks } = await import('../src/diskFilter.ts')

function row(mountPoint,usePercent,source='/dev/Pool',scale=1) {
  return Object.freeze({
    mountPoint,source,usePercent,totalKib:100*scale,usedKib:usePercent*scale,availableKib:(100-usePercent)*scale,
  })
}
const snapshot = Object.freeze([
  row('/srv/资料',70,'tmpfs'),row('/Var/Log',90),row('/data',69),
  row('/run',0,'tmpfs'),row('/vault',100),row('/',89,'overlay'),
])
const counts = {all:6,high:2,medium:2,low:2,unknown:0}
const mounts = rows=>rows.map(r=>r.mountPoint)
const header = '来源,挂载点,总容量 KiB,已用 KiB,可用 KiB,使用率\r\n'

for (const [filter,expected] of [
  ['high',[90,100]],['medium',[70,89]],['low',[69,0]],
]) {
  test(diskFilters[filter]+' 两端均计入，保留原行与快照顺序',()=>{
    const result = filterDisks(snapshot,'',filter)
    assert.deepEqual(result.counts,counts)
    assert.deepEqual(result.matches.map(r=>r.usePercent),expected)
    for (const match of result.matches) assert.ok(snapshot.includes(match))
  })
}

test('0 至 100 的整数恰好归入一档，高使用率与原汇总一致',()=>{
  assert.equal(highUsage,90)
  const rows = Array.from({length:101},(_,i)=>row('/data/'+i,i))
  const {counts,matches} = filterDisks(rows,'','all')
  assert.deepEqual(counts,{all:101,high:11,medium:20,low:70,unknown:0})
  assert.deepEqual(matches,rows)
  assert.equal(counts.high,diskList(rows,'',defaultSort).counts.high)
  for (const r of rows) {
    assert.equal(diskUsage(r.usePercent),r.usePercent<70?'low':r.usePercent<90?'medium':'high')
  }
})

test('保留空间和向上取整不改变 df 返回的分级，零可用仍属有效满盘',()=>{
  const reserved = {...row('/reserved',90),totalKib:300,usedKib:179,availableKib:21}
  const full = row('/full',100)
  assert.deepEqual(filterDisks([reserved,full],'','high').matches,[reserved,full])
})

test('缺失、越界、非整数、非有限数和非数值只计入未知和全部，不作隐式转换',()=>{
  const invalid = [-1,101,0.1,69.5,89.9,90.1,NaN,Infinity,-Infinity,null,undefined,'','90','90%',true,false,[],{}]
  const unknown = invalid.map((usePercent,i)=>({...row('/bad/'+i,0),usePercent}))
  const missing = {...row('/missing',0)}
  delete missing.usePercent
  unknown.push(missing)
  const rows = [...unknown,...snapshot]
  const full = {...counts,all:rows.length,unknown:unknown.length}
  for (const r of unknown) assert.equal(diskUsage(r.usePercent),'unknown')
  for (const filter of ['high','medium','low']) {
    assert.deepEqual(filterDisks(rows,'',filter),{counts:full,matches:filterDisks(snapshot,'',filter).matches})
  }
  assert.deepEqual(filterDisks(rows,'','all'),{counts:full,matches:rows})
  assert.deepEqual(filterDisks(rows,'','unknown'),{counts:full,matches:unknown})
  assert.deepEqual(filterDisks(rows,' MISS ','unknown'),{counts:full,matches:[missing]})
})

test('挂载点或来源与分级取交集，忽略大小写和首尾空白，计数恒取全部挂载点',()=>{
  for (const [query,filter,expected] of [
    ['  pOoL\t','high',['/Var/Log','/vault']],['PoOl','low',['/data']],['pool','medium',[]],
    ['/vAR','high',['/Var/Log']],['/vAR','low',[]],['资料','medium',['/srv/资料']],
    ['tmpfs','low',['/run']],['   ','medium',['/srv/资料','/']],
  ]) {
    const result = filterDisks(snapshot,query,filter)
    assert.deepEqual(result.counts,counts)
    assert.deepEqual(mounts(result.matches),expected,query)
  }
})

test('全部沿用原字面搜索，不拼接字段，不匹配使用率、容量或级别名',()=>{
  const rows = [...snapshot,row('/vol.*[A]',91,'卷一')]
  for (const query of ['','  ',' pool ','/VaR','资料','卷一','.*[','.*[a]','卷一/vol','90','100','高','未知']) {
    const result = filterDisks(rows,query,'all')
    const original = diskList(rows,query,defaultSort)
    assert.deepEqual(sortDisks(result.matches,defaultSort),original.matches,query)
    assert.equal(result.counts.all,original.counts.all)
    assert.equal(result.counts.high,original.counts.high)
  }
})

test('关键词、分级或交集零匹配可清除，刷新替换快照后按新值重算',()=>{
  for (const [query,filter] of [['missing','all'],['','unknown'],['tmpfs','high']]) {
    const result = filterDisks(snapshot,query,filter)
    assert.deepEqual(result,{counts,matches:[]})
    assert.equal(diskCsv(result.matches),header)
  }
  assert.deepEqual(filterDisks(snapshot,'','all'),{counts,matches:snapshot})
  const changed = row('/run',90,'tmpfs')
  assert.deepEqual(filterDisks([changed],'tmpfs','high'),{
    counts:{all:1,high:1,medium:0,low:0,unknown:0},matches:[changed],
  })
})

test('空数组下五个选项均为零，无排序行和 CSV 数据行',()=>{
  const empty = {all:0,high:0,medium:0,low:0,unknown:0}
  assert.deepEqual(Object.keys(diskFilters),Object.keys(empty))
  for (const filter of Object.keys(diskFilters)) {
    const result = filterDisks([],'pool',filter)
    assert.deepEqual(result,{counts:empty,matches:[]})
    assert.equal(diskCsv(sortDisks(result.matches,defaultSort)),header)
  }
})

test('交集按四键双向排序并原序导出六列，隐藏行和同源挂载仍计入完整容量',()=>{
  const rows = Object.freeze([
    row('/z',90),row('/a',90,'/dev/Pool',2),row('/m',100,'/dev/Pool',3),
    row('/x',89,'/dev/Pool',4),row('/n',100,'tmpfs'),
  ])
  const {counts,matches} = filterDisks(rows,'pool','high')
  assert.deepEqual(counts,{all:5,high:4,medium:1,low:0,unknown:0})
  Object.freeze(matches)
  for (const [column,asc,desc] of [
    ['usePercent',['/a','/z','/m'],['/m','/a','/z']],
    ['totalKib',['/z','/a','/m'],['/m','/a','/z']],
    ['availableKib',['/m','/z','/a'],['/a','/z','/m']],
    ['mountPoint',['/a','/m','/z'],['/z','/m','/a']],
  ]) {
    for (const descending of [false,true]) {
      const sorted = sortDisks(matches,{column,descending})
      const paths = descending ? desc : asc
      assert.deepEqual(mounts(sorted),paths)
      const lines = paths.map(path=>{
        const r = rows.find(r=>r.mountPoint===path)
        return [r.source,path,r.totalKib,r.usedKib,r.availableKib,r.usePercent+'%'].join(',')+'\r\n'
      })
      assert.equal(diskCsv(sorted),header+lines.join(''))
      assert.deepEqual(diskTotals(rows),{totalKib:1100n,availableKib:74n})
    }
  }
})

test('2,048 条同源挂载点按行计数，四位数匹配不截断，长路径可检索',()=>{
  const path = '/'+'x'.repeat(4095)
  const rows = Object.freeze(Array.from({length:2048},(_,i)=>row(i?'/data/'+i:path,i%2?89:90)))
  const full = {all:2048,high:1024,medium:1024,low:0,unknown:0}
  const result = filterDisks(rows,'pool','high')
  assert.deepEqual(result.counts,full)
  assert.deepEqual(result.matches,rows.filter((_,i)=>i%2===0))
  assert.equal(diskCsv(result.matches).split('\r\n').length,1026)
  assert.deepEqual(filterDisks(rows,path,'high'),{counts:full,matches:[rows[0]]})
})
