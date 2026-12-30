import assert from 'node:assert/strict'
import test from 'node:test'
import {summarizeTransfers} from '../src/transferSummary.ts'
import {transferCsv,transferSummary,transferTotals} from '../src/transferExport.ts'
import {transferList} from '../src/transferList.ts'
import {sortTransfers,transferColumns} from '../src/transferSort.ts'

function task(direction,phase,total,bytes,extra={}) {
  const id = direction+'-'+phase
  const percent = phase==='completed' ? 100 : total===null ? null : total ? Math.min(99,Math.floor(bytes*100/total)) : 0
  return {
    id,sessionId:'demo',serverName:'模拟连接',name:id+'.txt',destination:id+'.txt',
    direction,phase,conflict:false,reason:'',cancellable:phase==='running'||phase==='waiting',
    retryable:phase==='failed',progress:{total,bytes,percent,speed:0},...extra,
  }
}

const rows = [
  task('upload','waiting',100,0),
  task('upload','running',200,120),
  task('upload','completed',0,0),
  task('upload','failed',100,40,{name:'report.csv'}),
  task('upload','cancelled',null,13),
  task('download','waiting',null,0,{conflict:true}),
  task('download','running',null,70),
  task('download','completed',300,300),
  task('download','failed',0,0,{serverName:'Report'}),
  task('download','cancelled',100,50),
]

function amounts({count,bytes,knownTotal,unknown,creditedBytes}) {
  return [count,bytes,knownTotal,unknown,creditedBytes]
}
function rates({taskPercent,bytePercent,failedPercent,cancelledPercent}) {
  return [taskPercent,bytePercent,failedPercent,cancelledPercent]
}

test('空队列保留两个方向和五种状态，任务占比为零，字节完成率无分母',()=>{
  const empty = summarizeTransfers([])
  assert.deepEqual(Object.keys(empty),['all','upload','download'])
  for (const group of Object.values(empty)) {
    assert.deepEqual(Object.keys(group.phases),['waiting','running','completed','failed','cancelled'])
    for (const part of [group,...Object.values(group.phases)]) {
      assert.deepEqual(amounts(part),[0,0n,0n,0,0n])
    }
    assert.deepEqual(rates(group),[0,null,0,0])
  }
})

test('方向与状态的十种组合分别累计，方向合计与全部匹配任务一致',()=>{
  const {all,upload,download} = summarizeTransfers(rows)
  assert.deepEqual(amounts(all),[10,593n,800n,3,510n])
  assert.deepEqual(amounts(upload),[5,173n,400n,1,160n])
  assert.deepEqual(amounts(download),[5,420n,400n,2,350n])
  assert.deepEqual(rates(all),[20,63,20,20])
  assert.deepEqual(rates(upload),[20,40,20,20])
  assert.deepEqual(rates(download),[20,87,20,20])
  for (const {direction,phase,progress:{bytes,total}} of rows) {
    const cell = (direction==='upload' ? upload : download).phases[phase]
    assert.deepEqual(amounts(cell),[1,BigInt(bytes),BigInt(total??0),Number(total===null),total===null?0n:BigInt(bytes)])
    assert.equal(all.phases[phase].count,2)
  }
})

test('同一方向同一状态跨连接同名文件分别累计，已知零长度不算未知',()=>{
  const {upload,download} = summarizeTransfers([
    task('upload','failed',10,9),
    task('upload','failed',0,0,{id:'empty',sessionId:'demo-2'}),
    task('upload','failed',null,12,{id:'unknown',sessionId:'demo-3'}),
  ])
  assert.deepEqual(amounts(upload.phases.failed),[3,21n,10n,1,9n])
  assert.deepEqual(rates(upload),[0,90,100,0])
  assert.deepEqual(rates(download),[0,null,0,0])
})

