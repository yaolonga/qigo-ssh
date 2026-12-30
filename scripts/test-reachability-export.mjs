import assert from 'node:assert/strict'
import test from 'node:test'
import {
  filterReachability, reachabilityAddress, reachabilityCsv, reachabilityFileName, reachabilitySnapshot,
} from '../src/reachabilityExport.ts'

process.env.TZ = 'America/New_York'
const stamp = '2026-12-30T02:03:04.567Z'
const time = new Date(stamp)
const header = '连接名,目标地址,目标端口,状态,延迟(ms),检查时间(UTC),错误摘要,检测范围,入口名称\r\n'
const profile = (id,extras={})=>({id,name:'Demo '+id,host:'node-'+id+'.invalid',port:22,...extras})
const done = (id,patch={})=>({
  phase:'done',time,
  result:{checkedName:'Demo '+id,isJump:false,reachable:true,latencyMs:0,error:null,message:'TCP 可达',...patch},
})
const failed = {phase:'done',time,failure:'模拟异常原文'}
const dns = {reachable:false,latencyMs:12,error:'dns',message:'DNS 解析失败'}
const ids = rows=>rows.map(r=>r.id)

function snapshot(...pairs) {
  const index = new Map(pairs.map(([p])=>[p.id,p]))
  const checks = new Map(pairs.filter(([,check])=>check).map(([p,check])=>[p.id,check]))
  return reachabilitySnapshot(index,checks)
}

test('无连接、全部未检测和检测尚未完成时没有可导出行，占比均为 0',()=>{
  for (const {rows,summary} of [
    snapshot(),snapshot([profile('a')]),
    snapshot([profile('a'),{phase:'queued'}],[profile('b'),{phase:'running'}]),
  ]) {
    assert.deepEqual(rows,[])
    for (const group of Object.values(summary)) assert.deepEqual(group,{count:0,percent:0})
    assert.deepEqual(filterReachability(rows,'all',''),[])
    assert.equal(reachabilityCsv(rows),header)
  }
})

test('等待和运行中的复测不沿用旧结果、时间或异常，完成后重新计入',()=>{
  const profiles = ['a','b','c','d'].map(id=>profile(id))
  const index = new Map(profiles.map(p=>[p.id,p]))
  const checks = new Map([
    ['a',{...done('a',dns),phase:'running'}],['b',{...failed,phase:'queued'}],['c',done('c')],
  ])
  const before = reachabilitySnapshot(index,checks)
  assert.deepEqual(before.progress,{unchecked:1,queued:1,running:1})
  assert.deepEqual(ids(before.rows),['c'])
  assert.deepEqual(before.summary.reachable,{count:1,percent:100})
  checks.set('a',done('a'))
  checks.set('b',done('b',dns))
  const after = reachabilitySnapshot(index,checks)
  assert.deepEqual(after.progress,{unchecked:1,queued:0,running:0})
  assert.deepEqual(ids(after.rows),['a','b','c'])
  assert.deepEqual(after.summary.unreachable,{count:1,percent:33})
  assert.deepEqual(ids(before.rows),['c'])
})

test('四类 TCP 错误都归不可达，有回复的零耗时和错误摘要原样保留',()=>{
  const errors = [['timeout','检测超时'],['refused','连接被拒绝'],['dns','DNS 解析失败'],['other','其他网络错误']]
  const {rows,summary} = snapshot(...errors.map(([error,message])=>[
    profile(error),done(error,{reachable:false,error,message}),
  ]))
  assert.deepEqual(summary.unreachable,{count:4,percent:100})
  assert.deepEqual(summary.unknown,{count:0,percent:0})
  assert.deepEqual(rows.map(r=>[r.status,r.latencyMs,r.errorSummary]),errors.map(([,m])=>['unreachable',0,m]))
})

