import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { auditCategories } from '../src/api.ts'
import { allAudits, auditCsv, auditJson, filterAudit } from '../src/auditFilter.ts'

// Resolve the same extensionless imports as the panel under Node 22.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(['./api','./auditFilter','./auditSort'].includes(id)?id+'.ts':id,ctx) }"
))
const { auditCategorySummary, filterAuditGroup } = await import('../src/auditCategorySummary.ts')
const { sortAudit } = await import('../src/auditSort.ts')
const { auditSummary, auditSummaryCsv } = await import('../src/auditSummary.ts')
const { auditTrend } = await import('../src/auditTrend.ts')

const now = new Date(2026,11,30,12).getTime()
const midnight = new Date(2026,11,30).getTime()
const event = patch=>Object.freeze({
  timestamp:now,category:'terminal',source:'desktop',action:'connect',success:true,
  summary:'演示记录',processId:42,serverName:null,serverId:null,...patch,
})
const category = name=>({by:'category',name})
const source = name=>({by:'source',name})
const details = (events,group,patch={})=>filterAuditGroup(
  filterAudit(events,{...allAudits,...patch},now,auditCategories),group,
)
const counts = (name,total=0,success=0,failed=0,successRate=0,cancelled=0,invalid=0)=>
  ({name,total,success,failed,cancelled,invalid,successRate})
const nonempty = rows=>rows.filter(row=>row.total)

test('空快照保留固定顺序和零分母，两个来源及所有类别的成功率均为 0%',()=>{
  assert.deepEqual(auditCategorySummary([]),{
    categories:[...Object.values(auditCategories),'其他'].map(name=>counts(name)),
    sources:[counts('桌面端'),counts('MCP')],topFailures:[],
  })
  assert.deepEqual(details([],category('其他')),[])
})

test('类别与写入来源分别分组，成功率分母取组内总数',()=>{
  const stats = auditCategorySummary([
    event({category:'mcp'}),event({category:'mcp',source:'mcp',success:false}),
    event({source:'mcp'}),event({source:'mcp'}),event({category:'config',success:false}),
  ])
  assert.deepEqual(nonempty(stats.categories),[
    counts('配置备份',1,0,1),counts('终端',2,2,0,100),counts('MCP 工具',2,1,1,50),
  ])
  assert.deepEqual(stats.sources,[counts('桌面端',2,1,1,50),counts('MCP',3,2,1,67)])
})

test('重复事件分别计数，1/8 与 7/8 成功率的半个百分点均向上取整',()=>{
  const rows = Object.freeze([event(),...Array(7).fill(event({success:false})),
    ...Array(7).fill(event({category:'ports',source:'mcp'})),event({category:'ports',source:'mcp',success:false})])
  const stats = auditCategorySummary(rows)
  assert.deepEqual(nonempty(stats.categories),[counts('终端',8,1,7,13),counts('监听端口',8,7,1,88)])
  assert.deepEqual(stats.sources.map(g=>g.successRate),[13,88])
})

test('SFTP 取消优先于布尔结果，计入分母，其他类别的同名动作照常判断成败',()=>{
  const rows = [
    event({category:'sftp',action:'cancelUpload'}),event({category:'sftp',action:'cancelDownload',success:false}),
    event({category:'sftp',action:'download'}),event({action:'cancelUpload',success:false}),
  ]
  const stats = auditCategorySummary(rows)
  assert.deepEqual(nonempty(stats.categories),[counts('终端',1,0,1),counts('SFTP',3,1,0,33,2)])
  assert.deepEqual(stats.sources[0],counts('桌面端',4,1,1,25,2))
  assert.deepEqual(stats.topFailures,[counts('终端',1,0,1)])
  assert.deepEqual(details(rows,category('SFTP'),{result:'failed'}),[])
  assert.deepEqual(details(rows,category('SFTP'),{result:'success'}),[rows[2]])
})

test('全取消和全成功均无失败榜，分组成功率分别为 0% 和 100%',()=>{
  const stats = auditCategorySummary([event({category:'sftp',action:'cancelUpload'}),event({source:'mcp'})])
  assert.deepEqual(stats.sources,[counts('桌面端',1,0,0,0,1),counts('MCP',1,1,0,100)])
  assert.deepEqual(stats.topFailures,[])
})