test('冲突优先于阶段归入等待，筛选口径和 CSV 等待选择保持一致',()=>{
  const conflict = task('download','running',90,0,{conflict:true})
  const {matches,counts} = transferList([conflict],'','waiting','download')
  const {all,download} = summarizeTransfers(matches)
  assert.equal(all.phases.waiting.count,counts.waiting)
  assert.equal(download.phases.running.count,0)
  assert.deepEqual(amounts(download.phases.waiting),[1,0n,90n,0,0n])
  assert.match(transferCsv(matches),/,等待选择,0\r\n$/)
})

test('按字节加权而非平均进度，最后一个字节传完不代表提交成功',()=>{
  const completed = task('upload','completed',1,1)
  const waiting = task('download','waiting',99,0)
  assert.deepEqual(rates(summarizeTransfers([completed,waiting]).all),[50,1,0,0])
  const committing = task('download','running',99,99)
  assert.equal(committing.progress.percent,99)
  assert.deepEqual(rates(summarizeTransfers([completed,committing]).all),[50,100,0,0])
  assert.deepEqual(rates(summarizeTransfers([completed,{...committing,phase:'completed'}]).all),[100,100,0,0])
})

test('已知大小均为零时任务仍可完成，字节完成率保持不可计算',()=>{
  for (const phase of ['waiting','running','completed']) {
    const {all} = summarizeTransfers([task('upload',phase,0,0)])
    assert.deepEqual(amounts(all),[1,0n,0n,0,0n])
    assert.deepEqual(rates(all),[phase==='completed'?100:0,null,0,0])
  }
  assert.equal(summarizeTransfers([task('upload','waiting',1,0)]).all.bytePercent,0)
})

test('全部未知时保留已传量与状态，部分未知时字节完成率只计已知项',()=>{
  const unknown = [task('upload','running',null,500),task('download','cancelled',null,75)]
  const {all} = summarizeTransfers(unknown)
  assert.deepEqual(amounts(all),[2,575n,0n,2,0n])
  assert.deepEqual(rates(all),[0,null,0,50])
  const mixed = summarizeTransfers([...unknown,task('download','running',100,8)])
  assert.deepEqual(amounts(mixed.all),[3,583n,100n,2,8n])
  assert.deepEqual(rates(mixed.all),[0,8,0,33])
  assert.equal(mixed.upload.bytePercent,null)
  assert.equal(mixed.download.bytePercent,8)
})

test('失败与已取消部分字节都保留，任务占比分开计算',()=>{
  const {all,upload,download} = summarizeTransfers([
    task('upload','failed',100,80),task('download','cancelled',300,40),
  ])
  assert.deepEqual(rates(all),[0,30,50,50])
  assert.deepEqual(rates(upload),[0,80,100,0])
  assert.deepEqual(rates(download),[0,13,0,100])
})

test('任务百分比独立四舍五入，与原有计数按钮的舍入规则一致',()=>{
  for (const n of [3,8,200,201]) {
    const batch = [rows[2],rows[3],rows[4],...Array(n-3).fill(rows[0])]
    const {all} = summarizeTransfers(batch)
    const before = transferSummary(transferList(batch,'','all','all').counts)
    const expected = Math.round(100/n)
    assert.deepEqual([all.taskPercent,all.failedPercent,all.cancelledPercent],[expected,expected,expected])
    assert.equal(all.failedPercent,before.failed.percent)
  }
})

test('单项超出估值的部分计入已传，不抵扣其他任务剩余量',()=>{
  const {all} = summarizeTransfers([
    task('upload','running',10,500),task('upload','failed',0,7),task('download','waiting',90,0),
  ])
  assert.deepEqual(amounts(all),[3,507n,100n,0,10n])
  assert.equal(all.bytePercent,10)
  assert.equal(summarizeTransfers([task('download','running',10,11)]).all.bytePercent,100)
})

test('累计超过安全整数仍保留最后一个字节，未传完不进位到 100%',()=>{
  const large = [task('upload','completed',2**52,2**52),task('download','completed',2**52,2**52)]
  const pending = summarizeTransfers([...large,task('upload','waiting',1,0)]).all
  assert.equal(pending.knownTotal,2n**53n+1n)
  assert.equal(pending.bytePercent,99)
  const done = summarizeTransfers([...large,task('upload','completed',1,1)]).all
  assert.equal(done.bytes,2n**53n+1n)
  assert.equal(done.bytePercent,100)
})

