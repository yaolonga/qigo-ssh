import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { addressScope, portsCsv } from '../src/portRisk.ts'

// Resolve the extensionless imports used by Vite under Node's TS loader.
register('data:text/javascript,'+encodeURIComponent(`
  export function resolve(id,ctx,next) {
    return next(['./portFilter','./portList','./portRisk'].includes(id) ? id+'.ts' : id,ctx)
  }
`))
const { allPortSummaryFilters, filterSummaryPorts, portBand, portFamily, summarizePorts } =
  await import('../src/portSummary.ts')
const { filterPorts, portFilterCounts } = await import('../src/portFilter.ts')
const { sortPorts } = await import('../src/portSort.ts')

const socket = (protocol,port,address,processes=[])=>Object.freeze({
  protocol,port,address,processes:Object.freeze(processes),
})
const select = (rows,filters={})=>filterSummaryPorts(rows,{...allPortSummaryFilters,...filters})
const header = 'protocol,port,address,scope,service_hint,processes\r\n'
const web = Object.freeze([
  socket('udp',546,'[fe80::1]%eth0'),
  socket('tcp',443,'[::]',[{name:'tide-gateway',pid:4102},{name:'tide worker',pid:4103}]),
  socket('tcp',8080,'127.0.0.1',[{name:'shore-api',pid:6200}]),
  socket('udp',53,'127.0.0.53%lo',[{name:'reef-dns',pid:708}]),
  socket('tcp',443,'0.0.0.0',[{name:'tide-gateway',pid:4102}]),
  socket('tcp',22,'*'),
])

test('空快照的所有计数归零，各筛选均返回空列表',()=>{
  const {protocols,families,bindings,bands,distinctPorts,risks,conflictGroups,conflicts} = summarizePorts([])
  assert.equal(distinctPorts,0)
  assert.deepEqual(risks,{high:0,medium:0,low:0,unknown:0})
  assert.equal(conflictGroups,0)
  assert.equal(conflicts.size,0)
  assert.deepEqual(select([],{risk:'high',conflictsOnly:true}),[])
  assert.deepEqual(bands,{system:0,registered:0,dynamic:0,invalid:0})
  for (const group of [protocols,...Object.values(families),...Object.values(bindings)]) {
    assert.deepEqual(group,{all:0,tcp:0,udp:0,other:0})
  }
  assert.deepEqual(select([]),[])
  assert.deepEqual(select([],{scope:'specific',family:'ipv4',band:'system',query:'53'}),[])
})

test('预览快照分别统计 IP 版本和绑定范围内的协议，通配符不推测为双栈',()=>{
  assert.deepEqual(summarizePorts(web),{
    protocols:{all:6,tcp:4,udp:2,other:0},
    families:{
      ipv4:{all:3,tcp:2,udp:1,other:0},
      ipv6:{all:2,tcp:1,udp:1,other:0},
      unknown:{all:1,tcp:1,udp:0,other:0},
    },
    bindings:{
      wildcard:{all:3,tcp:3,udp:0,other:0},
      loopback:{all:2,tcp:1,udp:1,other:0},
      specific:{all:1,tcp:0,udp:1,other:0},
      unknown:{all:0,tcp:0,udp:0,other:0},
    },
    bands:{system:5,registered:1,dynamic:0,invalid:0},
    distinctPorts:5,
    risks:{high:3,medium:1,low:2,unknown:0},
    conflictGroups:1,
    conflicts:new Map([[web[1],2],[web[4],2]]),
  })
  assert.deepEqual(select(web,{family:'unknown',scope:'wildcard'}),[web[5]])
  assert.deepEqual(select(web,{family:'unknown',scope:'unknown'}),[])
})

test('同号跨协议、地址和重复端点只去重端口号，进程数量不放大监听数',()=>{
  const shared = socket('tcp',53,'[::1]',[{name:'one',pid:1},{name:'two',pid:2}])
  const rows = Object.freeze([shared,socket('tcp',53,'127.0.0.1'),socket('udp',53,'[::1]'),shared])
  const summary = summarizePorts(rows)
  assert.equal(summary.distinctPorts,1)
  assert.equal(summary.bands.system,4)
  assert.deepEqual(summary.bindings.loopback,{all:4,tcp:3,udp:1,other:0})
  const matches = select(rows,{family:'ipv6',protocol:'tcp',query:'two'})
  assert.deepEqual(matches,[shared,shared])
  assert.equal(portsCsv(matches),header+'TCP,53,[::1],仅本机,,one (PID 1) | two (PID 2)\r\n'.repeat(2))
})

