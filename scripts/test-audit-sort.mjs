import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { auditCategories } from '../src/api.ts'
import { allAudits, auditCsv, auditJson, auditResult, filterAudit } from '../src/auditFilter.ts'

// Resolve the same two extensionless TypeScript imports as Vite under Node 22.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(['./api','./auditFilter'].includes(id)?id+'.ts':id,ctx) }"
))
const { nextAuditSort, sortAudit, validAuditTime } = await import('../src/auditSort.ts')
const { auditSummary, auditSummaryCsv } = await import('../src/auditSummary.ts')

const columns = ['timestamp','category','result']
const sorts = columns.flatMap(column=>[false,true].map(descending=>({column,descending})))
const now = 1700000000123
const event = patch=>Object.freeze({
  timestamp:now,source:'desktop',processId:10,category:'terminal',action:'connect',
  serverId:null,serverName:null,success:true,summary:'示例操作',...patch,
})
const filter = (rows,patch)=>filterAudit(rows,{...allAudits,...patch},now,auditCategories)
function bothWays(rows,column,ascending,descending) {
  Object.freeze(rows)
  assert.deepEqual(sortAudit(rows,{column,descending:false}),ascending)
  assert.deepEqual(sortAudit(rows,{column,descending:true}),descending)
}

test('首次选择和切换键从升序开始，再点同一键切换方向',()=>{
  for (const column of columns) {
    const asc = Object.freeze({column,descending:false})
    const desc = Object.freeze({column,descending:true})
    assert.deepEqual(nextAuditSort(null,column),asc)
    assert.deepEqual(nextAuditSort(asc,column),desc)
    assert.deepEqual(nextAuditSort(desc,column),asc)
    for (const other of sorts.filter(sort=>sort.column!==column)) assert.deepEqual(nextAuditSort(other,column),asc)
  }
})

test('空数组、零匹配和单条记录支持默认及三键双向排序',()=>{
  const one = event()
  for (const sort of [null,...sorts]) {
    assert.deepEqual(sortAudit(Object.freeze([]),sort),[])
    assert.deepEqual(sortAudit(filter([one],{query:'无匹配'}),sort),[])
    assert.deepEqual(sortAudit([one],sort),[one])
  }
})

test('默认与恢复默认保留非时间序和重复引用，显式排序不改写输入',()=>{
  const a = event({timestamp:2})
  const b = event({timestamp:5,category:'config',success:false})
  const c = event({timestamp:0,category:'sftp',action:'cancelUpload'})
  const rows = Object.freeze([a,b,c,a])
  assert.deepEqual(sortAudit(rows),[a,b,c,a])
  for (const sort of sorts) {
    const result = sortAudit(rows,sort)
    assert.notEqual(result,rows)
    assert.equal(result.length,4)
    assert.equal(result.filter(row=>row===a).length,2)
    assert.ok(result.includes(b) && result.includes(c))
    assert.deepEqual(sortAudit(rows,null),[a,b,c,a])
  }
})

test('时间精确到毫秒，跨首尾边界，同毫秒不同类别和来源保持原序',()=>{
  const epoch = event({timestamp:0})
  const last = event({timestamp:8_640_000_000_000_000})
  const before = event({timestamp:now-1})
  const a = event({source:'mcp',processId:99,success:false})
  const b = event({category:'connection'})
  bothWays([a,last,b,epoch,before],'timestamp',[epoch,before,a,b,last],[last,a,b,before,epoch])
})

test('无效时间双向置尾且彼此稳定，默认原序不变',()=>{
  const invalid = [NaN,Infinity,-Infinity,8_640_000_000_000_001,-1,1.5,null,undefined,'2']
    .map((timestamp,i)=>event({timestamp,processId:i}))
  for (const row of invalid) assert.equal(validAuditTime(row.timestamp),false)
  const first = event({timestamp:0})
  const last = event({timestamp:8_640_000_000_000_000})
  assert.ok(validAuditTime(first.timestamp) && validAuditTime(last.timestamp))
  const rows = [invalid[0],last,...invalid.slice(1),first]
  bothWays(rows,'timestamp',[first,last,...invalid],[last,first,...invalid])
  bothWays(invalid,'timestamp',invalid,invalid)
  assert.deepEqual(sortAudit(rows),rows)
})

test('类别按现有菜单顺序覆盖全部类别，同类不按来源、时间或结果二次排序',()=>{
  const ordered = Object.keys(auditCategories).map(category=>event({category}))
  bothWays(ordered.toReversed(),'category',ordered,ordered.toReversed())
  const a = event({source:'mcp',timestamp:7,success:false})
  const b = event({source:'desktop',timestamp:2})
  const c = event({timestamp:10})
  const mcp = event({category:'mcp',source:'desktop'})
  const config = event({category:'config'})
  bothWays([a,mcp,b,config,c],'category',[config,a,b,c,mcp],[mcp,a,b,c,config])
})

