import test from 'node:test'
import assert from 'node:assert/strict'
import {auditCategories} from '../src/api.ts'
import {allAudits, auditCsv, auditFileName, auditJson, auditResult, filterAudit} from '../src/auditFilter.ts'

process.env.TZ = 'America/New_York'
const now = new Date(2026,2,11,12,30,0,456).getTime()
const today = new Date(2026,2,11).getTime()
const base = {
  timestamp:now,source:'desktop',processId:1432,category:'terminal',action:'connect',
  serverId:'demo-7',serverName:'Demo East',success:true,summary:'建立终端连接',
}
const event = patch=>({...base,...patch})
const match = (events,patch={},time=now)=>filterAudit(events,{...allAudits,...patch},time,auditCategories)
const header = 'timestamp,source,processId,category,action,serverId,serverName,success,summary,' +
  'fileName,sizeBytes,snippetName,tool,command,durationMs\r\n'

test('all filters intersect and keep snapshot order, duplicate rows and identity',()=>{
  const failed = event({success:false})
  const rows = [
    failed,base,{...failed,category:'connection'},{...failed,action:'disconnect'},
    {...failed,serverName:'Demo West'},{...failed,timestamp:today-1},{...failed,timestamp:today},failed,
  ]
  const original = structuredClone(rows)
  const filters = {category:'terminal',action:'connect',result:'failed',range:'today',query:'  EaST '}
  const matches = match(rows,filters)
  assert.deepEqual(matches,[failed,rows[6],failed])
  matches.forEach((row,i)=>assert.equal(row,rows[[0,6,7][i]]))
  assert.deepEqual(match(rows,{...filters,result:'success'}),[base])
  assert.deepEqual(match(rows),original)
  assert.deepEqual(rows,original)
})

test('category and action are independent exact matches, even when actions share a prefix',()=>{
  const rows = [base,event({action:'connectAgain'}),event({category:'connection'})]
  assert.deepEqual(match(rows,{action:'connect'}),[base,rows[2]])
  assert.deepEqual(match(rows,{category:'terminal'}),[base,rows[1]])
  assert.deepEqual(match(rows,{action:'Connect'}),[])
  assert.deepEqual(match(rows,{category:'connection',action:'connectAgain'}),[])
})

test('cancelled SFTP events stay separate from failures and successes, metrics retain their meanings',()=>{
  const rows = [
    event({category:'sftp',action:'cancelUpload',success:false,summary:'取消上传'}),
    event({category:'sftp',action:'cancelDownload',success:false,summary:'取消下载'}),
    event({category:'sftp',action:'download',success:false,summary:'下载文件'}),
    event({category:'metrics',action:'threshold',success:false,summary:'指标告警'}),
    event({category:'metrics',action:'recovered',summary:'指标告警'}),base,
  ]
  assert.deepEqual(rows.map(auditResult),['取消','取消','失败','超限','恢复','成功'])
  assert.deepEqual(match(rows,{result:'failed'}),[rows[2],rows[3]])
  assert.deepEqual(match(rows,{result:'success'}),[rows[4],base])
  assert.deepEqual(match(rows,{query:'取消'}),rows.slice(0,2))
  assert.deepEqual(match(rows,{query:'超限'}),[rows[3]])
})

test('literal keyword search covers only displayed labels, targets, actions and audit details',()=>{
  const rows = [
    base,event({source:'mcp',category:'mcp',action:'call',summary:'调用只读工具',tool:'exec_command',command:'df -h'}),
    event({category:'sftp',action:'upload',summary:'上传文件',fileName:'演示 [1].CSV'}),
    event({category:'snippet',action:'fill',summary:'填入命令片段',snippetName:'每日检查'}),
  ]
  for (const [query,indices] of [
    ['  DEmO-7 ',[0,1,2,3]],['East',[0,1,2,3]],['桌面端',[0,2,3]],['mCp',[1]],['1432',[0,1,2,3]],
    ['连接',[0]],['MCP 工具',[1]],['命令片段',[3]],['CONnect',[0]],['只读',[1]],[' ExEc_CoMmaNd ',[1]],
    ['DF -h',[1]],['[1].cs',[2]],['每日检查',[3]],[' \t ',[0,1,2,3]],['.*',[]],['East建立',[]],
  ]) {
    assert.deepEqual(match(rows,{query}),indices.map(i=>rows[i]),query)
  }
})

