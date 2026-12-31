import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { snapshotAge } from '../src/snapshotAge.ts'

// Match Vite's resolution of the extensionless import under Node type stripping.
register('data:text/javascript,'+encodeURIComponent(`
  export function resolve(id,ctx,next) {
    return next(id==='./snapshotAge' ? id+'.ts' : id,ctx)
  }
`))
const {snapshotSummary,snapshotSummaryText} = await import('../src/snapshotSummary.ts')

const now = new Date(2026,11,30,12)
const ago = ms=>new Date(now.getTime()-ms)
const block = (count=1,ms=0,flags={})=>Object.freeze({count,time:ago(ms),...flags})
const commands = ['list_services','list_processes','list_containers','list_ports','list_filesystems','list_interfaces']
const labels = ['系统服务','进程状态','容器','端口','磁盘','网络']
const every = value=>Object.fromEntries(commands.map(command=>[command,value]))
const read = blocks=>snapshotSummary(Object.freeze(blocks),now)
const text = blocks=>snapshotSummaryText(read(blocks))

test('从未查询时六区块全部缺失，不推断异常或新鲜度',()=>{
  const result = read({})
  assert.deepEqual(result.sections.map(s=>s.command),commands)
  assert.deepEqual(result.missing,labels)
  assert.deepEqual(result.issues,[])
  assert.deepEqual([result.received,result.total,result.withData,result.empty],[0,6,0,0])
  assert.deepEqual(result.freshness,{fresh:0,normal:0,stale:0,unknown:0})
  assert.ok(result.sections.every(s=>s.count===undefined && s.grade===null && s.detail==='未读取'))
})

test('六次成功空返回有时间、有覆盖，零条不误报为缺失',()=>{
  const result = read(every(block(0)))
  assert.deepEqual([result.received,result.withData,result.empty],[6,0,6])
  assert.deepEqual(result.missing,[])
  assert.deepEqual(result.issues,[])
  assert.equal(result.freshness.fresh,6)
  assert.ok(result.sections.every(s=>s.count===0 && s.detail==='0 条 · 新鲜（刚刚）'))
})

test('部分缺失按面板顺序统计，忽略日志、主机采样和无关命令',()=>{
  const result = read({
    list_interfaces:block(128),list_filesystems:block(0),list_processes:block(2048),
    journal:block(5),metric_history:block(10),other:block(1,600_000),
  })
  assert.deepEqual(result.missing,['系统服务','容器','端口'])
  assert.deepEqual(result.sections.map(s=>s.count),[undefined,2048,undefined,undefined,0,128])
  assert.deepEqual([result.received,result.withData,result.empty],[3,2,1])
  assert.deepEqual(result.issues,[])
})

test('六区块未读、空、非空和陈旧的 4096 种组合均满足覆盖与分级计数',()=>{
  const states = [undefined,block(0),block(3,60_000),block(1,300_001)]
  for (let i=0;i<4**commands.length;i++) {
    const choices = Array.from(i.toString(4).padStart(commands.length,'0'),Number)
    const input = Object.fromEntries(commands.map((command,j)=>[command,states[choices[j]]]))
    const result = read(input)
    const names = index=>labels.filter((_,j)=>choices[j]===index)
    assert.deepEqual(result.missing,names(0))
    assert.deepEqual(result.issues,names(3).map(name=>name+'（陈旧）'))
    assert.equal(result.received,6-names(0).length)
    assert.equal(result.empty,names(1).length)
    assert.equal(result.withData,names(2).length+names(3).length)
    assert.deepEqual(result.freshness,{fresh:names(1).length,normal:names(2).length,stale:names(3).length,unknown:0})
  }
})

test('首次读取中、读取失败与从未读取分别显示，只有失败进入异常清单',()=>{
  const result = read({list_services:{busy:true},list_processes:{failed:true}})
  assert.deepEqual(result.sections.slice(0,3).map(s=>s.detail),['正在读取','读取失败','未读取'])
  assert.deepEqual(result.missing,labels)
  assert.deepEqual(result.issues,['进程状态（读取失败）'])
  assert.equal(result.received,0)
})

test('59,999、60,000、300,000、300,001 毫秒逐区块复用原分级和时长',()=>{
  const elapsed = [999,59_999,60_000,299_999,300_000,300_001]
  const result = read(Object.fromEntries(commands.map((command,i)=>[command,block(1,elapsed[i])])))
  assert.deepEqual(result.freshness,{fresh:2,normal:3,stale:1,unknown:0})
  assert.deepEqual(result.issues,['网络（陈旧）'])
  result.sections.forEach(({grade,detail},i)=>{
    const age = snapshotAge(ago(elapsed[i]),now)
    assert.equal(grade,age.freshness)
    assert.ok(detail.endsWith('（'+age.label+'）'))
  })
})