test('检测调用失败和完成但无回复均为未知，缺失时间、入口和延迟留空',()=>{
  const {rows,summary} = snapshot([profile('x'),failed],[profile('y'),{phase:'done'}])
  assert.deepEqual(summary.unknown,{count:2,percent:100})
  assert.deepEqual(summary.unreachable,{count:0,percent:0})
  assert.deepEqual(ids(filterReachability(rows,'unknown','检测失败')),['x','y'])
  assert.deepEqual(filterReachability(rows,'all',failed.failure),[])
  assert.equal(reachabilityCsv(rows),header+
    'Demo x,node-x.invalid,22,未知,,'+stamp+',检测失败,,\r\n'+
    'Demo y,node-y.invalid,22,未知,,,检测失败,,\r\n')
})

test('占比按全部完成记录独立四舍五入，三等分各为 33%，八分之一为 13%',()=>{
  const three = [[profile('a'),done('a')],[profile('b'),done('b',dns)],[profile('c'),failed]]
  assert.deepEqual(snapshot(...three,[profile('d')]).summary,{
    all:{count:3,percent:100},reachable:{count:1,percent:33},
    unreachable:{count:1,percent:33},unknown:{count:1,percent:33},
  })
  const extra = Array.from({length:5},(_,i)=>[profile(String(i)),done(String(i))])
  const {summary} = snapshot(...three,...extra)
  assert.deepEqual(summary.reachable,{count:6,percent:75})
  assert.deepEqual(summary.unreachable,{count:1,percent:13})
  assert.deepEqual(summary.unknown,{count:1,percent:13})
})

test('按已保存连接 ID 关联，忽略已删除条目，同名同地址不合并，顺序不随回复到达改变',()=>{
  const base = Object.freeze(profile('a'))
  const index = new Map([['a',base],['b',Object.freeze({...base,id:'b'})]])
  const checks = new Map([['b',done('b',dns)],['old',failed],['a',done('a')]])
  const {rows,summary} = reachabilitySnapshot(index,checks)
  assert.deepEqual(rows.map(r=>[r.id,r.status]),[['a','reachable'],['b','unreachable']])
  assert.equal(summary.all.count,2)
  assert.deepEqual([...checks.keys()],['b','old','a'])
})

test('状态与去空白、忽略大小写的关键词取交集，筛选不改变汇总或原顺序',()=>{
  const {rows,summary} = snapshot(
    [profile('z',{name:'Web Z'}),done('z',dns)],
    [profile('a',{name:'WEB A'}),done('a')],
    [profile('q',{name:'web Q'}),done('q',dns)],
    [profile('d'),done('d',dns)],
  )
  Object.freeze(rows)
  const matches = filterReachability(rows,'unreachable','  wEb ')
  assert.deepEqual(ids(matches),['z','q'])
  assert.deepEqual(ids(filterReachability(rows,'reachable','WEB')),['a'])
  assert.deepEqual(ids(filterReachability(rows,'all','   ')),['z','a','q','d'])
  assert.deepEqual(ids(filterReachability(rows,'all','DnS')),['z','q','d'])
  assert.deepEqual(summary.unreachable,{count:3,percent:75})
  assert.deepEqual(reachabilityCsv(matches).split('\r\n').slice(1,-1).map(s=>s.split(',')[0]),['Web Z','web Q'])
})

test('搜索支持域名、端口、IPv6 端点和跳板入口，零匹配仅有表头',()=>{
  const {rows,summary} = snapshot(
    [profile('x',{host:'2001:db8::4',port:2201}),done('x',{isJump:true,checkedName:'Edge A'})],
    [profile('y'),done('y',dns)],
  )
  assert.equal(reachabilityAddress(rows[0]),'[2001:db8::4]:2201')
  for (const query of ['db8::4',' [2001:DB8::4]:2201 ','2201','eDge a']) {
    assert.deepEqual(ids(filterReachability(rows,'all',query)),['x'])
  }
  assert.deepEqual(ids(filterReachability(rows,'unreachable','NODE-Y.INVALID:22')),['y'])
  for (const matches of [filterReachability(rows,'unreachable','edge'),filterReachability(rows,'all','missing')]) {
    assert.deepEqual(matches,[])
    assert.equal(reachabilityCsv(matches),header)
    assert.equal(summary.all.count,2)
    assert.equal(summary.reachable.percent,50)
  }
})