test('指标恢复与超限按成功与失败计，缺失动作不推断为取消',()=>{
  const rows = [event({category:'metrics',action:'recovered'}),
    event({category:'metrics',action:'threshold',success:false}),event({category:'sftp',action:null,success:false})]
  const stats = auditCategorySummary(rows)
  assert.deepEqual(nonempty(stats.categories),[counts('指标告警',2,1,1,50),counts('SFTP',1,0,1)])
  assert.deepEqual(details(rows,category('指标告警'),{result:'failed'}),[rows[1]])
})

test('按实际失败条数取前三，平局依菜单顺序，榜单不影响原来的类别顺序',()=>{
  const rows = ['unknown','audit','terminal','config','mcp','mcp','mcp','config']
    .map(category=>event({category,success:false}))
  rows.push(...Array(700).fill(event({category:'mcp'})))
  const stats = auditCategorySummary(rows)
  assert.deepEqual(stats.topFailures.map(g=>[g.name,g.failed]),[['MCP 工具',3],['配置备份',2],['终端',1]])
  assert.equal(stats.topFailures[0].successRate,100)
  assert.deepEqual(nonempty(stats.categories).map(g=>g.name),['配置备份','终端','MCP 工具','日志管理','其他'])
  assert.deepEqual(auditCategorySummary(rows.reverse()),stats)
})

test('未知、原型属性、空值和非字符串类别只归其他，可合并登榜和筛选',()=>{
  const keys = ['future','TERMINAL',' terminal','__proto__','constructor','toString','',null,undefined,['terminal'],{}]
  const other = keys.map(category=>event({category,success:false}))
  const rows = [...other,event()]
  const stats = auditCategorySummary(rows)
  assert.deepEqual(stats.topFailures,[counts('其他',other.length,0,other.length)])
  assert.deepEqual(details(rows,category('其他')),other)
  assert.deepEqual(details(rows,category('终端')),[rows.at(-1)])
  assert.deepEqual(details(rows,category('future')),[])
})

test('来源严格匹配小写 mcp，其余来源并入桌面端，明细保留原值',()=>{
  const rows = ['mcp','MCP',' mcp','future',null,undefined].map(source=>event({source}))
  assert.deepEqual(auditCategorySummary(rows).sources,[counts('桌面端',5,5,0,100),counts('MCP',1,1,0,100)])
  assert.deepEqual(details(rows,source('MCP')),[rows[0]])
  assert.deepEqual(details(rows,source('桌面端')),rows.slice(1))
  assert.equal(JSON.parse(auditJson(details(rows,source('桌面端'))))[0].source,'MCP')
})

test('非布尔成败仅计入总数和异常数，取消仍优先，无效时间不丢失全量计数',()=>{
  const rows = [undefined,null,'false',1,0].map(success=>event({success,timestamp:NaN}))
  rows.push(event({category:'sftp',action:'cancelDownload',success:null,timestamp:-1}),event())
  const stats = auditCategorySummary(rows)
  assert.deepEqual(nonempty(stats.categories),[counts('终端',6,1,0,17,0,5),counts('SFTP',1,0,0,0,1)])
  assert.deepEqual(stats.sources[0],counts('桌面端',7,1,0,14,1,5))
  assert.deepEqual(stats.topFailures,[])
  assert.deepEqual(details(rows,source('桌面端'),{range:'today'}),[rows.at(-1)])
})

test('汇总行与来源、类别、动作、时间、结果、关键词在同一事件上取交集',()=>{
  const match = event({timestamp:midnight,source:'mcp',success:false,serverName:'DEMO-One'})
  const filters = {category:'terminal',action:'connect',range:'today',source:'mcp',result:'failed',query:' demo-one '}
  const rows = [match,...[{source:'desktop'},{category:'connection'},{action:'disconnect'},
    {timestamp:midnight-1},{timestamp:now+1},{success:true},{serverName:'DEMO-Two'}].map(patch=>event({...match,...patch}))]
  for (const group of [category('终端'),source('MCP'),null]) assert.deepEqual(details(rows,group,filters),[match])
  for (const group of [category('连接管理'),source('桌面端')]) assert.deepEqual(details(rows,group,filters),[])
  assert.deepEqual(details(rows,category('连接管理'),{...filters,category:''}),[rows[2]])
  assert.deepEqual(details(rows,source('桌面端'),{...filters,source:'all'}),[rows[1]])
})