test('刷新进行中仍统计上次数据，已陈旧的成功空列表也要提示',()=>{
  const result = read({list_containers:block(0,300_001,{busy:true}),list_ports:block(9,300_000,{busy:true})})
  assert.deepEqual(result.issues,['容器（陈旧）'])
  assert.equal(result.sections[2].detail,'0 条 · 陈旧（5 分钟前） · 正在刷新')
  assert.equal(result.sections[3].detail,'9 条 · 一般（5 分钟前） · 正在刷新')
  assert.deepEqual([result.received,result.withData,result.empty],[2,1,1])
})

test('刷新失败保留旧条数与年龄，失败及陈旧同一区块只列一次',()=>{
  const result = read({list_ports:block(3,0,{failed:true}),list_services:block(8,3_600_000,{failed:true})})
  assert.deepEqual(result.issues,['系统服务（刷新失败、陈旧）','端口（刷新失败）'])
  assert.equal(result.sections[0].detail,'8 条 · 陈旧（1 小时前） · 刷新失败，保留上次结果')
  assert.deepEqual(result.missing,['进程状态','容器','磁盘','网络'])
  assert.equal(result.withData,2)
})

test('缺少时间和非法时间保留结果，均归时间未知',()=>{
  const result = read({list_processes:{count:0},list_interfaces:{count:1,time:new Date(NaN),failed:true}})
  assert.deepEqual(result.issues,['进程状态（时间未知）','网络（刷新失败、时间未知）'])
  assert.deepEqual(result.freshness,{fresh:0,normal:0,stale:0,unknown:2})
  assert.equal(result.sections[1].detail,'0 条 · 时间未知')
  assert.doesNotMatch(snapshotSummaryText(result),/NaN|Invalid|undefined|null/)
})

test('当前时间无效时已取得的区块全归未知，不虚构时间或缺失',()=>{
  const result = snapshotSummary(every(block()),new Date(NaN))
  assert.equal(result.freshness.unknown,6)
  assert.ok(snapshotSummaryText(result).includes('汇总时间：未知\n'))
  assert.deepEqual(result.issues,labels.map(name=>name+'（时间未知）'))
  assert.deepEqual(result.missing,[])
})

test('跨年按本地日期显示，跨日回拨仍按零时长',()=>{
  const midnight = new Date(2027,0,1)
  const prior = new Date(midnight.getTime()-1)
  const first = snapshotSummary({list_services:{count:2,time:prior}},midnight)
  const second = snapshotSummary({list_services:{count:2,time:midnight}},prior)
  assert.equal(first.sections[0].detail,'2 条 · 新鲜（2026-12-31）')
  assert.equal(second.sections[0].detail,'2 条 · 新鲜（刚刚）')
})

test('重算不修改输入，跨过五分钟会更新，成功重试清除旧异常',()=>{
  const blocks = Object.freeze({list_filesystems:block(90,300_000,{failed:true})})
  const before = read(blocks)
  const after = snapshotSummary(blocks,ago(-1))
  assert.deepEqual(before.issues,['磁盘（刷新失败）'])
  assert.deepEqual(after.issues,['磁盘（刷新失败、陈旧）'])
  assert.deepEqual(read(blocks),before)
  assert.equal(blocks.list_filesystems.time.getTime(),now.getTime()-300_000)
  assert.deepEqual(read({list_filesystems:block(0)}).issues,[])
})

test('复制文本固定顺序、分级、缺失和异常，按 LF 分行且无尾换行',()=>{
  assert.equal(text({
    list_interfaces:{failed:true},list_containers:block(0,60_000),list_services:block(41,3_000),
    list_ports:block(8,300_001,{failed:true}),list_filesystems:{busy:true},
  }),[
    '会话快照汇总',
    '汇总时间：'+now.toISOString(),
    '已获取 3/6 · 有数据 2 · 空列表 1',
    '新鲜 1 · 一般 1 · 陈旧 1 · 时间未知 0',
    '系统服务：41 条 · 新鲜（3 秒前）',
    '进程状态：未读取',
    '容器：0 条 · 一般（1 分钟前）',
    '端口：8 条 · 陈旧（5 分钟前） · 刷新失败，保留上次结果',
    '磁盘：正在读取',
    '网络：读取失败',
    '缺失区块：进程状态、磁盘、网络',
    '异常区块：端口（刷新失败、陈旧）、网络（读取失败）',
  ].join('\n'))
})

test('完整快照两份清单写无，不包含原始行、错误详情或会话标识',()=>{
  const extra = {sessionId:'demo-session',rows:[{name:'demo-row'}],error:'demo-error\nextra'}
  const result = read(every(block(1,0,extra)))
  assert.deepEqual([result.received,result.withData,result.empty],[6,6,0])
  assert.ok(snapshotSummaryText(result).endsWith('缺失区块：无\n异常区块：无'))
  assert.equal(snapshotSummaryText(result),text(every(block())))
  assert.doesNotMatch(JSON.stringify(result),/demo-|extra/)
})
