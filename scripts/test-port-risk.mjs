import test from 'node:test'
import assert from 'node:assert/strict'
import {portList} from '../src/portList.ts'
import {addressScope, portExposure, portService, portsCsv, portsFilename} from '../src/portRisk.ts'

const header = 'protocol,port,address,scope,service_hint,processes\r\n'
const socket = (address,port=443,protocol='tcp',processes=[])=>({protocol,port,address,processes})
const owner = (name,pid=7)=>({name,pid})

test('wildcards include bare, bracketed and expanded IPv6 with optional interface',()=>{
  for (const address of ['*','*%eth0','0.0.0.0','0.0.0.0%eth0','::','[::]','[::%eth0]','[::]%eth0',
    '0:0:0:0:0:0:0:0','[0000:0000::0]']) {
    assert.equal(addressScope(address),'wildcard',address)
  }
})

test('IPv4 loopback covers 127/8, including scoped local resolvers, and stops at its boundaries',()=>{
  for (const address of ['127.0.0.0','127.0.0.1','127.0.0.53%lo','127.1.20.30','127.255.255.255']) {
    assert.equal(addressScope(address),'loopback',address)
  }
  for (const address of ['126.255.255.255','128.0.0.0','192.0.2.127%lo','10.0.0.1','0.0.0.1']) {
    assert.equal(addressScope(address),'other',address)
  }
})

test('IPv6 loopback accepts scopes inside and outside brackets and IPv4-mapped loopback',()=>{
  for (const address of ['::1','[::1]','::1%lo','[::1%lo]','[::1]%lo','0:0:0:0:0:0:0:1',
    '[0::0001]','[::ffff:127.0.0.53]','::FFFF:7Fff:FFFF']) {
    assert.equal(addressScope(address),'loopback',address)
  }
  for (const address of ['::10','[::11]','[2001:db8::1]','[fe80::1]%eth0','[fe80::1%ens3.7]',
    '[::ffff:192.0.2.1]','::ffff:7eff:ffff','::ffff:8000:0']) {
    assert.equal(addressScope(address),'other',address)
  }
})

test('partial matches, malformed literals, hostnames and endpoints with ports stay unclassified',()=>{
  for (const address of ['','localhost','*:*','**','*%','[::','::1]','[::1]:22','[::1%lo]%eth0',
    '127.0.0.1:22','127.0','127.0.0.256','127.00.0.1','[127.0.0.1]','0.0.0.00',':::','[0:::1]']) {
    assert.equal(addressScope(address),'other',address)
  }
})

test('exposure counts sockets per protocol, including duplicate endpoints and shared sockets once per row',()=>{
  const rows = [
    socket('*',22),socket('*',22),socket('[::1]',22,'tcp',[owner('blue'),owner('gray',8)]),
    socket('[::]',53,'udp'),socket('127.0.0.53%lo',53,'udp'),socket('::1',53,'udp'),
    socket('[fe80::1]%eth0',53,'udp'),socket('192.0.2.3',22),
  ]
  const before = structuredClone(rows)
  const {matches} = portList(rows,'blue','tcp')
  assert.deepEqual(matches,[rows[2]])
  assert.deepEqual(portExposure(rows),{tcp:{wildcard:2,loopback:1},udp:{wildcard:1,loopback:2}})
  assert.deepEqual(rows,before)
})

test('service hints cover the nine specified ports without guessing from port substrings',()=>{
  for (const [hint,ports] of [
    ['远程管理',[22,23,2375]], ['数据库',[3306,5432,27017]], ['缓存',[6379,11211]],
    ['搜索服务',[9200]], ['',[1,53,80,443,2222,12375,33060,65535]],
  ]) {
    for (const port of ports) assert.equal(portService(port),hint,String(port))
  }
})

test('only matching sockets are exported in existing sort order and hints are not search terms',()=>{
  const rows = [
    socket('*',6379,'tcp',[owner('tide')]),socket('127.0.0.1',22,'udp',[owner('tide')]),
    socket('[::1]%lo',5432,'tcp',[owner('bay'),owner('Tide',12)]),socket('0.0.0.0',22),
  ]
  const before = structuredClone(rows)
  const {matches} = portList(rows,' TiDe ','tcp')
  assert.deepEqual(matches,[rows[2],rows[0]])
  assert.equal(portsCsv(matches),header+
    'TCP,5432,[::1]%lo,仅本机,数据库,bay (PID 7) | Tide (PID 12)\r\n'+
    'TCP,6379,*,全部地址,缓存,tide (PID 7)\r\n')
  assert.deepEqual(portList(rows,'数据库','all').matches,[])
  assert.deepEqual(rows,before)
})