test('识别严格 IPv4、压缩和展开 IPv6、方括号内外的接口与映射地址',()=>{
  for (const address of ['0.0.0.0%eth0','127.255.255.255','192.0.2.9%enp0.1','255.255.255.255']) {
    assert.equal(portFamily(address),'ipv4',address)
  }
  for (const address of ['::','0:0:0:0:0:0:0:1','[FE80::1%eth0]','[::]%veth0@if1',
    'fe80::a%en-1','[::ffff:127.8.9.10]','[::FFFF:7f00:1]','[2001:db8::1]']) {
    assert.equal(portFamily(address),'ipv6',address)
  }
  for (const address of ['*','*%lo','','localhost','127.0.0.256','127.1','01.0.0.1','[127.0.0.1]',
    '[::','::1]','1:2:3','[::x]','[::%lo]%lo','::1%','fe80::1%abcdefghijklmnop','192.0.2.1:80']) {
    assert.equal(portFamily(address),'unknown',address)
  }
})

test('通配、回环和指定地址沿用原范围规则，映射回环只匹配 IPv6',()=>{
  const groups = {
    wildcard:['*%eth0','0.0.0.0%eth0','0:0:0:0:0:0:0:0','[::%eth0]'],
    loopback:['127.0.0.53%lo','127.255.255.255','[::1]%lo','::ffff:127.1.2.3','[::FFFF:7f00:1]'],
    specific:['192.0.2.9','[fe80::1%eth0]','[::ffff:192.0.2.1]'],
    unknown:['127.0.0.256','[::','bad',''],
  }
  const rows = Object.values(groups).flat().map((address,i)=>socket('tcp',i+1,address))
  const {bindings} = summarizePorts(rows)
  for (const [scope,addresses] of Object.entries(groups)) {
    assert.equal(bindings[scope].all,addresses.length)
    assert.deepEqual(select(rows,{scope}).map(row=>row.address),addresses)
  }
  assert.deepEqual(select(rows,{scope:'other'}).map(row=>row.address),groups.specific.concat(groups.unknown))
  assert.deepEqual(select(rows,{scope:'loopback',family:'ipv6'}).map(row=>row.address),groups.loopback.slice(2))
  assert.deepEqual(select(rows,{scope:'specific',family:'unknown'}),[])
})

test('系统、注册和动态端口包括各自的两个边界，按数值而非文本筛选',()=>{
  const groups = {system:[1,1023],registered:[1024,49151],dynamic:[49152,65535]}
  const rows = Object.values(groups).flat().reverse().map(port=>socket('udp',port,'*'))
  assert.deepEqual(summarizePorts(rows).bands,{system:2,registered:2,dynamic:2,invalid:0})
  for (const [band,ports] of Object.entries(groups)) {
    for (const port of ports) assert.equal(portBand(port),band)
    assert.deepEqual(select(rows,{band}).map(row=>row.port),ports)
  }
})

test('异常端口不强制转数值，保留套接字但排除出有效号数与三个正常段',()=>{
  const invalid = [0,-1,65536,22.5,NaN,Infinity,-Infinity,'80','',null,undefined,true]
  const rows = [...invalid,80,80].map((port,i)=>socket('tcp',port,'192.0.2.'+(i+1)))
  const summary = summarizePorts(rows)
  for (const port of invalid) assert.equal(portBand(port),'invalid')
  assert.equal(summary.protocols.all,rows.length)
  assert.equal(summary.distinctPorts,1)
  assert.deepEqual(summary.bands,{system:2,registered:0,dynamic:0,invalid:invalid.length})
  assert.deepEqual(new Set(select(rows,{band:'invalid'})),new Set(rows.slice(0,invalid.length)))
  assert.deepEqual(select(rows,{band:'system'}),rows.slice(-2))
})

test('未选中的异常端口不干扰匹配行的默认数值顺序',()=>{
  const rows = [443,NaN,22].map(port=>socket('tcp',port,'0.0.0.0'))
  assert.deepEqual(select(rows,{band:'system'}),[rows[2],rows[0]])
  assert.deepEqual(select(rows,{band:'invalid'}),[rows[1]])
})