test('异常大小作为未知，非法已传量按零计，忽略进度条值和速度',()=>{
  for (const invalid of [undefined,null,-1,1.5,Infinity,-Infinity,NaN,'12']) {
    const a = {...rows[1],progress:{bytes:8,total:invalid,percent:100,speed:1000}}
    const b = {...rows[6],progress:{bytes:invalid,total:10,percent:100,speed:1000}}
    const {all} = summarizeTransfers([a,b])
    assert.deepEqual(amounts(all),[2,8n,10n,1,0n])
    assert.deepEqual(rates(all),[0,0,0,0])
  }
})

test('关键词、状态、方向取交集，排序不改统计与导出行序，隐藏冲突不计入匹配项',()=>{
  const renamed = task('upload','failed',200,60,{id:'renamed',name:'a.txt',destination:'Report (1).txt'})
  const input = [...rows,renamed,task('upload','completed',40,40,{id:'hidden',serverName:'Report'})]
  const {matches,hiddenConflicts,counts} = transferList(input,'  rEpOrT ','failed','upload')
  assert.deepEqual(matches,[rows[3],renamed])
  assert.equal(hiddenConflicts,1)
  assert.equal(counts.failed,3)
  const expected = summarizeTransfers(matches)
  assert.deepEqual(amounts(expected.all),[2,100n,300n,0,100n])
  assert.deepEqual(rates(expected.all),[0,33,100,0])
  assert.equal(expected.download.count,0)
  for (const column of Object.keys(transferColumns)) for (const descending of [false,true]) {
    const sorted = Object.freeze(sortTransfers(matches,{column,descending}))
    const csv = transferCsv(sorted)
    assert.deepEqual(summarizeTransfers(sorted),expected)
    assert.equal(transferCsv(sorted),csv)
  }
})

test('零匹配不显示隐藏任务的数据，完整队列计数和字节保持原值',()=>{
  const original = transferTotals(rows)
  const {matches,counts} = transferList(rows,'missing','running','download')
  assert.deepEqual(summarizeTransfers(matches),summarizeTransfers([]))
  assert.equal(counts.all,10)
  assert.equal(transferSummary(counts).completed.percent,20)
  assert.deepEqual(transferTotals(rows),original)
})

test('刷新后只用当前快照，大小补齐、取消、重试及清除不残留旧数据',()=>{
  const first = summarizeTransfers([rows[6]])
  const resolved = task('download','running',100,70)
  assert.equal(summarizeTransfers([resolved]).all.bytePercent,70)
  const cancelled = {...resolved,phase:'cancelled'}
  assert.equal(summarizeTransfers([cancelled]).all.cancelledPercent,100)
  assert.equal(summarizeTransfers([rows[3]]).all.failedPercent,100)
  assert.deepEqual(rates(summarizeTransfers([task('upload','waiting',100,0,{id:'retry'})]).all),[0,0,0,0])
  assert.equal(summarizeTransfers([]).all.count,0)
  assert.deepEqual(amounts(first.all),[1,70n,0n,1,0n])
})

test('两千项冻结快照含多批同名文件，正反序一致，不改输入或保留任务详情',()=>{
  const batch = Object.freeze(Array.from({length:2000},(_,i)=>{
    const row = rows[i%rows.length]
    return Object.freeze({...row,id:'item-'+i,progress:Object.freeze({...row.progress})})
  }))
  const result = summarizeTransfers(batch)
  assert.deepEqual(result,summarizeTransfers(batch.toReversed()))
  assert.deepEqual(amounts(result.all),[2000,118600n,160000n,600,102000n])
  assert.equal(result.upload.phases.cancelled.unknown,200)
  assert.equal(result.download.phases.running.bytes,14000n)
  assert.doesNotMatch(JSON.stringify(result,(_,v)=>typeof v==='bigint'?String(v):v),/item-|模拟连接|report\.csv/)
})
