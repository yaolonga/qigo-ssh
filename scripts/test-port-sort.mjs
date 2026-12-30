import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { portList } from '../src/portList.ts'
import { portExposure, portsCsv } from '../src/portRisk.ts'

// Mirror Vite's extensionless import for Node 22's TypeScript loader.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(id==='./portRisk'?'./portRisk.ts':id,ctx) }"
))
const { nextPortSort, sortPorts } = await import('../src/portSort.ts')

const socket = (protocol,port,address,processes=[])=>Object.freeze({
  protocol,port,address,processes:Object.freeze(processes),
})
const ordered = (rows,column,descending=false)=>sortPorts(rows,{column,descending})
const columns = ['port','protocol','scope']
const sorts = columns.flatMap(column=>[false,true].map(descending=>({column,descending})))
const rows = Object.freeze([
  socket('udp',53,'127.0.0.53%lo'),
  socket('tcp',443,'[::]'),
  socket('tcp',8080,'127.0.0.1'),
  socket('udp',546,'[fe80::1]%eth0'),
  socket('tcp',443,'0.0.0.0'),
  socket('tcp',22,'*'),
])
const pick = (...indices)=>indices.map(i=>rows[i])

test('默认和恢复默认都使用 portList 的顺序，显式排序不改写匹配行或快照',()=>{
  const matches = Object.freeze(portList(rows,'','all').matches)
  const original = pick(5,4,1,2,0,3)
  assert.deepEqual(sortPorts(matches,null),original)
  for (const sort of sorts) {
    const result = sortPorts(matches,sort)
    assert.notEqual(result,matches)
    assert.deepEqual(result,sortPorts(rows,sort))
    assert.deepEqual(sortPorts(matches,null),original)
  }
})

test('三键首次选择和换键为升序，重复选择切换方向',()=>{
  for (const column of columns) {
    const asc = Object.freeze(nextPortSort(null,column))
    const desc = nextPortSort(asc,column)
    assert.deepEqual(asc,{column,descending:false})
    assert.deepEqual(desc,{column,descending:true})
    assert.deepEqual(nextPortSort(desc,column),asc)
    for (const other of columns.filter(key=>key!==column)) {
      assert.deepEqual(nextPortSort(desc,other),{column:other,descending:false})
    }
  }
})

test('端口按数值跨协议排序，覆盖一位数、两位数和 65535',()=>{
  const sockets = [65535,10,2,100,9999,1].map((port,i)=>socket(i%2?'tcp':'udp',port,'*'))
  assert.deepEqual(ordered(sockets,'port').map(row=>row.port),[1,2,10,100,9999,65535])
  assert.deepEqual(ordered(sockets,'port',true).map(row=>row.port),[65535,9999,100,10,2,1])
})

test('同端口多协议在两个方向都先 TCP 后 UDP，组内按原地址文本升序',()=>{
  const expected = [
    socket('tcp',53,'127.0.0.10'),socket('tcp',53,'127.0.0.2'),socket('tcp',53,'[::]'),
    socket('udp',53,'*'),socket('udp',53,'127.0.0.53%lo'),
  ]
  for (const descending of [false,true]) {
    assert.deepEqual(ordered(expected.toReversed(),'port',descending),expected)
  }
})

test('协议升序 TCP 优先，降序 UDP 优先，组内端口与地址仍升序',()=>{
  assert.deepEqual(ordered(rows,'protocol'),pick(5,4,1,2,0,3))
  assert.deepEqual(ordered(rows,'protocol',true),pick(0,3,5,4,1,2))
})

test('范围升序全部地址优先，降序仅本机优先，其他始终在末尾',()=>{
  assert.deepEqual(ordered(rows,'scope'),pick(5,4,1,2,0,3))
  assert.deepEqual(ordered(rows,'scope',true),pick(2,0,5,4,1,3))
})

test('范围沿用接口后缀、展开 IPv6 和映射回环规则，同类按协议、端口、地址回退',()=>{
  const wildcard = [socket('tcp',90,'*%eth0'),socket('tcp',90,'[::%eth0]'),socket('udp',1,'0:0:0:0:0:0:0:0')]
  const loopback = [socket('tcp',2,'[::1]%lo'),socket('tcp',10,'[::ffff:127.1.2.3]'),socket('udp',1,'127.255.255.255')]
  const mixed = [...loopback,...wildcard].toReversed()
  assert.deepEqual(ordered(mixed,'scope'),[...wildcard,...loopback])
  assert.deepEqual(ordered(mixed,'scope',true),[...loopback,...wildcard])
})