test('意外协议单列其他，原协议和范围统计不变',()=>{
  const rows = [...web,socket('sctp',80,'::1'),socket('TCP',80,'*'),socket('constructor',80,'?')]
  const original = portFilterCounts(rows)
  const {protocols,bindings,families} = summarizePorts(rows)
  assert.deepEqual(protocols,original.protocols)
  for (const scope of ['wildcard','loopback']) {
    assert.equal(bindings[scope].all,original.scopes[scope])
    for (const protocol of ['tcp','udp']) assert.equal(bindings[scope][protocol],original.exposure[protocol][scope])
  }
  assert.equal(bindings.unknown.all+bindings.specific.all,original.scopes.other)
  assert.equal(families.unknown.other,2)
  assert.deepEqual(select(rows,{protocol:'other',scope:'loopback',family:'ipv6'}),[rows[6]])
})

test('新增条件不限时保留原协议、范围、搜索和默认顺序',()=>{
  const rows = [...web,socket('sctp',80,'bad')]
  for (const protocol of ['all','tcp','udp','other']) {
    for (const scope of ['all','wildcard','loopback','other']) {
      for (const query of ['','  ','44',' Worker ','ETH0','bad','不存在']) {
        const filters = {protocol,scope,query}
        assert.deepEqual(select(rows,filters),filterPorts(rows,filters))
      }
    }
  }
})

test('汇总中每个协议与版本、范围的交叉计数都等于点选后的行数',()=>{
  const rows = ['tcp','udp','sctp'].flatMap(protocol=>[
    '*','0.0.0.0','[::]','127.1.2.3','::1','192.0.2.1','[fe80::1]%lo','?',
  ].map((address,i)=>socket(protocol,[22,8080,65535,0][i%4],address)))
  const {protocols,families,bindings,bands} = summarizePorts(rows)
  for (const protocol of Object.keys(protocols)) {
    for (const [family,counts] of Object.entries(families)) {
      assert.equal(select(rows,{protocol,family}).length,counts[protocol])
    }
    for (const [scope,counts] of Object.entries(bindings)) {
      assert.equal(select(rows,{protocol,scope}).length,counts[protocol])
    }
  }
  for (const [band,count] of Object.entries(bands)) assert.equal(select(rows,{band}).length,count)
})

test('协议、范围、IP 版本、端口段和搜索必须命中同一套接字',()=>{
  const worker = [{name:'Mock Worker',pid:77}]
  const rows = [
    socket('tcp',8080,'[2001:db8::1]',worker),
    socket('udp',8080,'[2001:db8::1]',worker),
    socket('tcp',8080,'[::1]',worker),
    socket('tcp',8080,'192.0.2.1',worker),
    socket('tcp',443,'[2001:db8::1]',worker),
    socket('tcp',8080,'[2001:db8::1]'),
  ]
  const filters = {protocol:'tcp',scope:'specific',family:'ipv6',band:'registered',query:'  wOrKEr '}
  assert.deepEqual(select(rows,filters),[rows[0]])
  assert.deepEqual(select(rows.slice(1),filters),[])
  for (const [i,key] of Object.keys(filters).entries()) {
    assert.deepEqual(new Set(select(rows,{...filters,[key]:key==='query'?'':'all'})),new Set([rows[0],rows[i+1]]))
  }
  for (const query of ['77','TCP','IPv6','指定地址','注册','Worker.*']) {
    assert.deepEqual(select(rows,{...filters,query}),[])
  }
})

test('切换筛选、排序和更换快照彼此独立，零匹配不回退到全量',()=>{
  const before = summarizePorts(web)
  const filters = Object.freeze({...allPortSummaryFilters,family:'ipv6',scope:'specific',band:'system'})
  const sort = Object.freeze({column:'port',descending:true})
  assert.deepEqual(sortPorts(filterSummaryPorts(web,filters),sort),[web[0]])
  assert.deepEqual(sortPorts(filterSummaryPorts(web.slice(1),filters),sort),[])
  assert.equal(summarizePorts(web.slice(1)).bindings.specific.all,0)
  assert.deepEqual(sortPorts(select(web),sort).map(row=>row.port),[8080,546,443,443,53,22])
  assert.deepEqual(summarizePorts(web),before)
})