test('raw codes, hidden fields and snapshot metadata do not participate in keyword search',()=>{
  const row = event({serverId:null,serverName:null,tool:'unknown',path:'internal-path',extra:'hidden-value'})
  assert.deepEqual(match([row],{query:'未知工具'}),[row])
  for (const query of ['unknown','desktop','terminal','internal-path','hidden-value','serverId','null','true',String(now)]) {
    assert.deepEqual(match([row],{query}),[],query)
  }
})

test('today includes local midnight and the current millisecond, never the prior day or future',()=>{
  const rows = [today-1,today,now,now+1].map(timestamp=>event({timestamp}))
  assert.deepEqual(match(rows,{range:'today'}),rows.slice(1,3))
  assert.deepEqual(match(rows,{range:'today'},today),[rows[1]])
  assert.deepEqual(match(rows,{range:'all'}),rows)
})

test('seven local dates include today across both DST changes and the new year',()=>{
  for (const [first,last,hours] of [
    [new Date(2026,2,5),new Date(2026,2,11),143],
    [new Date(2026,9,29),new Date(2026,10,4),145],
    [new Date(2025,11,29),new Date(2026,0,4),144],
  ]) {
    assert.equal((last-first)/3600000,hours)
    const end = last.setHours(23,59,59,999)
    const rows = [+first-1,+first,+first+1,end,end+1].map(timestamp=>event({timestamp}))
    assert.deepEqual(match(rows,{range:'week'},end),rows.slice(1,4))
  }
})

test('JSON and CSV export only declared audit fields, preserving nulls, zero and false',()=>{
  const row = event({serverName:null,serverId:null,success:false,durationMs:0,sizeBytes:0})
  const extended = {...row,path:'internal-path',extra:'hidden-value',query:'local-query'}
  assert.deepEqual(JSON.parse(auditJson([extended,base])),[row,base])
  assert.equal(auditCsv([extended]),header+now+',desktop,1432,terminal,connect,,,false,建立终端连接,,0,,,,0\r\n')
})

test('CSV doubles quotes and encloses comma, CR, LF and multiline fields without altering their content',()=>{
  const row = event({serverId:'a,b',serverName:'"示例"',summary:'甲\r乙\n丙\r\n"丁",戊',fileName:'A\nB',snippetName:'X\rY'})
  assert.equal(auditCsv([row]),header+now+',desktop,1432,terminal,connect,"a,b","""示例""",true,' +
    '"甲\r乙\n丙\r\n""丁"",戊","A\nB",,"X\rY",,,\r\n')
  assert.deepEqual(JSON.parse(auditJson([row])),[row])
})

test('CSV neutralizes each formula prefix before quoting, including after leading whitespace',()=>{
  for (const prefix of ['=','+','-','@',' \t=','\uFEFF+']) {
    const text = prefix+'demo'
    const row = event({serverId:text,serverName:text+', "x"',summary:text,fileName:text,snippetName:text,tool:text,command:text})
    const safe = "'"+text
    assert.equal(auditCsv([row]),header+now+',desktop,1432,terminal,connect,' +
      [safe,'"'+safe+', ""x"""','true',safe,safe,'',safe,safe,safe,''].join(',')+'\r\n')
    assert.deepEqual(JSON.parse(auditJson([row])),[row])
    assert.equal(row.summary,text)
  }
  assert.ok(auditCsv([event({summary:'demo=a+b-c@d'})]).includes(',demo=a+b-c@d,'))
})

test('export includes every matching page in order and never includes filtered-out events',()=>{
  const rows = Array.from({length:165},(_,i)=>event({serverId:'row-'+i,success:i%2===0}))
  const matches = match(rows,{result:'success'})
  const expected = rows.filter(row=>row.success)
  assert.equal(matches.length,83)
  assert.deepEqual(JSON.parse(auditJson(matches)),expected)
  const lines = auditCsv(matches).trimEnd().split('\r\n')
  assert.deepEqual(lines.slice(1).map(line=>line.split(',')[5]),expected.map(row=>row.serverId))
})

test('empty snapshots and unmatched filters yield an empty array and a header-only CSV',()=>{
  for (const rows of [match([]),match([base],{query:'missing'}),match([],{range:'week',result:'failed'})]) {
    assert.deepEqual(rows,[])
    assert.equal(auditJson(rows),'[]')
    assert.equal(auditCsv(rows),header)
  }
})

test('filenames contain only a fixed stem, the local calendar date and format',()=>{
  const date = new Date('2026-01-04T02:30:00Z')
  for (const format of ['csv','json']) assert.equal(auditFileName(format,date),'harbor-audit-2026-01-03.'+format)
})
