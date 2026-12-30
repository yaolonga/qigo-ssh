import test from 'node:test'
import assert from 'node:assert/strict'
import {portList} from '../src/portList.ts'

const rows = [
  {protocol:'udp',address:'[FE80::5]%eth0',port:53,processes:[]},
  {protocol:'tcp',address:'[::]',port:443,processes:[{name:'Tide',pid:1111},{name:'网关 2',pid:2222}]},
  {protocol:'tcp',address:'127.0.0.1',port:10000,processes:[]},
  {protocol:'udp',address:'*',port:9,processes:[{name:'tide-dns',pid:3333}]},
  {protocol:'tcp',address:'0.0.0.0',port:443,processes:[{name:'reef',pid:4444}]},
]
const counts = {all:5,tcp:3,udp:2}
const pick = (...indices)=>indices.map(i=>rows[i])

test('sorts a copy by protocol, numeric port and address across refreshes',()=>{
  const before = structuredClone(rows)
  for (const snapshot of [rows,rows.toReversed()]) {
    assert.deepEqual(portList(snapshot,'','all'),{counts,matches:pick(4,1,2,3,0)})
  }
  assert.deepEqual(rows,before)
})

test('same endpoint can belong to multiple sockets, with deterministic owner ties',()=>{
  const socket = processes=>({...rows[1],processes})
  const all = [socket([]),socket([{name:'a',pid:7}]),socket([{name:'b',pid:7}]),
    socket([{name:'b',pid:7},{name:'c',pid:8}]),socket([{name:'a',pid:10}])]
  assert.deepEqual(portList(all.toReversed(),'','all'),{counts:{all:5,tcp:5,udp:0},matches:all})
})

test('local search matches port digits, IPv4, IPv6 scope and any process name literally',()=>{
  for (const [needle,expected] of [[' 443 ',[4,1]],['1000',[2]],['127.0',[2]],['fe80::5',[0]],['%ETH',[0]],
    ['TiDe',[1,3]],['网关 2',[1]],['*',[3]],['.*',[]],['2222',[]],['TCP',[]],['  ',[4,1,2,3,0]]]) {
    assert.deepEqual(portList(rows,needle,'all'),{counts,matches:pick(...expected)},needle)
  }
})

test('intersects protocol with search while counting the entire snapshot by socket',()=>{
  assert.deepEqual(portList(rows,'tide','tcp'),{counts,matches:pick(1)})
  assert.deepEqual(portList(rows,'tide','udp'),{counts,matches:pick(3)})
  assert.deepEqual(portList(rows,'443','udp'),{counts,matches:[]})
  assert.deepEqual(portList(rows,'','udp'),{counts,matches:pick(3,0)})
})

test('no listeners is a valid zero for all three counts',()=>{
  assert.deepEqual(portList([],'reef','tcp'),{counts:{all:0,tcp:0,udp:0},matches:[]})
})