test('六列 CSV 随交集降序排列，保留重复端点的进程顺序与原始接口后缀',()=>{
  const rows = [
    socket('udp',53,'[fe80::1]%eth0',[{name:'dns',pid:8}]),
    socket('udp',53,'[fe80::1]%eth0',[{name:'dns',pid:1},{name:'proxy',pid:5}]),
    socket('udp',546,'[fe80::2%eth0]'),
    socket('udp',53,'[::]%eth0'),socket('udp',53,'192.0.2.1%eth0'),
    socket('tcp',53,'[fe80::1]%eth0'),socket('udp',5353,'[fe80::1]%eth0'),
  ]
  const matches = select(rows,{protocol:'udp',family:'ipv6',scope:'specific',query:'%ETH',band:'system'})
  assert.deepEqual(matches,[rows[1],rows[0],rows[2]])
  const sorted = sortPorts(matches,{column:'port',descending:true})
  assert.deepEqual(sorted,[rows[2],rows[1],rows[0]])
  assert.equal(portsCsv(sorted),header+
    'UDP,546,[fe80::2%eth0],其他,,\r\n'+
    'UDP,53,[fe80::1]%eth0,其他,,dns (PID 1) | proxy (PID 5)\r\n'+
    'UDP,53,[fe80::1]%eth0,其他,,dns (PID 8)\r\n')
})

test('2,048 条快照逐行核对筛选和导出，排序不修改输入',()=>{
  const rows = Object.freeze(Array.from({length:2048},(_,i)=>socket(
    i%2?'tcp':'udp',i<1024?i+1:49152+i-1024,i%4<2?'127.0.0.1':'[::1]%lo')))
  const summary = summarizePorts(rows)
  assert.equal(summary.distinctPorts,2048)
  assert.deepEqual(summary.bands,{system:1023,registered:1,dynamic:1024,invalid:0})
  const matches = select(rows,{protocol:'tcp',family:'ipv6',scope:'loopback',band:'dynamic',query:'%LO'})
  assert.equal(matches.length,256)
  const sorted = sortPorts(matches,{column:'port',descending:true})
  assert.equal(portsCsv(sorted),header+Array.from({length:256},(_,i)=>
    'TCP,'+(50175-4*i)+',[::1]%lo,仅本机,,\r\n').join(''))
  assert.equal(matches[0],rows[1027])
})

test('绑定风险逐项沿用 addressScope，未知版本的星号与坏地址分开',()=>{
  const groups = {
    high:['*','*%eth0','0.0.0.0','[::]%eth0','0:0:0:0:0:0:0:0'],
    medium:['192.0.2.1','[fe80::1%eth0]','::ffff:192.0.2.1'],
    low:['127.255.0.1%lo','[::1]','0:0:0:0:0:0:0:1','::ffff:127.2.3.4','[::FFFF:7f00:1]'],
    unknown:['','?','[::','127.0.0.256','bad%lo'],
  }
  const rows = Object.values(groups).flat().map((addr,i)=>socket('tcp',i+1,addr))
  const {risks} = summarizePorts(rows)
  assert.equal(Object.values(risks).reduce((a,b)=>a+b),rows.length)
  for (const [risk,addresses] of Object.entries(groups)) {
    assert.equal(risks[risk],addresses.length)
    assert.deepEqual(select(rows,{risk}).map(row=>row.address),addresses)
    const scope = {high:'wildcard',medium:'other',low:'loopback',unknown:'other'}[risk]
    for (const address of addresses) assert.equal(addressScope(address),scope)
  }
  assert.deepEqual(select(rows,{risk:'high',family:'unknown'}),rows.slice(0,2))
})

test('进程不可见、多进程与常见用途都不改变风险，不可见行可按端口查找和导出',()=>{
  const hidden = socket('tcp',3306,'[::]')
  const shared = socket('tcp',3306,'[::]',[{name:'mock-a',pid:6},{name:'mock-b',pid:7}])
  const rows = [shared,hidden,socket('tcp',22,'127.0.0.1'),socket('udp',65535,'*')]
  const summary = summarizePorts(rows)
  assert.deepEqual(summary.risks,{high:3,medium:0,low:1,unknown:0})
  assert.equal(summary.conflictGroups,0)
  assert.deepEqual(select(rows,{risk:'high',query:'3306'}),[hidden,shared])
  assert.deepEqual(select(rows,{risk:'high',query:'mock-b'}),[shared])
  assert.deepEqual(select(rows,{risk:'high',query:'数据库'}),[])
  assert.equal(portsCsv([hidden]),header+'TCP,3306,[::],全部地址,数据库,\r\n')
})

