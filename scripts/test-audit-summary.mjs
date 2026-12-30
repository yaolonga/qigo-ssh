import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { auditCategories } from '../src/api.ts'
import { allAudits, filterAudit } from '../src/auditFilter.ts'

// Node 22 needs the .ts suffix for the extensionless import resolved by Vite.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(id==='./auditFilter'?'./auditFilter.ts':id,ctx) }"
))
const {auditSummary,auditSummaryCsv,auditSummaryFileName} = await import('../src/auditSummary.ts')

process.env.TZ = 'America/New_York'
const event = patch=>Object.freeze({
  timestamp:1700000000123,source:'desktop',processId:12345,category:'terminal',action:'connect',
  serverId:'demo-id',serverName:'示例连接',success:true,summary:'示例操作',...patch,
})
const summarize = rows=>auditSummary(rows,auditCategories)
const header = '维度,名称,数量,占比\r\n'
const zero = {count:0,percent:0}
const full = {count:1,percent:100}

test('空快照的结果、两个来源与全部类别均为零，CSV 仅有表头',()=>{
  const stats = summarize([])
  assert.deepEqual(stats,{
    total:0,success:zero,failed:zero,cancelled:zero,
    sources:['桌面端','MCP'].map(name=>({name,...zero})),
    categories:Object.values(auditCategories).map(name=>({name,...zero})),
  })
  assert.equal(auditSummaryCsv(stats),header)
})

test('单条成功与失败的成功率分别为 100% 和 0%，缺席的来源保留为零',()=>{
  for (const success of [true,false]) {
    const stats = summarize([event({success})])
    assert.equal(stats.total,1)
    assert.deepEqual(stats.success,success ? full : zero)
    assert.deepEqual(stats.failed,success ? zero : full)
    assert.deepEqual(stats.cancelled,zero)
    assert.deepEqual(stats.sources,[{name:'桌面端',...full},{name:'MCP',...zero}])
  }
})

test('成功率、失败率与分组占比独立四舍五入，三等分不强行补足 100%',()=>{
  const stats = summarize([
    event({source:'mcp',category:'mcp'}),event({category:'connection'}),event({success:false}),
  ])
  assert.deepEqual(stats.success,{count:2,percent:67})
  assert.deepEqual(stats.failed,{count:1,percent:33})
  assert.deepEqual(stats.sources,[{name:'桌面端',count:2,percent:67},{name:'MCP',count:1,percent:33}])
  assert.deepEqual(stats.categories.filter(g=>g.count),['连接管理','终端','MCP 工具'].map(name=>({name,count:1,percent:33})))
})

test('恰好半个百分点向上取整，CSV 使用与界面相同的百分比',()=>{
  const rows = [event({source:'mcp',category:'mcp'}),...Array(7).fill(event({success:false}))]
  const stats = summarize(rows)
  assert.deepEqual(stats.success,{count:1,percent:13})
  assert.deepEqual(stats.failed,{count:7,percent:88})
  const lines = auditSummaryCsv(stats).split('\r\n')
  for (const line of ['结果,成功,1,13%','结果,失败,7,88%','来源,MCP,1,13%','类别,终端,7,88%']) {
    assert.ok(lines.includes(line),line)
  }
})

test('取消上传和下载单列，指标超限与恢复按现有结果筛选归类，分母含取消',()=>{
  const rows = [
    event({category:'sftp',action:'cancelUpload',success:false}),
    event({category:'sftp',action:'cancelDownload',success:false}),
    event({category:'sftp',action:'download',success:false}),
    event({category:'metrics',action:'threshold',success:false}),
    event({category:'metrics',action:'recovered'}),
    event({category:'terminal',action:'cancelUpload'}),
  ]
  const stats = summarize(rows)
  for (const result of ['success','failed']) {
    const matches = filterAudit(rows,{...allAudits,result},Date.now(),auditCategories)
    assert.deepEqual(stats[result],{count:matches.length,percent:33})
    assert.equal(matches.length,2)
  }
  assert.deepEqual(stats.cancelled,{count:2,percent:33})
  assert.ok(auditSummaryCsv(stats).includes('结果,取消,2,33%\r\n'))
  assert.deepEqual(stats.categories.find(g=>g.name==='SFTP'),{name:'SFTP',count:3,percent:50})
})

test('仅有取消时仍有已加载记录，成功和失败数均为零',()=>{
  const stats = summarize([event({category:'sftp',action:'cancelUpload',success:false})])
  assert.equal(stats.total,1)
  assert.deepEqual(stats.success,zero)
  assert.deepEqual(stats.failed,zero)
  assert.deepEqual(stats.cancelled,full)
  assert.equal(stats.sources[0].count,1)
  assert.ok(auditSummaryCsv(stats).includes('结果,取消,1,100%\r\n'))
})

test('来源只按写入端统计，独立于类别、工具和进程 ID',()=>{
  const stats = summarize([
    event({category:'mcp',tool:'demo'}),event({source:'mcp'}),event({source:'mcp',processId:67890}),
  ])
  assert.deepEqual(stats.sources,[{name:'桌面端',count:1,percent:33},{name:'MCP',count:2,percent:67}])
  assert.equal(stats.categories.find(g=>g.name==='MCP 工具').count,1)
})