test('刷新后所选组消失时明细保持零匹配，清除分组保留其余条件，恢复后重新命中',()=>{
  const group = category('其他')
  const rows = Object.freeze([event(),event({success:false})])
  const filters = {result:'failed'}
  assert.deepEqual(details(rows,group,filters),[])
  assert.deepEqual(details(rows,null,filters),[rows[1]])
  const added = event({category:'future',success:false})
  assert.deepEqual(details([...rows,added],group,filters),[added])
  assert.deepEqual(details(rows,null),rows)
})

test('明细 JSON 和 CSV 导出排序后的全部匹配页，汇总、汇总 CSV 和趋势始终统计原快照',()=>{
  const selected = Array.from({length:165},(_,i)=>event({timestamp:now-i,processId:i,category:'future'}))
  const hidden = [event({summary:'hidden-category',success:false}),event({source:'mcp',category:'future',summary:'hidden-source'})]
  const rows = Object.freeze([...hidden,...selected])
  const stats = auditCategorySummary(rows)
  const summary = auditSummary(rows,auditCategories)
  const trend = auditTrend(rows,now)
  const matches = sortAudit(details(rows,category('其他'),{source:'desktop'}),{column:'timestamp',descending:false})
  const expected = [...selected].reverse()
  assert.equal(matches.slice(160,240).length,5)
  assert.deepEqual(JSON.parse(auditJson(matches)),expected)
  assert.equal(auditCsv(matches),auditCsv(expected))
  assert.doesNotMatch(auditCsv(matches),/hidden-/)
  assert.deepEqual(details(rows,category('其他'),{result:'failed'}),[])
  assert.equal(stats.categories.at(-1).total,166)
  assert.deepEqual(stats.topFailures,[counts('终端',1,0,1)])
  assert.deepEqual(auditCategorySummary(rows),stats)
  assert.match(auditSummaryCsv(summary),/类别,其他,166,99%/)
  assert.equal(auditSummaryCsv(auditSummary(rows,auditCategories)),auditSummaryCsv(summary))
  assert.equal(trend.peak.total,167)
  assert.deepEqual(auditTrend(rows,now),trend)
})

test('两个分组维度与现有全量统计逐组一致，取消、重复与未知值均计入',()=>{
  const rows = []
  for (const key of [...Object.keys(auditCategories),'future']) {
    for (const writer of ['desktop','mcp','future']) {
      for (const success of [true,false]) rows.push(event({category:key,source:writer,success}))
    }
  }
  rows.push(rows[0],event({category:'sftp',action:'cancelDownload',success:false}))
  const stats = auditCategorySummary(rows)
  const original = auditSummary(rows,auditCategories)
  for (const [dimension,select] of [['categories',category],['sources',source]]) {
    for (const group of stats[dimension]) {
      const matches = details(rows,select(group.name))
      const part = auditSummary(matches,auditCategories)
      assert.equal(original[dimension].find(g=>g.name===group.name).count,group.total)
      assert.deepEqual(group,counts(group.name,part.total,part.success.count,part.failed.count,
        part.success.percent,part.cancelled.count))
    }
    assert.equal(stats[dimension].reduce((n,g)=>n+g.total,0),rows.length)
  }
})

test('汇总只读分类相关字段，不携带动作原文、正文、目标、时间或未知标签',()=>{
  const row = event({source:'demo-writer',category:'demo-category',action:'demo-operation',success:false,
    serverName:'demo-target',serverId:'demo-id',fileName:'demo-file',summary:'demo-body',command:'demo-command'})
  const guarded = new Proxy(row,{get(target,key) {
    assert.ok(['category','source','action','success'].includes(key),'读取了 '+String(key))
    return target[key]
  }})
  const stats = auditCategorySummary([guarded])
  assert.deepEqual(stats,auditCategorySummary([event({category:'unknown',success:false})]))
  assert.doesNotMatch(JSON.stringify(stats),/demo-|summary|command|serverId|serverName|timestamp|processId|fileName|action/)
})