test('同端口跨 TCP 与 UDP 各自独立，多绑定按协议和端口计组',()=>{
  const rows = [
    socket('tcp',53,'0.0.0.0'),socket('udp',53,'[::]'),
    socket('tcp',53,'127.0.0.53%lo'),socket('udp',53,'192.0.2.1'),socket('udp',53,'[::1]'),
  ]
  assert.equal(summarizePorts(rows.slice(0,2)).conflictGroups,0)
  const {distinctPorts,conflictGroups,conflicts} = summarizePorts(rows)
  assert.equal(distinctPorts,1)
  assert.equal(conflictGroups,2)
  assert.deepEqual(rows.map(row=>conflicts.get(row)),[2,3,2,3,3])
  assert.deepEqual(select(rows,{protocol:'udp',conflictsOnly:true}),[rows[3],rows[4],rows[1]])
})

test('重复端点不触发冲突，另一个绑定出现时保留同端点的每一行',()=>{
  const a = socket('tcp',80,'192.0.2.1')
  const b = socket('tcp',80,'192.0.2.1',[{name:'mock',pid:5}])
  const c = socket('tcp',80,'192.0.2.2')
  const repeats = Object.freeze([a,b,a])
  assert.deepEqual(select(repeats,{conflictsOnly:true}),[])
  const rows = Object.freeze([...repeats,c])
  const {protocols,conflicts,conflictGroups} = summarizePorts(rows)
  assert.equal(protocols.all,4)
  assert.equal(conflictGroups,1)
  assert.deepEqual(rows.map(row=>conflicts.get(row)),[2,2,2,2])
  assert.deepEqual(select(rows,{conflictsOnly:true}),[a,a,b,c])
})

test('压缩、展开、映射 IPv6 和接口后缀的等价写法不制造多绑定',()=>{
  for (const addresses of [
    ['::','[::]','0:0:0:0:0:0:0:0'],
    ['[FE80::a%eth0]','[fe80::A]%eth0','fe80:0:0:0:0:0:0:a%eth0'],
    ['::ffff:127.0.0.1','[::FFFF:7F00:1]','0:0:0:0:0:ffff:7f00:1'],
  ]) {
    const rows = addresses.map(address=>socket('udp',65535,address))
    assert.equal(summarizePorts(rows).conflictGroups,0)
    assert.equal(select(rows,{conflictsOnly:true}).length,0)
    for (const address of addresses) assert.ok(portsCsv(rows).includes(','+address+','))
  }
})

test('不同接口约束分别计为绑定，大小写和无后缀保留区别',()=>{
  for (const host of ['*','127.0.0.1','[fe80::1]']) {
    const rows = ['%eth0','%eth1','%ETH0',''].map(zone=>socket('udp',1,host+zone))
    const {conflicts,conflictGroups} = summarizePorts(rows)
    assert.equal(conflictGroups,1)
    assert.deepEqual(rows.map(row=>conflicts.get(row)),[4,4,4,4])
    assert.deepEqual(select(rows,{conflictsOnly:true,query:'%eth1'}),[rows[1]])
  }
})

test('无效端口、意外协议和地址未知不参与判重，也不借用正常组的提示',()=>{
  const ignored = [
    ...[0,65536,53.1,NaN,'53'].flatMap(port=>[socket('tcp',port,'*'),socket('tcp',port,'::1')]),
    socket('sctp',53,'*'),socket('sctp',53,'::1'),socket('TCP',53,'::'),
    socket('tcp',53,'?'),socket('tcp',53,'[::'),socket('tcp',53,''),
  ]
  const valid = [socket('tcp',53,'*'),socket('tcp',53,'::1')]
  assert.equal(summarizePorts([...ignored,valid[0]]).conflictGroups,0)
  const rows = [...ignored,...valid]
  const summary = summarizePorts(rows)
  assert.equal(summary.protocols.all,rows.length)
  assert.equal(summary.risks.unknown,3)
  assert.equal(summary.conflictGroups,1)
  assert.deepEqual(select(rows,{conflictsOnly:true}),valid)
  assert.deepEqual(select(rows,{conflictsOnly:true,risk:'unknown'}),[])
})

