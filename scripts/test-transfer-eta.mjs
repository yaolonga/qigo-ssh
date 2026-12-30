import assert from 'node:assert/strict'
import test from 'node:test'
import {formatEta,queueEta,smoothTransferSpeeds,transferEta} from '../src/transferEta.ts'
import {transferCsv} from '../src/transferExport.ts'
import {transferList} from '../src/transferList.ts'
import {sortTransfers} from '../src/transferSort.ts'

const progress = (total,bytes,speed,percent=null)=>({total,bytes,speed,percent})
const task = (id,phase,p,conflict=false)=>({
  id,phase,progress:p,conflict,serverName:'演示连接',name:id,destination:id,direction:'upload',
})
const running = (id,speed)=>task(id,'running',progress(1000,100,speed,10))
const snapshot = (rows,speed)=>({rows,progress:progress(null,0,speed)})
const invalidSpeeds = [0,-1,NaN,Infinity,-Infinity,null,undefined,'20']

test('按剩余字节除以 B/s 向上取整，不从百分比反推',()=>{
  assert.equal(transferEta(progress(100,40,20,60)),3)
  assert.equal(transferEta(progress(100,39,20)),4)
  assert.equal(transferEta(progress(100,99,200,99)),1)
  assert.equal(transferEta(progress(100,99,0.25)),4)
  assert.equal(transferEta(progress(100,95,2),2.5),2)
})

test('未知大小和异常字节数无法估算，不把字符串或空值转成数字',()=>{
  for (const value of [null,undefined,-1,1.2,NaN,Infinity,-Infinity,'20']) {
    assert.equal(transferEta(progress(value,1,3,1)),null)
    assert.equal(transferEta(progress(30,value,3,1)),null)
  }
})

test('还有字节待传时，零速、非有限、负值和非数值速度均不可用',()=>{
  for (const speed of invalidSpeeds) assert.equal(transferEta(progress(100,20,speed)),null)
  assert.equal(transferEta(progress(100,20,10),0),null)
})

test('已完成、零字节、等于或超过预估大小时，单项剩余为零',()=>{
  assert.equal(transferEta(progress(null,20,0,100)),0)
  assert.equal(transferEta(progress(0,0,0,0)),0)
  assert.equal(transferEta(progress(20,20,0,99)),0)
  assert.equal(transferEta(progress(20,21,3,99)),0)
})

test('中文时长按秒、分、小时进位，省略中间零值',()=>{
  for (const [seconds,text] of [
    [0,'0 秒'],[0.01,'1 秒'],[59,'59 秒'],[59.1,'1 分'],[60,'1 分'],[61,'1 分 1 秒'],
    [3599,'59 分 59 秒'],[3600,'1 小时'],[3601,'1 小时 1 秒'],[3660,'1 小时 1 分'],
    [3661,'1 小时 1 分 1 秒'],[3599999,'999 小时 59 分 59 秒'],
  ]) assert.equal(formatEta(seconds),text)
})

test('非法时长和溢出的商用占位符，超长时长限制文本宽度',()=>{
  for (const value of [null,undefined,NaN,Infinity,-Infinity,-1,'60']) assert.equal(formatEta(value),'—')
  assert.equal(transferEta(progress(1,0,Number.MIN_VALUE)),null)
  assert.equal(transferEta(progress(Number.MAX_VALUE,0,Number.MAX_VALUE)),1)
  for (const value of [3600000,2**64,Number.MAX_VALUE]) {
    assert.equal(formatEta(transferEta(progress(value,0,1))),'≥1000 小时')
  }
})

test('队列合并多连接剩余字节后只取整一次，包含等待和同名冲突',()=>{
  const rows = [
    task('a','running',progress(100,99,3,99)),
    task('b','running',progress(20,19,7,95)),
    task('c','waiting',progress(9,2,0)),
    task('d','waiting',progress(11,0,0),true),
  ]
  assert.equal(queueEta(rows,10),2)
  assert.equal(queueEta(rows,9),3)
  assert.equal(queueEta(rows.toReversed(),10),2)
})

test('已完成、失败和取消项不会增加剩余时间，也不因其大小未知阻断估算',()=>{
  const ended = [
    task('a','completed',progress(100,100,0,100)),
    task('b','failed',progress(null,1,0)),
    task('c','cancelled',progress(900,100,0)),
  ]
  assert.equal(queueEta(ended,20),null)
  assert.equal(queueEta([],20),null)
  assert.equal(queueEta([...ended,running('d',20)],20),45)
})

test('任一待传任务大小未知或字节数无效时，队列不报局部估计',()=>{
  for (const phase of ['running','waiting']) {
    for (const p of [progress(null,1,0),progress(NaN,0,0),progress(2,-1,0)]) {
      assert.equal(queueEta([running('a',10),task('b',phase,p)],10),null)
    }
  }
})

test('队列无有效总速度时不估算，剩余字节按每行分别截到零',()=>{
  for (const speed of invalidSpeeds) assert.equal(queueEta([running('a',10)],speed),null)
  assert.equal(queueEta([task('a','waiting',progress(10,0,0),true)],0),null)
  const full = task('b','running',progress(10,40,10,99))
  assert.equal(queueEta([full],0),null)
  assert.equal(queueEta([full],10),0)
  assert.equal(queueEta([full,task('c','waiting',progress(5,0,0))],10),1)
})