test('CSV 只写九列，区分跳板入口和目标，保留 0 ms、UTC 毫秒及不可达耗时',()=>{
  const extra = {username:'omit-user',tags:['omit-tag'],group:'omit-group',extra:'omit-extra'}
  const {rows} = snapshot(
    [profile('a',extra),done('a')],
    [profile('b',{host:'2001:db8::8',port:65535}),done('b',{...dns,isJump:true,checkedName:'入口',...extra})],
  )
  for (const hidden of [...Object.values(extra).flat(),'TCP 可达']) assert.deepEqual(filterReachability(rows,'all',hidden),[])
  assert.equal(reachabilityCsv(rows),header+
    'Demo a,node-a.invalid,22,可达,0,'+stamp+',,直连,Demo a\r\n'+
    'Demo b,2001:db8::8,65535,不可达,12,'+stamp+',DNS 解析失败,仅测跳板机,入口\r\n')
})

test('逗号、双引号、CR 和 LF 按单元格转义，保留中文及内部符号',()=>{
  const p = profile('a',{name:'甲,"测试"\r乙',host:'x,y'})
  const result = done('a',{...dns,isJump:true,checkedName:'入口"一"',message:'甲\n乙\r\n丙=@+-'})
  assert.equal(reachabilityCsv(snapshot([p,result]).rows),header+
    '"甲,""测试""\r乙","x,y",22,不可达,12,'+stamp+',"甲\n乙\r\n丙=@+-",仅测跳板机,"入口""一"""\r\n')
})

test('前导空白、控制字符、全半角公式前缀都在 CSV 引号转义前防护',()=>{
  for (const prefix of ['=','+','-','@','＝','＋','－','＠','  =','\u3000+','\uFEFF@','\u200B-','\u0001＝','\t',' \t']) {
    const text = prefix+'demo'
    const p = profile('a',{name:text,host:text})
    const reply = done('a',{...dns,isJump:true,checkedName:text,message:text+', "甲"'})
    assert.equal(reachabilityCsv(snapshot([p,reply]).rows),header+
      `'${text},'${text},22,不可达,12,${stamp},"'${text}, ""甲""",仅测跳板机,'${text}\r\n`)
  }
})

test('前导 CR 或 LF 即使没有公式也加单引号，普通空格与内部加号不改写',()=>{
  const p = profile('a',{name:'\r连接',host:'a+b'})
  const reply = done('a',{...dns,isJump:true,checkedName:'  入口 ',message:'\n失败'})
  assert.equal(reachabilityCsv(snapshot([p,reply]).rows),header+
    `"'\r连接",a+b,22,不可达,12,${stamp},"'\n失败",仅测跳板机,  入口 \r\n`)
})

test('大列表不截断，极小的非零分组保留计数，长名称可完整导出',()=>{
  const name = '示'.repeat(128)
  const many = Array.from({length:2047},(_,i)=>[profile(String(i)),done(String(i))])
  const {rows,summary} = snapshot(...many,[profile('last',{name}),failed])
  assert.deepEqual(summary.unknown,{count:1,percent:0})
  const lines = reachabilityCsv(filterReachability(rows,'all','.invalid')).split('\r\n')
  assert.equal(lines.length,2050)
  assert.equal(lines.at(-1),'')
  assert.equal(lines.at(-2),name+',node-last.invalid,22,未知,,'+stamp+',检测失败,,')
})

test('文件名只用点击时本机日历日期，月日补零，跨年不误用 UTC',()=>{
  assert.equal(reachabilityFileName(new Date(2026,0,3,0,1)),'harbor-reachability-2026-01-03.csv')
  assert.equal(reachabilityFileName(new Date('2027-01-01T04:59:00Z')),'harbor-reachability-2026-12-31.csv')
  assert.equal(reachabilityFileName(new Date('2027-01-01T05:00:00Z')),'harbor-reachability-2027-01-01.csv')
})
