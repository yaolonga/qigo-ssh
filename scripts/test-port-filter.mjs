import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { portList } from '../src/portList.ts'
import { portExposure, portsCsv } from '../src/portRisk.ts'

// Resolve the same extensionless imports as Vite under Node 22's TS loader.
register('data:text/javascript,'+encodeURIComponent(`
  export function resolve(id,ctx,next) {
    return next(id==='./portRisk' || id==='./portList' ? id+'.ts' : id,ctx)
  }
`))
const { allPorts, filterPorts, portFilterCounts, updatePortFilters } = await import('../src/portFilter.ts')
const { sortPorts } = await import('../src/portSort.ts')

const socket = (protocol,port,address,processes=[])=>Object.freeze({
  protocol,port,address,processes:Object.freeze(processes),
})
const web = Object.freeze([
  socket('udp',546,'[fe80::1]%eth0'),
  socket('tcp',443,'[::]',[{name:'tide-gateway',pid:4102},{name:'tide worker',pid:4103}]),
  socket('tcp',8080,'127.0.0.1',[{name:'shore-api',pid:6200}]),
  socket('udp',53,'127.0.0.53%lo',[{name:'reef-dns',pid:708}]),
  socket('tcp',443,'0.0.0.0',[{name:'tide-gateway',pid:4102}]),
  socket('tcp',22,'*'),
])
const select = (rows,filters)=>filterPorts(rows,{...allPorts,...filters})
const header = 'protocol,port,address,scope,service_hint,processes\r\n'

test('不限范围与原列表一致，默认顺序和协议内的搜索均保留',()=>{
  assert.deepEqual(allPorts,{protocol:'all',scope:'all',query:''})
  for (const protocol of ['all','tcp','udp']) {
    for (const query of ['','  ','443','tide','%ETH','不存在']) {
      assert.deepEqual(select(web,{protocol,query}),portList(web,query,protocol).matches)
    }
  }
  assert.deepEqual(filterPorts(web,allPorts).map(row=>row.port),[22,443,443,8080,53,546])
})

test('协议、范围、关键词必须在同一条套接字上同时命中',()=>{
  const rows = [
    socket('tcp',53,'*',[{name:'DNS',pid:1}]),
    socket('udp',53,'*',[{name:'dns',pid:2}]),
    socket('udp',53,'[::1]',[{name:'dns',pid:3}]),
    socket('udp',53,'0.0.0.0',[{name:'other',pid:4}]),
  ]
  const filters = {protocol:'udp',scope:'wildcard',query:' DnS '}
  assert.deepEqual(filterPorts(rows,filters),[rows[1]])
  assert.deepEqual(select(rows,{...filters,protocol:'all'}),rows.slice(0,2))
  assert.deepEqual(select(rows,{...filters,scope:'all'}),rows.slice(1,3))
  assert.deepEqual(select(rows,{...filters,query:''}),[rows[1],rows[3]])
})

test('搜索识别端口数字、原地址和任一进程名，不搜索 PID、协议、范围或用途',()=>{
  const filters = {protocol:'tcp',scope:'wildcard'}
  for (const query of ['  WoRkEr\t','TIDE WORK','[::]']) {
    assert.deepEqual(select(web,{...filters,query}),[web[1]])
  }
  assert.deepEqual(select(web,{...filters,query:'44'}),[web[4],web[1]])
  assert.deepEqual(select(web,{protocol:'udp',scope:'other',query:'%ETH'}),[web[0]])
  for (const query of ['4103','tcp','全部地址','远程管理','.*','tide  worker']) {
    assert.deepEqual(select(web,{...filters,query}),[],query)
  }
})

test('接口后缀、展开的 IPv6 和映射回环沿用绑定范围规则，不改写原地址',()=>{
  const wildcard = ['*%eth0','0.0.0.0','[::%eth0]','[::]%eth0','0:0:0:0:0:0:0:0']
  const loopback = ['127.0.0.53%lo','127.255.255.255','::1','[::1]%lo','[::ffff:127.1.2.3]']
  const other = ['192.0.2.5','[fe80::1]%eth0','[::ffff:192.0.2.5]','127.0.0.256','[::','unknown','']
  const rows = [...wildcard,...loopback,...other].map((address,i)=>socket('tcp',i+1,address))
  for (const [scope,expected] of Object.entries({wildcard,loopback,other})) {
    assert.deepEqual(select(rows,{scope}).map(row=>row.address),expected)
  }
  assert.deepEqual(portFilterCounts(rows).scopes,{all:17,wildcard:5,loopback:5,other:7})
})