test('队列合计超过安全整数后仍保留跨秒的最后一个字节',()=>{
  const rows = [
    task('a','running',progress(2**52,0,2**52)),
    task('b','waiting',progress(2**52,0,0)),
  ]
  assert.equal(queueEta(rows,2**52),2)
  assert.equal(queueEta([...rows,task('c','waiting',progress(1,0,0))],2**52),3)
  const huge = task('huge','running',progress(Number.MAX_VALUE,0,Number.MAX_VALUE))
  assert.equal(queueEta([huge,task('more','waiting',huge.progress)],Number.MAX_VALUE),2)
})

test('首帧直接取速度，后续帧按四分之一新样本平滑，保留小数供估算',()=>{
  const first = smoothTransferSpeeds(snapshot([running('a',100)],100))
  const second = smoothTransferSpeeds(snapshot([running('a',300)],300),first)
  const next = snapshot([running('a',101)],101)
  const third = smoothTransferSpeeds(next,second)
  assert.equal(first.running.get('a'),100)
  assert.equal(second.running.get('a'),150)
  assert.equal(third.running.get('a'),137.75)
  assert.equal(third.queue,137.75)
  assert.equal(transferEta(next.rows[0].progress,third.running.get('a')),7)
  assert.equal(queueEta(next.rows,third.queue),7)
})

test('平滑按 ID 跨帧匹配，换序、并发加入与结束都不串速',()=>{
  const first = smoothTransferSpeeds(snapshot([running('a',100),running('b',400)],500))
  const second = smoothTransferSpeeds(snapshot([running('b',200),running('a',300),running('c',10)],510),first)
  assert.deepEqual([...second.running],[['b',350],['a',150],['c',10]])
  assert.equal(second.queue,510)
  const third = smoothTransferSpeeds(snapshot([running('a',250)],250),second)
  assert.deepEqual([...third.running],[['a',175]])
  assert.equal(third.queue,175)
})

test('停速与异常值立即清除原速度，恢复时重新采样',()=>{
  const first = smoothTransferSpeeds(snapshot([running('a',100)],100))
  for (const speed of invalidSpeeds) {
    const stopped = smoothTransferSpeeds(snapshot([running('a',speed)],speed),first)
    assert.equal(stopped.running.size,0)
    assert.equal(stopped.queue,0)
    const resumed = smoothTransferSpeeds(snapshot([running('a',200)],200),stopped)
    assert.equal(resumed.running.get('a'),200)
    assert.equal(resumed.queue,200)
  }
})

test('等待、结束和重试不复用旧速度，总速度缺失或饱和时尊重快照',()=>{
  const first = smoothTransferSpeeds(snapshot([running('old',100)],100))
  for (const phase of ['waiting','failed','cancelled','completed']) {
    const idle = smoothTransferSpeeds(snapshot([task('old',phase,progress(100,50,100))],0),first)
    assert.equal(idle.running.size,0)
    assert.equal(idle.queue,0)
  }
  const retry = smoothTransferSpeeds(snapshot([running('new',200)],200),first)
  assert.deepEqual([...retry.running],[['new',200]])
  assert.equal(smoothTransferSpeeds(snapshot([running('old',200)],0),first).queue,0)
  assert.equal(smoothTransferSpeeds(snapshot([running('old',200)],190),first).queue,190)
})

test('并行速度相加溢出时禁用无效总速，后续平滑仍溢出时回退到有效总速',()=>{
  const max = Number.MAX_VALUE
  const first = smoothTransferSpeeds(snapshot([running('a',max),running('b',max)],Infinity))
  assert.equal(first.queue,0)
  const next = snapshot([running('a',1),running('b',1)],2)
  const speeds = smoothTransferSpeeds(next,first)
  assert.equal(speeds.queue,2)
  assert.equal(queueEta(next.rows,speeds.queue),900)
})

test('一千项队列仅保留当前活动任务的样本，首项完成后下一项独立计速',()=>{
  const rows = Array.from({length:1000},(_,i)=>task(String(i),'waiting',progress(100,0,0,0)))
  rows[0] = task('0','running',progress(100,50,50,50))
  const first = smoothTransferSpeeds(snapshot(rows,50))
  assert.equal(queueEta(rows,first.queue),1999)
  rows[0] = task('0','completed',progress(100,100,0,100))
  rows[1] = task('1','running',progress(100,0,100,0))
  const second = smoothTransferSpeeds(snapshot(rows,100),first)
  assert.deepEqual([...first.running],[['0',50]])
  assert.deepEqual([...second.running],[['1',100]])
  assert.equal(queueEta(rows,second.queue),999)
})

test('隐藏等待项仍计入队列，平滑和估算不改变快照、排序或九列 CSV 原速度',()=>{
  const rows = [running('b',300),task('hidden','waiting',progress(900,0,0),true)]
  const next = snapshot(rows,300)
  const before = structuredClone(next)
  const speeds = smoothTransferSpeeds(next,smoothTransferSpeeds(snapshot([running('b',100)],100)))
  const {matches,hiddenConflicts} = transferList(rows,'','running','all')
  assert.equal(hiddenConflicts,1)
  assert.equal(transferEta(matches[0].progress,speeds.running.get('b')),6)
  assert.equal(queueEta(rows,speeds.queue),12)
  const csv = transferCsv(sortTransfers(matches,{column:'percent',descending:true}))
  assert.equal(csv,'方向,连接名,本地文件名,远程文件名,大小 (B),已传 (B),进度 (%),状态,速度 (B/s)\r\n'+
    '上传,演示连接,b,b,1000,100,10,传输中,300\r\n')
  assert.deepEqual(next,before)
})