test('类别顺序和名称取自 auditCategories，输入反序、交错重复仍按类别计数',()=>{
  const keys = Object.keys(auditCategories)
  const rows = keys.slice().reverse().map(category=>event({category}))
  rows.push(event({category:'terminal'}))
  const stats = summarize(rows)
  assert.deepEqual(stats.categories,keys.map(key=>{
    const count = key==='terminal' ? 2 : 1
    return {name:auditCategories[key],count,percent:Math.round(count*100/rows.length)}
  }))
})

test('未知类别和原型属性合并到其他，原始类别字符串不进入汇总或 CSV',()=>{
  const unknown = ['=demo-private','__proto__','constructor','toString']
  const stats = summarize([event(),...unknown.map(category=>event({category}))])
  assert.equal(stats.categories.length,Object.keys(auditCategories).length+1)
  assert.deepEqual(stats.categories.at(-1),{name:'其他',count:4,percent:80})
  const csv = auditSummaryCsv(stats)
  assert.ok(csv.endsWith('类别,其他,4,80%\r\n'))
  for (const raw of unknown) assert.ok(!csv.includes(raw) && !JSON.stringify(stats).includes(raw))
})

test('超过两页的快照按条计数，保留重复记录，不修改输入或依赖匹配页',()=>{
  const duplicate = event({success:false})
  const rows = Object.freeze(Array.from({length:165},(_,i)=>i%2 ? duplicate : event({source:'mcp'})))
  const stats = summarize(rows)
  assert.equal(stats.total,165)
  assert.deepEqual(stats.success,{count:83,percent:50})
  assert.deepEqual(stats.failed,{count:82,percent:50})
  assert.deepEqual(stats.sources,[{name:'桌面端',count:82,percent:50},{name:'MCP',count:83,percent:50}])
  assert.deepEqual(stats.categories.find(g=>g.name==='终端'),{name:'终端',count:165,percent:100})
  assert.deepEqual(summarize([...rows].reverse()),stats)
})

test('汇总只读取来源、类别、动作和成败，逐条内容与未来新增字段均不透出',()=>{
  const row = event({
    category:'sftp',action:'demo-action',fileName:'demo-file',sizeBytes:777,snippetName:'demo-snippet',
    tool:'demo-tool',command:'demo-command',durationMs:888,path:'demo-path',extra:'demo-extra',
  })
  const guarded = new Proxy(row,{
    get(target,key) {
      assert.ok(['source','category','action','success'].includes(key),'读取了 '+String(key))
      return target[key]
    },
  })
  const stats = summarize([guarded])
  assert.deepEqual(stats,summarize([event({category:'sftp'})]))
  const csv = auditSummaryCsv({...row,...stats,events:[row]})
  assert.equal(csv,auditSummaryCsv(stats))
  for (const text of [JSON.stringify(stats),csv]) {
    assert.doesNotMatch(text,/demo-|示例|1700000000123|12345|777|888|summary|command|fileName|serverName/)
  }
})

test('CSV 每项一行四列，包含总计、结果、来源及所有已知类别，保留零值和 CRLF',()=>{
  const stats = summarize([event({source:'mcp',category:'mcp'}),event({success:false})])
  const categories = Object.entries(auditCategories).map(([key,name])=>
    '类别,'+name+(['terminal','mcp'].includes(key) ? ',1,50%' : ',0,0%'))
  assert.equal(auditSummaryCsv(stats),header+[
    '总览,总计,2,100%','结果,成功,1,50%','结果,失败,1,50%','来源,桌面端,1,50%','来源,MCP,1,50%',...categories,
  ].join('\r\n')+'\r\n')
})

// Exercise the serializer with synthetic display labels, never with event details.
function categoryCsv(terminal) {
  const stats = auditSummary([event()],{terminal})
  return auditSummaryCsv(stats).split('类别,')[1]
}

test('CSV 对逗号、双引号、CR、LF 及多行标签转义，保留中文和中间的运算符',()=>{
  assert.equal(categoryCsv('甲,乙"丙"\r丁\n戊\r\n己'),'"甲,乙""丙""\r丁\n戊\r\n己",1,100%\r\n')
  assert.equal(categoryCsv('甲=a+b-c@d'),'甲=a+b-c@d,1,100%\r\n')
})

test('CSV 先防公式再包裹引号，覆盖全半角前缀、前导空白、控制和格式字符',()=>{
  for (const prefix of ['=','+','-','@','＝','＋','－','＠','  =','\u3000+','\uFEFF-','\u200B@','\0=','\t','\r','\n']) {
    const label = prefix+'示例, "甲"'
    assert.equal(categoryCsv(label),`"'${prefix}示例, ""甲""",1,100%\r\n`)
  }
})

test('文件名含本机日历日期，跨 UTC 年界补零并与逐条 CSV 区分',()=>{
  assert.equal(auditSummaryFileName(new Date('2027-01-01T02:00:00Z')),'harbor-audit-summary-2026-12-31.csv')
  assert.equal(auditSummaryFileName(new Date(2027,0,2,1)),'harbor-audit-summary-2027-01-02.csv')
})