test('意外协议单列其他，通配、本机及未知地址仍分别计数，不污染 TCP/UDP 汇总',()=>{
  const unusual = [
    socket('sctp',88,'[::]'),socket('TCP',99,'127.0.0.1'),
    socket('constructor',1,'?'),socket('',2,''),socket('all',3,'*'),
  ]
  const rows = [...web,...unusual]
  assert.deepEqual(portFilterCounts(rows),{
    protocols:{all:11,tcp:4,udp:2,other:5},scopes:{all:11,wildcard:5,loopback:3,other:3},
    exposure:portExposure(web),
  })
  assert.deepEqual(new Set(select(rows,{protocol:'other'})),new Set(unusual))
  assert.deepEqual(select(rows,{protocol:'other',scope:'loopback'}),[unusual[1]])
  assert.deepEqual(select(rows,{protocol:'other',scope:'other',query:'?'}),[unusual[2]])
  assert.deepEqual(select(rows,{protocol:'tcp',scope:'loopback'}),[web[2]])
  assert.equal(portsCsv(select(rows,{protocol:'other',scope:'wildcard',query:'88'})),
    header+'SCTP,88,[::],全部地址,,\r\n')
})

test('含不限选项的全部 16 种协议与范围组合均保留对应套接字',()=>{
  const rows = ['tcp','udp','sctp'].flatMap(protocol=>
    ['*','::1','192.0.2.1'].map(address=>socket(protocol,53,address)))
  const groups = {tcp:[0,1,2],udp:[3,4,5],other:[6,7,8]}
  const scopes = {wildcard:[0,3,6],loopback:[1,4,7],other:[2,5,8]}
  for (const protocol of ['all',...Object.keys(groups)]) {
    for (const scope of ['all',...Object.keys(scopes)]) {
      const expected = rows.filter((_,i)=>
        (protocol==='all' || groups[protocol].includes(i)) && (scope==='all' || scopes[scope].includes(i)))
      const matches = select(rows,{protocol,scope})
      assert.equal(matches.length,expected.length)
      assert.deepEqual(new Set(matches),new Set(expected),protocol+' / '+scope)
    }
  }
})

test('完整快照计数与交集无关，重复端点逐行计，多个进程只计一次',()=>{
  const rows = Object.freeze([...web,web[1],web[5]])
  const expected = {
    protocols:{all:8,tcp:6,udp:2,other:0},scopes:{all:8,wildcard:5,loopback:2,other:1},
    exposure:{tcp:{wildcard:5,loopback:1},udp:{wildcard:0,loopback:1}},
  }
  assert.deepEqual(portFilterCounts(rows),expected)
  assert.deepEqual(select(rows,{protocol:'tcp',scope:'wildcard',query:'worker'}),[web[1],web[1]])
  assert.deepEqual(select(rows,{protocol:'udp',scope:'wildcard'}),[])
  assert.deepEqual(portFilterCounts(rows),expected)
})

test('空快照计数均为零，已有数据的零匹配不会导出全表',()=>{
  const filters = {protocol:'udp',scope:'loopback',query:'443'}
  assert.deepEqual(portFilterCounts([]),{
    protocols:{all:0,tcp:0,udp:0,other:0},scopes:{all:0,wildcard:0,loopback:0,other:0},
    exposure:{tcp:{wildcard:0,loopback:0},udp:{wildcard:0,loopback:0}},
  })
  for (const rows of [[],web]) {
    const matches = filterPorts(rows,filters)
    assert.deepEqual(matches,[])
    assert.equal(portsCsv(sortPorts(matches,{column:'port',descending:true})),header)
  }
  assert.equal(portFilterCounts(web).protocols.all,6)
})