test('CSV keeps input order, duplicates, raw scope and empty owners, omitting unrelated metadata',()=>{
  const row = {...socket('[FE80::5%eth0]',53,'udp'),sessionId:'fake-session',extra:'unrelated'}
  assert.equal(portsCsv([row,row,socket('0.0.0.0',22)]),header+
    'UDP,53,[FE80::5%eth0],其他,,\r\n'.repeat(2)+'TCP,22,0.0.0.0,全部地址,远程管理,\r\n')
})

test('CSV quotes commas, doubled quotes, CR, LF and CRLF while keeping whitespace and Unicode',()=>{
  const names = [' 进程,一 ','双"引号','a\rb','c\nd','e\r\nf']
  const rows = names.map(name=>socket('::',80,'tcp',[owner(name)]))
  const cells = ['" 进程,一  (PID 7)"','"双""引号 (PID 7)"','"a\rb (PID 7)"','"c\nd (PID 7)"','"e\r\nf (PID 7)"']
  assert.equal(portsCsv(rows),header+cells.map(cell=>'TCP,80,::,全部地址,,'+cell+'\r\n').join(''))
})

test('formula prefixes are neutralized before CSV quoting, including leading whitespace and format marks',()=>{
  for (const prefix of ['=','+','-','@','\t','  =',' \t+','\u00a0-','\uFEFF@','\u200b=','＝','＋','－','＠']) {
    const row = socket('127.0.0.1',23,'tcp',[owner(prefix+'1')])
    assert.equal(portsCsv([row]),header+"TCP,23,127.0.0.1,仅本机,远程管理,'"+prefix+'1 (PID 7)\r\n')
  }
  const rows = [socket('@name',443,'tcp',[owner(' =SUM(1,2)')]),socket('*',443,'tcp',[owner('\r\n"abc"')])]
  assert.equal(portsCsv(rows),header+
    "TCP,443,'@name,其他,,\"' =SUM(1,2) (PID 7)\"\r\n"+
    "TCP,443,*,全部地址,,\"'\r\n\"\"abc\"\" (PID 7)\"\r\n")
})

test('ordinary punctuation inside a field does not acquire a formula prefix',()=>{
  const row = socket('192.0.2.1',9200,'tcp',[owner('worker-1@site'),owner('x=y+z',8)])
  assert.equal(portsCsv([row]),header+'TCP,9200,192.0.2.1,其他,搜索服务,worker-1@site (PID 7) | x=y+z (PID 8)\r\n')
})

test('empty snapshot and zero matches export the header alone and never fall back to unfiltered rows',()=>{
  assert.deepEqual(portExposure([]),{tcp:{wildcard:0,loopback:0},udp:{wildcard:0,loopback:0}})
  assert.equal(portsCsv([]),header)
  assert.equal(portsCsv(portList([socket('*',22)],'22','udp').matches),header)
})

test('download filename uses the local calendar day with zero-padded month and day',()=>{
  assert.equal(portsFilename(new Date(2026,0,2,0,1)),'listening-ports-2026-01-02.csv')
  assert.equal(portsFilename(new Date(2026,11,31,23,59)),'listening-ports-2026-12-31.csv')
})

test('full 2048-socket snapshot counts and exports each occurrence without truncating long owners',()=>{
  const long = 'a'.repeat(255)
  const rows = Array.from({length:2048},(_,i)=>socket(i%2?'[::1]':'*',i+1,i%2?'tcp':'udp',
    i===2047 ? [owner(long,2147483647)] : []))
  assert.deepEqual(portExposure(rows),{tcp:{wildcard:0,loopback:1024},udp:{wildcard:1024,loopback:0}})
  const lines = portsCsv(rows).split('\r\n')
  assert.equal(lines.length,2050)
  assert.equal(lines[2048],'TCP,2048,[::1],仅本机,,'+long+' (PID 2147483647)')
})