test('未知、空、畸形地址与指定的非回环地址同归其他，两向都排最后且不丢行',()=>{
  const other = [socket('tcp',1,''),socket('tcp',1,'[::'),socket('tcp',2,'unknown'),socket('udp',1,'192.0.2.1')]
  const mixed = [...other,rows[0],rows[5]].toReversed()
  assert.deepEqual(ordered(mixed,'scope'),[rows[5],rows[0],...other])
  assert.deepEqual(ordered(mixed,'scope',true),[rows[0],rows[5],...other])
})

test('相同端点的多个套接字稳定保留，接在 portList 后沿用 PID 和名称顺序',()=>{
  const owners = [[],[{name:'a',pid:2}],[{name:'b',pid:2}],[{name:'a',pid:10}]]
  const expected = owners.map(processes=>socket('tcp',80,'*',processes))
  const input = expected.toReversed()
  const {matches} = portList(input,'','all')
  for (const sort of sorts) {
    assert.deepEqual(sortPorts(input,sort),input)
    assert.deepEqual(sortPorts(matches,sort),expected)
  }
})

test('空快照、零匹配和单行在默认与六种显式顺序下均有效',()=>{
  const empty = portList(rows,'443','udp')
  assert.deepEqual(empty,{counts:{all:6,tcp:4,udp:2},matches:[]})
  for (const sort of [null,...sorts]) {
    assert.deepEqual(sortPorts([],sort),[])
    assert.deepEqual(sortPorts(empty.matches,sort),[])
    assert.deepEqual(sortPorts([rows[0]],sort),[rows[0]])
  }
})

test('搜索与协议取交集，范围排序只改匹配行次序，汇总仍按完整快照逐套接字计',()=>{
  const snapshot = [
    socket('tcp',22,'127.0.0.1',[{name:'worker',pid:8}]),
    socket('tcp',443,'[::]%eth0',[{name:'app',pid:1},{name:'Worker',pid:4}]),
    socket('tcp',22,'127.0.0.1'),socket('udp',53,'*',[{name:'worker',pid:2}]),
    socket('udp',53,'192.0.2.1'),
  ]
  const before = structuredClone(snapshot)
  const {counts,matches} = portList(snapshot,' WoRkEr ','tcp')
  assert.deepEqual(counts,{all:5,tcp:3,udp:2})
  assert.deepEqual(matches,snapshot.slice(0,2))
  assert.deepEqual(ordered(matches,'scope'),[snapshot[1],snapshot[0]])
  assert.deepEqual(portExposure(snapshot),{tcp:{wildcard:1,loopback:2},udp:{wildcard:1,loopback:0}})
  assert.deepEqual(snapshot,before)
})

test('六列 CSV 跟随排序后的全部匹配行，保留原地址、用途、共享进程和空字段',()=>{
  const snapshot = [
    socket('tcp',22,'*'),
    socket('tcp',443,'[::]%eth0',[{name:'app',pid:1},{name:'worker',pid:4}]),
    socket('udp',53,'127.0.0.53%lo'),
    socket('tcp',5432,'192.0.2.2'),
  ]
  const {matches} = portList(snapshot,'','tcp')
  const header = 'protocol,port,address,scope,service_hint,processes\r\n'
  const ssh = 'TCP,22,*,全部地址,远程管理,\r\n'
  const web = 'TCP,443,[::]%eth0,全部地址,,app (PID 1) | worker (PID 4)\r\n'
  const db = 'TCP,5432,192.0.2.2,其他,数据库,\r\n'
  assert.equal(portsCsv(ordered(matches,'port',true)),header+db+web+ssh)
  assert.equal(portsCsv(sortPorts(matches,null)),header+ssh+web+db)
})

test('2,048 条记录在六种显式顺序下不丢行，逆序输入得到相同结果',()=>{
  const snapshot = Object.freeze(Array.from({length:2048},(_,i)=>
    socket(i%2?'udp':'tcp',1+Math.floor(i/2),['*','[::1]','192.0.2.1'][i%3])))
  const reversed = snapshot.toReversed()
  for (const sort of sorts) {
    const result = sortPorts(snapshot,sort)
    assert.equal(result.length,snapshot.length)
    assert.deepEqual(new Set(result),new Set(snapshot))
    assert.deepEqual(result,sortPorts(reversed,sort))
  }
})
