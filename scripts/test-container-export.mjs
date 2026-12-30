import assert from 'node:assert/strict'
import test from 'node:test'
import {containerCsv,containerFileName,containerSummary} from '../src/containerExport.ts'
import {containerList} from '../src/containerList.ts'

process.env.TZ = 'America/New_York'
const header = '短 ID,名称,镜像,状态,状态说明,创建时间,端口摘要\r\n'
const base = Object.freeze({
  id:'000abc123def',name:'demo',image:'demo.invalid/app:1',state:'running',group:'running',
  status:'Up 3 hours (unhealthy)',createdAt:'2026-12-28 10:30:00 +0530 IST',ports:'',
})
const rows = Object.freeze([
  ['created','other'],['running','running'],['exited','stopped'],['paused','other'],
  ['restarting','other'],['removing','other'],['dead','other'],
].map(([state,group],i)=>Object.freeze({...base,id:String(i).padStart(12,'0'),name:'demo-'+i,
  state,group,status:state==='running'?base.status:state})))

test('按快照分组统计七种 Docker 状态，健康检查异常仍属运行中',()=>{
  const expected = {running:['running'],stopped:['exited'],other:['created','paused','restarting','removing','dead']}
  for (const [group,states] of Object.entries(expected)) {
    const {matches,counts} = containerList(rows,'',group)
    assert.deepEqual(matches.map(row=>row.state),states)
    assert.deepEqual(containerSummary(counts),{
      all:{count:7,percent:100},running:{count:1,percent:14},
      stopped:{count:1,percent:14},other:{count:5,percent:71},
    })
  }
})

test('每组独立四舍五入，恰好半个百分点向上取整，零计数不补差',()=>{
  assert.deepEqual(containerSummary({all:8,running:1,stopped:3,other:4}),{
    all:{count:8,percent:100},running:{count:1,percent:13},
    stopped:{count:3,percent:38},other:{count:4,percent:50},
  })
  assert.deepEqual(containerSummary({all:3,running:1,stopped:2,other:0}),{
    all:{count:3,percent:100},running:{count:1,percent:33},
    stopped:{count:2,percent:67},other:{count:0,percent:0},
  })
})

test('搜索和状态筛选只缩小导出范围，汇总始终基于全部容器',()=>{
  const full = containerSummary(containerList(rows,'','all').counts)
  const {counts,matches} = containerList(rows,'  DEMO-3 ','other')
  assert.deepEqual(containerSummary(counts),full)
  assert.deepEqual(matches,[rows[3]])
  assert.equal(containerCsv(matches),header+
    '000000000003,demo-3,demo.invalid/app:1,paused,paused,2026-12-28 10:30:00 +0530 IST,\r\n')
  const none = containerList(rows,'demo-3','running')
  assert.deepEqual(containerSummary(none.counts),full)
  assert.equal(containerCsv(none.matches),header)
})

test('空快照计数与占比全为零，CSV 仅有表头',()=>{
  const {counts,matches} = containerList([],'','all')
  const zero = {count:0,percent:0}
  assert.deepEqual(containerSummary(counts),{all:zero,running:zero,stopped:zero,other:zero})
  assert.equal(containerCsv(matches),header)
})

test('导出沿用运行优先、名称和短 ID 顺序，不重新排序或修改入参',()=>{
  const snapshot = Object.freeze([
    {...rows[2],name:'alpha'}, {...rows[3],name:'Bravo'}, {...base,name:'Zeta'},
    {...rows[1],name:'zeta'}, {...rows[0],name:'skip',image:'demo.invalid/omit:2'},
  ])
  const {matches} = containerList(snapshot,'app:1','all')
  const csv = containerCsv(Object.freeze(matches))
  assert.deepEqual(csv.split('\r\n').slice(1,-1).map(line=>line.split(',')[0]),
    ['000000000001','000abc123def','000000000002','000000000003'])
  assert.equal(containerCsv(matches.toReversed()),header+csv.split('\r\n').slice(1,-1).reverse().join('\r\n')+'\r\n')
})

test('仅输出七列，保留短 ID 前导零、原始状态、创建时区和空端口',()=>{
  const row = Object.freeze({...base,extra:'omit',sessionId:'example-session'})
  assert.equal(containerCsv([row]),header+
    '000abc123def,demo,demo.invalid/app:1,running,Up 3 hours (unhealthy),2026-12-28 10:30:00 +0530 IST,\r\n')
})

test('CSV 转义逗号、双引号、CR、LF 与多行字段，保留中文和 IPv4、IPv6 端口映射',()=>{
  const row = {...base,name:'"甲",乙',image:'demo.invalid/a-b@sha256:abc',
    status:'甲\r乙\n丙\r\n"丁",戊=1+2',ports:'127.0.0.1:8080->80/tcp, [::1]:8443->443/tcp'}
  assert.equal(containerCsv([row]),header+
    '000abc123def,"""甲"",乙",demo.invalid/a-b@sha256:abc,running,"甲\r乙\n丙\r\n""丁"",戊=1+2",'+
    '2026-12-28 10:30:00 +0530 IST,"127.0.0.1:8080->80/tcp, [::1]:8443->443/tcp"\r\n')
})

test('先防公式再转义，覆盖空白、不可见格式字符和全角公式前缀',()=>{
  for (const prefix of ['=','+','-','@','＝','＋','－','＠','  =','\u3000+','\u200b-',' \uFEFF\u200D @']) {
    const text = prefix+'demo'
    const row = {...base,name:text,image:text+', "甲"'}
    assert.equal(containerCsv([row]),header+
      `000abc123def,'${text},"'${text}, ""甲""",running,Up 3 hours (unhealthy),2026-12-28 10:30:00 +0530 IST,\r\n`)
  }
})

test('七个单元格均防公式，保护开头的制表符、回车和换行',()=>{
  const row = {...base,id:'=id',name:'\tname',image:'+image',state:'@state',status:'\rstatus',
    createdAt:'-date',ports:'\nports'}
  assert.equal(containerCsv([row]),header+"'=id,'\tname,'+image,'@state,\"'\rstatus\",'-date,\"'\nports\"\r\n")
})

test('2,048 行完整导出，少数分组取整为 0% 仍保留计数，长字段不截断',()=>{
  const snapshot = Array.from({length:2048},(_,i)=>({...base,id:i.toString(16).padStart(12,'0')}))
  const last = {...rows[2],id:'ffffffffffff',name:'x'.repeat(255),image:'y'.repeat(512),
    status:'停'.repeat(85),ports:'p'.repeat(2048)}
  snapshot[2047] = last
  const {counts,matches} = containerList(snapshot,'','all')
  assert.deepEqual(containerSummary(counts).stopped,{count:1,percent:0})
  const lines = containerCsv(matches).split('\r\n')
  assert.equal(lines.length,2050)
  assert.equal(lines[2048],[last.id,last.name,last.image,'exited',last.status,last.createdAt,last.ports].join(','))
  assert.equal(lines[2049],'')
})

test('文件名使用点击时本地日期，月日补零，跨年不误用 UTC',()=>{
  assert.equal(containerFileName(new Date(2026,0,3,0,1)),'harbor-containers-2026-01-03.csv')
  assert.equal(containerFileName(new Date('2027-01-01T04:59:00Z')),'harbor-containers-2026-12-31.csv')
  assert.equal(containerFileName(new Date('2027-01-01T05:00:00Z')),'harbor-containers-2027-01-01.csv')
})