test('未知类别和原型属性共同归入其他，降序仍保留组内顺序',()=>{
  const unknown = ['future','constructor','__proto__',''].map(category=>event({category}))
  const known = event({category:'audit'})
  bothWays([unknown[0],known,...unknown.slice(1)],'category',[known,...unknown],[...unknown,known])
})

test('结果按汇总分组，恢复和超限沿用成败，取消上传与下载单列',()=>{
  const cancelled = event({category:'sftp',action:'cancelUpload',success:false})
  const alsoCancelled = event({category:'sftp',action:'cancelDownload'})
  const success = event({action:'cancelUpload'})
  const failed = event({category:'sftp',action:'download',success:false})
  const high = event({category:'metrics',action:'threshold',success:false})
  const recovered = event({category:'metrics',action:'recovered'})
  const rows = [cancelled,high,success,failed,alsoCancelled,recovered]
  assert.deepEqual(rows.map(auditResult),['取消','超限','成功','失败','取消','恢复'])
  const ok = filter(rows,{result:'success'})
  const bad = filter(rows,{result:'failed'})
  assert.deepEqual(ok,[success,recovered])
  assert.deepEqual(bad,[high,failed])
  bothWays(rows,'result',[...ok,...bad,cancelled,alsoCancelled],[cancelled,alsoCancelled,...bad,...ok])
})

test('三键同值时双向保持输入顺序，改换输入后仍稳定',()=>{
  const a = event({serverId:'z',processId:2})
  const b = event({serverId:'a',source:'mcp'})
  const c = event({serverId:'m',action:'disconnect'})
  for (const rows of [[a,b,c,a],[c,a,b,a]]) {
    for (const column of columns) bothWays(rows,column,rows,rows)
  }
})

test('类别与结果不以时间为次键，也不读取操作说明或连接明细',()=>{
  const guarded = patch=>new Proxy(event(patch),{
    get(target,key) {
      assert.ok(['category','action','success'].includes(key),String(key))
      return target[key]
    },
  })
  const a = guarded({timestamp:NaN})
  const b = guarded({category:'connection',success:false})
  const c = guarded({timestamp:0})
  bothWays([a,b,c],'category',[b,a,c],[a,c,b])
  bothWays([a,b,c],'result',[a,c,b],[b,a,c])
})

test('五项筛选先取交集，排序不改变筛选时刻、隐藏记录或全量汇总 CSV',()=>{
  const end = new Date(2026,11,29,12).getTime()
  const first = event({timestamp:end-1,serverName:'East',success:false})
  const second = event({...first,timestamp:end})
  const hidden = [{category:'connection'},{action:'disconnect'},{timestamp:end+1},{timestamp:0},
    {success:true},{serverName:'West'}].map(patch=>event({...first,...patch}))
  const rows = Object.freeze([second,...hidden,first])
  const stats = ()=>auditSummaryCsv(auditSummary(rows,auditCategories))
  const before = stats()
  const filters = Object.freeze({category:'terminal',action:'connect',result:'failed',range:'today',query:' eaST '})
  const matches = filterAudit(rows,filters,end,auditCategories)
  assert.deepEqual(matches,[second,first])
  bothWays(matches,'timestamp',[first,second],[second,first])
  assert.deepEqual(sortAudit(matches,null),[second,first])
  assert.equal(stats(),before)
  assert.ok(before.includes('总览,总计,8,100%'))
})

test('全体匹配先排序再切 80 条一页，三键双向的 JSON 和 CSV 均按显示顺序跨页导出',()=>{
  const rows = Object.freeze(Array.from({length:330},(_,i)=>event({
    timestamp:now-i,category:['audit','connection','terminal'][i%3],success:i%4===0,
    serverId:'row-'+i,serverName:i%2 ? 'West' : 'East',extra:'hidden-field',
  })))
  const matches = Object.freeze(filter(rows,{query:'east'}))
  const ids = events=>events.map(row=>row.serverId)
  for (const sort of [null,...sorts]) {
    const ordered = sortAudit(matches,sort)
    const pages = [0,80,160].map(start=>ordered.slice(start,start+80))
    assert.deepEqual(pages.map(page=>page.length),[80,80,5])
    const displayed = ids(pages.flat())
    const json = JSON.parse(auditJson(ordered))
    const [header,...lines] = auditCsv(ordered).trimEnd().split('\r\n')
    assert.equal(header.split(',').length,15)
    assert.ok(json.every(row=>!('extra' in row) && row.serverName==='East'))
    assert.deepEqual(ids(json),displayed)
    assert.deepEqual(lines.map(line=>line.split(',')[5]),displayed)
  }
  assert.deepEqual(ids(sortAudit(matches,{column:'timestamp',descending:false})),ids(matches).toReversed())
  assert.deepEqual(sortAudit(matches,{column:'result',descending:false}).slice(80,84).map(e=>e.success),
    [true,true,true,false])
})
