import assert from 'node:assert/strict'
import test from 'node:test'
import {transferCsv,transferFileName,transferSummary,transferTotals} from '../src/transferExport.ts'
import {transferList} from '../src/transferList.ts'

const progress = (total,bytes,percent,speed=0)=>({total,bytes,percent,speed})
const base = {
  id:'task',sessionId:'demo-session',serverName:'演示站点',direction:'upload',name:'源.txt',destination:'目标.txt',
  phase:'waiting',reason:'',conflict:false,cancellable:true,retryable:false,progress:progress(100,0,0),
}
const rows = [
  {},
  {direction:'download',conflict:true,name:'同名.txt',destination:'同名.txt',progress:progress(70,0,0)},
  {phase:'running',name:'log.csv',destination:'log (1).csv',progress:progress(200,50,25,12)},
  {phase:'running',direction:'download',progress:progress(null,11,null,5)},
  {phase:'completed',direction:'download',name:'log.csv',destination:'log (2).csv',progress:progress(40,40,100)},
  {phase:'completed',progress:progress(0,0,100)},
  {phase:'failed',name:'log.csv',destination:'log.csv',reason:'模拟中断',progress:progress(60,30,50)},
  {phase:'cancelled',progress:progress(80,20,25)},
].map((row,i)=>({...base,...row,id:'task-'+i}))
const header = '方向,连接名,本地文件名,远程文件名,大小 (B),已传 (B),进度 (%),状态,速度 (B/s)\r\n'

test('完整队列按五种状态计数，同名冲突属于等待，导出保留等待选择',()=>{
  const {counts,matches} = transferList(rows,'','waiting','all')
  assert.deepEqual(transferSummary(counts),{
    all:{count:8,percent:100},waiting:{count:2,percent:25},running:{count:2,percent:25},
    completed:{count:2,percent:25},failed:{count:1,percent:13},cancelled:{count:1,percent:13},
  })
  assert.equal(transferCsv(matches),header+
    '上传,演示站点,源.txt,目标.txt,100,0,0,等待,0\r\n下载,演示站点,同名.txt,同名.txt,70,0,0,等待选择,0\r\n')
})

test('各状态占比独立四舍五入，分母是全部任务数，非零占比可能舍入为零',()=>{
  const summary = list=>transferSummary(transferList(list,'','all','all').counts)
  const thirds = summary(rows.slice(0,3))
  assert.equal(thirds.waiting.percent,67)
  assert.equal(thirds.running.percent,33)
  assert.deepEqual(summary([rows[7]]).cancelled,{count:1,percent:100})
  assert.deepEqual(summary([...Array(200).fill(base),rows[6]]).failed,{count:1,percent:0})
})

test('总量累加已知大小，已传包含未知大小、失败及已取消项的部分字节',()=>{
  assert.deepEqual(transferTotals(rows),{bytes:151n,knownTotal:550n,unknown:1})
  assert.deepEqual(transferTotals(rows.slice(-2)),{bytes:50n,knownTotal:140n,unknown:0})
  assert.deepEqual(transferTotals([rows[3]]),{bytes:11n,knownTotal:0n,unknown:1})
  assert.deepEqual(transferTotals([rows[5]]),{bytes:0n,knownTotal:0n,unknown:0})
})

test('单项安全整数累加超过 Number 精度时保留准确字节',()=>{
  const max = Number.MAX_SAFE_INTEGER
  const complete = size=>({...base,phase:'completed',progress:progress(size,size,100)})
  const amount = BigInt(max)+2n
  assert.deepEqual(transferTotals([complete(max),complete(2)]),{bytes:amount,knownTotal:amount,unknown:0})
})

test('搜索、状态、方向取交集，仅导出匹配行，零匹配不影响完整队列汇总',()=>{
  const full = transferSummary(transferList(rows,'','all','all').counts)
  const filtered = transferList(rows,' LOG ','running','upload')
  const none = transferList(rows,' LOG ','running','download')
  assert.deepEqual(transferSummary(filtered.counts),full)
  assert.deepEqual(transferSummary(none.counts),full)
  assert.equal(transferCsv(filtered.matches),header+'上传,演示站点,log.csv,log (1).csv,200,50,25,传输中,12\r\n')
  assert.equal(transferCsv(none.matches),header)
})

test('空队列没有除零或虚构数据，纯 CSV 函数仅返回表头',()=>{
  const {counts,matches} = transferList([],'','all','all')
  const zero = {count:0,percent:0}
  assert.deepEqual(transferSummary(counts),{all:zero,waiting:zero,running:zero,completed:zero,failed:zero,cancelled:zero})
  assert.deepEqual(transferTotals([]),{bytes:0n,knownTotal:0n,unknown:0})
  assert.equal(transferCsv(matches),header)
})

