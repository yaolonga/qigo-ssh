import test from 'node:test'
import assert from 'node:assert/strict'
import {snapshotAge} from '../src/snapshotAge.ts'

const start = new Date(2026,0,7,0,0,0)
const after = ms=>snapshotAge(start,new Date(start.getTime()+ms))

test('同一时刻和不足一秒显示刚刚',()=>{
  assert.deepEqual(after(0),{label:'刚刚',freshness:'fresh'})
  assert.deepEqual(after(999),{label:'刚刚',freshness:'fresh'})
})

test('满一秒按整秒显示，不足一分钟仍新鲜',()=>{
  assert.deepEqual(after(1_000),{label:'1 秒前',freshness:'fresh'})
  assert.deepEqual(after(30_999),{label:'30 秒前',freshness:'fresh'})
  assert.deepEqual(after(59_999),{label:'59 秒前',freshness:'fresh'})
})

test('满一分钟转为一般，按整分钟舍去余秒',()=>{
  assert.deepEqual(after(60_000),{label:'1 分钟前',freshness:'normal'})
  assert.deepEqual(after(299_999),{label:'4 分钟前',freshness:'normal'})
})

test('恰好五分钟仍为一般，多一毫秒即陈旧，分级不依赖显示取整',()=>{
  assert.deepEqual(after(300_000),{label:'5 分钟前',freshness:'normal'})
  assert.deepEqual(after(300_001),{label:'5 分钟前',freshness:'stale'})
})

test('满一小时改用整小时，同一本机日期内一直显示时长',()=>{
  assert.deepEqual(after(3_599_999),{label:'59 分钟前',freshness:'stale'})
  assert.deepEqual(after(3_600_000),{label:'1 小时前',freshness:'stale'})
  assert.deepEqual(after(86_399_999),{label:'23 小时前',freshness:'stale'})
})

test('跨本机午夜一毫秒就显示上次日期，仍按实际时长分级',()=>{
  const time = new Date(2026,0,7,23,59,59,999)
  const now = new Date(2026,0,8)
  assert.deepEqual(snapshotAge(time,now),{label:'2026-01-07',freshness:'fresh'})
  assert.deepEqual(snapshotAge(new Date(2026,0,7,23,55),now),{label:'2026-01-07',freshness:'normal'})
  assert.deepEqual(snapshotAge(start,now),{label:'2026-01-07',freshness:'stale'})
})

test('跨月、跨年保留快照完整日期和闰日',()=>{
  const time = new Date(2024,1,29,23)
  for (const now of [new Date(2024,2,1),new Date(2025,1,28,23)]) {
    assert.deepEqual(snapshotAge(time,now),{label:'2024-02-29',freshness:'stale'})
  }
})

test('同月同日跨年也要显示日期',()=>{
  assert.deepEqual(snapshotAge(start,new Date(2027,0,7)),{label:'2026-01-07',freshness:'stale'})
})

test('本机时钟回拨到同日或前一日时钳制为零，不修改快照时间',()=>{
  const time = new Date(2026,0,7,12)
  const stamp = time.getTime()
  for (const now of [new Date(stamp-1),new Date(2026,0,6,12)]) {
    assert.deepEqual(snapshotAge(time,now),{label:'刚刚',freshness:'fresh'})
    assert.equal(time.getTime(),stamp)
  }
  assert.deepEqual(snapshotAge(time,new Date(stamp+60_000)),{label:'1 分钟前',freshness:'normal'})
})

test('快照时间或当前时间为非法 Date 时无法判定新鲜度',()=>{
  const invalid = new Date(NaN)
  assert.equal(snapshotAge(invalid,start),null)
  assert.equal(snapshotAge(start,invalid),null)
  assert.equal(snapshotAge(invalid,invalid),null)
})

function useNewYork(t) {
  const previous = process.env.TZ
  t.after(()=>{
    if (previous===undefined) delete process.env.TZ
    else process.env.TZ = previous
  })
  process.env.TZ = 'America/New_York'
}

test('纽约按本机年界切换日期，跨 UTC 午夜仍可能是同一天',t=>{
  useNewYork(t)
  const time = new Date('2026-12-31T23:59:30Z')
  assert.deepEqual(snapshotAge(time,new Date('2027-01-01T00:00:00Z')),{label:'30 秒前',freshness:'fresh'})
  const late = new Date('2027-01-01T04:59:30Z')
  assert.deepEqual(snapshotAge(late,new Date('2027-01-01T05:00:00Z')),{label:'2026-12-31',freshness:'fresh'})
})

test('纽约夏令时跳过或重复一小时，时长取真实毫秒差',t=>{
  useNewYork(t)
  for (const time of [new Date('2026-03-08T06:59:30Z'),new Date('2026-11-01T05:59:30Z')]) {
    const now = new Date(time.getTime()+60_000)
    assert.notEqual(time.getTimezoneOffset(),now.getTimezoneOffset())
    assert.deepEqual(snapshotAge(time,now),{label:'1 分钟前',freshness:'normal'})
  }
})