test('从零匹配单独清除协议、范围或关键词时保留另两项',()=>{
  const current = Object.freeze({protocol:'udp',scope:'loopback',query:'8080'})
  assert.deepEqual(filterPorts(web,current),[])
  const noProtocol = updatePortFilters(current,{protocol:'all'})
  assert.deepEqual(noProtocol,{protocol:'all',scope:'loopback',query:'8080'})
  assert.deepEqual(filterPorts(web,noProtocol),[web[2]])
  const noQuery = updatePortFilters(current,{query:''})
  assert.deepEqual(noQuery,{protocol:'udp',scope:'loopback',query:''})
  assert.deepEqual(filterPorts(web,noQuery),[web[3]])
  const other = updatePortFilters(current,{query:'eth0'})
  assert.deepEqual(filterPorts(web,other),[])
  const noScope = updatePortFilters(other,{scope:'all'})
  assert.deepEqual(noScope,{protocol:'udp',scope:'all',query:'eth0'})
  assert.deepEqual(filterPorts(web,noScope),[web[0]])
})

test('全部清除恢复完整快照，已选排序继续生效，恢复默认排序不清筛选',()=>{
  const current = {protocol:'tcp',scope:'wildcard',query:'443'}
  const sort = {column:'port',descending:true}
  const reset = updatePortFilters(current,null)
  assert.deepEqual(reset,allPorts)
  assert.deepEqual(sortPorts(filterPorts(web,reset),sort).map(row=>row.port),[8080,546,443,443,53,22])
  assert.deepEqual(sortPorts(filterPorts(web,current),null),[web[4],web[1]])
})

test('刷新后缺少所选类别时保留零匹配，下一次快照重新命中',()=>{
  const filters = Object.freeze({protocol:'other',scope:'loopback',query:'53'})
  const row = socket('sctp',53,'::1')
  for (const rows of [[row],web,[],[...web,row]]) {
    const expected = rows.includes(row)?[row]:[]
    assert.deepEqual(filterPorts(rows,filters),expected)
    assert.equal(portFilterCounts(rows).protocols.other,expected.length)
  }
})

test('六列 CSV 仅含排序后的交集，保留同端点的进程次序、共享进程和原始地址',()=>{
  const rows = Object.freeze([
    socket('tcp',22,'*',[{name:'app',pid:8}]),
    socket('tcp',22,'*',[{name:'app',pid:2}]),
    socket('tcp',443,'[::]%eth0',[{name:'app',pid:1},{name:'worker',pid:4}]),
    socket('tcp',80,'*'),socket('tcp',8080,'127.0.0.1',[{name:'app',pid:7}]),
    socket('udp',53,'*',[{name:'app',pid:9}]),
  ])
  const matches = Object.freeze(select(rows,{protocol:'tcp',scope:'wildcard',query:'APP'}))
  assert.deepEqual(matches,[rows[1],rows[0],rows[2]])
  const ordered = sortPorts(matches,{column:'port',descending:true})
  assert.deepEqual(ordered,[rows[2],rows[1],rows[0]])
  assert.equal(portsCsv(ordered),header+
    'TCP,443,[::]%eth0,全部地址,,app (PID 1) | worker (PID 4)\r\n'+
    'TCP,22,*,全部地址,远程管理,app (PID 2)\r\nTCP,22,*,全部地址,远程管理,app (PID 8)\r\n')
})

test('2,048 条快照各维计数完整，筛选、排序和导出覆盖所有匹配行',()=>{
  const rows = Object.freeze(Array.from({length:2048},(_,i)=>
    socket(i%2?'udp':'tcp',i+1,i%4<2?'[::]':'127.0.0.1')))
  assert.deepEqual(portFilterCounts(rows),{
    protocols:{all:2048,tcp:1024,udp:1024,other:0},scopes:{all:2048,wildcard:1024,loopback:1024,other:0},
    exposure:{tcp:{wildcard:512,loopback:512},udp:{wildcard:512,loopback:512}},
  })
  const matches = select(rows,{protocol:'udp',scope:'loopback',query:'127.'})
  assert.equal(matches.length,512)
  const csv = portsCsv(sortPorts(matches,{column:'port',descending:true}))
  assert.equal(csv,header+Array.from({length:512},(_,i)=>
    'UDP,'+(2048-4*i)+',127.0.0.1,仅本机,,\r\n').join(''))
})