test('多绑定判定先于七项交集，隐藏同组行后仍可筛选和导出单行',()=>{
  const filters = Object.freeze({
    protocol:'tcp',scope:'wildcard',family:'ipv6',band:'system',query:' Worker ',risk:'high',conflictsOnly:true,
  })
  const summary = summarizePorts(web)
  const matches = filterSummaryPorts(web,filters,summary.conflicts)
  assert.deepEqual(matches,[web[1]])
  assert.equal(summary.conflicts.get(matches[0]),2)
  assert.equal(portsCsv(matches),header+'TCP,443,[::],全部地址,,tide-gateway (PID 4102) | tide worker (PID 4103)\r\n')
  for (const change of [{protocol:'udp'},{scope:'loopback'},{family:'ipv4'},{band:'dynamic'},
    {query:'shore'},{risk:'medium'},{risk:'low'},{risk:'unknown'}]) {
    assert.deepEqual(select(web,{...filters,...change}),[])
  }
  assert.deepEqual(summarizePorts(web),summary)
})

test('其他范围含指定和未知地址，风险与绑定条件互不覆盖',()=>{
  const rows = [...web,socket('tcp',443,'bad')]
  assert.deepEqual(select(rows,{scope:'other',risk:'medium'}),[rows[0]])
  assert.deepEqual(select(rows,{scope:'other',risk:'unknown'}),[rows.at(-1)])
  assert.deepEqual(select(rows,{scope:'unknown',risk:'medium'}),[])
  assert.deepEqual(select(rows,{scope:'specific',risk:'high'}),[])
  assert.deepEqual(select(rows,{scope:'loopback',risk:'low'}),[web[2],web[3]])
})

test('旧五项条件未显式提供新字段时仍查全部风险和所有绑定',()=>{
  const filters = {protocol:'tcp',scope:'wildcard',family:'all',band:'system',query:''}
  assert.deepEqual(filterSummaryPorts(web,filters),[web[5],web[4],web[1]])
  assert.deepEqual(filterSummaryPorts(web,{...filters,conflictsOnly:true}),[web[4],web[1]])
  assert.deepEqual(filterSummaryPorts(web,{...filters,risk:'low'}),[])
})

test('刷新替换快照后冲突消失、恢复，清除筛选不丢行',()=>{
  const filters = Object.freeze({...allPortSummaryFilters,conflictsOnly:true,risk:'high'})
  for (const rows of [web,web.filter(row=>row!==web[4]),[],web]) {
    const summary = summarizePorts(rows)
    const matches = filterSummaryPorts(rows,filters,summary.conflicts)
    assert.deepEqual(matches,rows===web?[web[4],web[1]]:[])
    assert.equal(summary.conflictGroups,rows===web?1:0)
    assert.equal(filterSummaryPorts(rows,allPortSummaryFilters,summary.conflicts).length,rows.length)
  }
})

test('2,048 个套接字形成 1,024 组，按风险取交集后逐行核对降序 CSV',()=>{
  const rows = Object.freeze(Array.from({length:2048},(_,i)=>
    socket('udp',1024+(i>>1),i%2?'[::1]':'0.0.0.0')))
  const {conflicts,conflictGroups,risks} = summarizePorts(rows)
  assert.equal(conflictGroups,1024)
  assert.equal(conflicts.size,2048)
  assert.deepEqual(risks,{high:1024,medium:0,low:1024,unknown:0})
  const matches = filterSummaryPorts(rows,{...allPortSummaryFilters,conflictsOnly:true,risk:'low'},conflicts)
  assert.equal(matches.length,1024)
  const sorted = sortPorts(matches,{column:'port',descending:true})
  assert.equal(portsCsv(sorted),header+Array.from({length:1024},(_,i)=>
    'UDP,'+(2047-i)+',[::1],仅本机,,\r\n').join(''))
  assert.equal(matches[0],rows[1])
})

test('同一个端口的 2,048 个 IPv6 绑定只提示一组，筛选后仍保留完整绑定数',()=>{
  const rows = Object.freeze(Array.from({length:2048},(_,i)=>
    socket('tcp',65535,'[2001:db8::'+(i+1).toString(16)+']')))
  const {conflicts,conflictGroups,bindings} = summarizePorts(rows)
  assert.equal(conflictGroups,1)
  assert.equal(bindings.specific.tcp,2048)
  const matches = filterSummaryPorts(rows,{...allPortSummaryFilters,conflictsOnly:true,query:'::800]'},conflicts)
  assert.deepEqual(matches,[rows.at(-1)])
  assert.equal(conflicts.get(matches[0]),2048)
})