test('双向重命名映射到正确的本地和远程列，保留队列顺序且不写入快照',()=>{
  const before = structuredClone(rows)
  const {matches} = transferList(rows,'log','all','all')
  const upload = '上传,演示站点,log.csv,log (1).csv,200,50,25,传输中,12\r\n'
  const download = '下载,演示站点,log (2).csv,log.csv,40,40,100,已完成,0\r\n'
  const failed = '上传,演示站点,log.csv,log.csv,60,30,50,失败,0\r\n'
  assert.equal(transferCsv(Object.freeze(matches)),header+upload+download+failed)
  assert.equal(transferCsv(matches.toReversed()),header+failed+download+upload)
  transferTotals(rows)
  assert.deepEqual(rows,before)
})

test('未知大小和进度留空，已知零值、已取消进度及速度按原数值输出',()=>{
  assert.equal(transferCsv([rows[3],rows[5],rows[7]]),header+
    '下载,演示站点,目标.txt,源.txt,,11,,传输中,5\r\n'+
    '上传,演示站点,源.txt,目标.txt,0,0,100,已完成,0\r\n'+
    '上传,演示站点,源.txt,目标.txt,80,20,25,已取消,0\r\n')
})

test('仅输出九列，不附带内部标识、原因或其他字段',()=>{
  const row = {...base,reason:'不导出的说明',extra:'不导出的附加数据',progress:{...base.progress,extra:7}}
  assert.equal(transferCsv([row]),header+'上传,演示站点,源.txt,目标.txt,100,0,0,等待,0\r\n')
})

test('连接和文件名中的逗号、双引号、CR、LF、CRLF 依 CSV 规则转义',()=>{
  const row = {...base,serverName:'甲,"乙"',name:'多\r行\n文件',destination:'a\r\n"b".txt'}
  assert.equal(transferCsv([row]),header+'上传,"甲,""乙""","多\r行\n文件","a\r\n""b"".txt",100,0,0,等待,0\r\n')
})

test('半角及全角公式前缀、前导空白和不可见字符在 CSV 转义前受保护',()=>{
  for (const prefix of ['=','+','-','@','＝','＋','－','＠','   =','\u3000＋','\u200b-',' \uFEFF\u200D @','\u0001=']) {
    const text = prefix+'demo'
    const row = {...base,serverName:text,name:text+', "甲"',destination:text}
    assert.equal(transferCsv([row]),header+
      "上传,'"+text+",\"'"+text+", \"\"甲\"\"\",'"+text+",100,0,0,等待,0\r\n")
  }
})

test('前导制表符、回车和换行加保护前缀，正文中的运算符及普通前导空格不改写',()=>{
  const controls = {...base,serverName:'\t甲',name:' \r乙',destination:'\n丙'}
  const plain = {...base,serverName:' demo@local',name:'a+b=c',destination:'a-b.txt'}
  assert.equal(transferCsv([controls,plain]),header+
    "上传,'\t甲,\"' \r乙\",\"'\n丙\",100,0,0,等待,0\r\n上传, demo@local,a+b=c,a-b.txt,100,0,0,等待,0\r\n")
})

test('一批 1000 项全部导出，包含滚动区外的末项和长文件名',()=>{
  const batch = Array.from({length:1000},(_,i)=>({...base,id:'item-'+i,name:'demo-'+i}))
  const last = '长'.repeat(80)+'.txt'
  batch[999].destination = last
  assert.deepEqual(transferTotals(batch),{bytes:0n,knownTotal:100000n,unknown:0})
  const lines = transferCsv(batch).split('\r\n')
  assert.equal(lines.length,1002)
  assert.equal(lines[1000],'上传,演示站点,demo-999,'+last+',100,0,0,等待,0')
  assert.equal(lines[1001],'')
})

test('文件名取点击时本机日期，补零且跨年不误用 UTC',t=>{
  const previous = process.env.TZ
  t.after(()=>{
    if (previous===undefined) delete process.env.TZ
    else process.env.TZ = previous
  })
  process.env.TZ = 'America/New_York'
  assert.equal(transferFileName(new Date(2026,1,3)),'harbor-transfers-2026-02-03.csv')
  assert.equal(transferFileName(new Date('2027-01-01T04:59:59Z')),'harbor-transfers-2026-12-31.csv')
  assert.equal(transferFileName(new Date('2027-01-01T05:00:00Z')),'harbor-transfers-2027-01-01.csv')
})
