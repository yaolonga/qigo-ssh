import assert from 'node:assert/strict'
import test from 'node:test'
import {interfaceList} from '../src/interfaceList.ts'
import {interfaceCsv,interfaceSummary} from '../src/interfaceExport.ts'
import {filterUpInterfaces,nextInterfaceSort,sortInterfaces} from '../src/interfaceSort.ts'

function nic(name,up,operState,ipv4=[],ipv6=[],mac=null) {
  return Object.freeze({name,up,operState,mac,ipv4:Object.freeze(ipv4),ipv6:Object.freeze(ipv6)})
}

const rows = Object.freeze([
  nic('vpn0',true,'UNKNOWN',[],['2001:db8:42::2/128']),
  nic('eth2',false,'DOWN',['192.0.2.12/24'],[],'02:00:00:ab:00:12'),
  nic('eth1',true,'DOWN',[],[],'02:00:00:ab:00:11'),
  nic('wan0',true,'UP',['192.0.2.22/24','192.0.2.21/24'],['2001:db8:10::1/64']),
  nic('eth0',true,'UP',['192.0.2.10/24'],['2001:db8:ab::1/64'],'02:00:00:ab:00:10'),
  nic('idle0',false,'DOWN'),
])
const columns = ['name','state','addresses']
const names = list=>list.map(row=>row.name)
const ordered = (list,column,descending=false)=>names(sortInterfaces(list,{column,descending}))
const filtered = (query,onlyUp)=>filterUpInterfaces(interfaceList(rows,query).matches,onlyUp)

test('默认显示全部，恢复原序保留快照或搜索结果顺序，排序不改写接口和地址',()=>{
  const original = ['vpn0','eth2','eth1','wan0','eth0','idle0']
  assert.deepEqual(names(sortInterfaces(filtered('',false),null)),original)
  for (const column of columns) {
    const sorted = sortInterfaces(rows,{column,descending:true})
    assert.notEqual(sorted,rows)
    assert.ok(sorted.every(row=>rows.includes(row)))
    assert.deepEqual(names(sortInterfaces(rows,null)),original)
  }
  assert.deepEqual(names(sortInterfaces(filtered('eth',false),null)),['eth2','eth1','eth0'])
})

test('三键首次点击升序，重复点击切换方向，换键重新升序',()=>{
  for (const column of columns) {
    const asc = Object.freeze(nextInterfaceSort(null,column))
    const desc = nextInterfaceSort(asc,column)
    assert.deepEqual(asc,{column,descending:false})
    assert.deepEqual(desc,{column,descending:true})
    assert.deepEqual(nextInterfaceSort(desc,column),asc)
    for (const other of columns.filter(key=>key!==column)) {
      assert.deepEqual(nextInterfaceSort(desc,other),{column:other,descending:false})
    }
  }
})

test('名称升降序按原文比较，区分大小写和数字字符串',()=>{
  const mixed = ['eth2','eth10','Eth2','eth1'].map(name=>nic(name,true,'UP'))
  assert.deepEqual(ordered(mixed,'name'),['Eth2','eth1','eth10','eth2'])
  assert.deepEqual(ordered(mixed,'name',true),['eth2','eth10','eth1','Eth2'])
})

test('链路状态升序 UP 优先，降序反转已知状态，同状态始终按名称升序',()=>{
  assert.deepEqual(ordered(rows,'state'),['eth0','wan0','eth1','eth2','idle0','vpn0'])
  assert.deepEqual(ordered(rows,'state',true),['eth1','eth2','idle0','eth0','wan0','vpn0'])
})

test('其他已知链路状态参与排序，UNKNOWN 和未识别值双向都在末尾并按名称升序',()=>{
  const links = [
    nic('x',true,'UNKNOWN'),nic('d',true,'DORMANT'),nic('c',true,'TESTING'),
    nic('b',true,'LOWERLAYERDOWN'),nic('a',false,'NOTPRESENT'),nic('w',false,'UNRECOGNIZED'),
    nic('f',true,'UP'),nic('e',false,'DOWN'),
  ]
  assert.deepEqual(ordered(links,'state'),['f','e','a','b','c','d','w','x'])
  assert.deepEqual(ordered(links,'state',true),['d','c','b','a','e','f','w','x'])
})

test('地址数合计 IPv4 和 IPv6 条目，无地址计零，双向并列按名称升序',()=>{
  assert.deepEqual(ordered(rows,'addresses'),['eth1','idle0','eth2','vpn0','eth0','wan0'])
  assert.deepEqual(ordered(rows,'addresses',true),['wan0','eth0','eth2','vpn0','eth1','idle0'])
})

test('地址数量按数值比较，多条同族地址分别计数',()=>{
  const ten = Array.from({length:10},(_,i)=>'2001:db8::'+(i+1)+'/64')
  const list = [nic('a',true,'UP',[],ten),nic('z',true,'DOWN',['192.0.2.2/24','192.0.2.3/24'])]
  assert.deepEqual(ordered(list,'addresses'),['z','a'])
  assert.deepEqual(ordered(list,'addresses',true),['a','z'])
})

test('仅 UP 按管理标志过滤，保留链路 DOWN、UNKNOWN 和无地址的已启用接口',()=>{
  assert.deepEqual(names(filterUpInterfaces(rows,true)),['vpn0','eth1','wan0','eth0'])
  assert.deepEqual(filterUpInterfaces(rows,false),rows)
  assert.deepEqual(filterUpInterfaces([nic('off',false,'UP')],true),[])
})

test('仅 UP 与名称、MAC、IPv4 前缀和 IPv6 搜索取交集，零匹配可还原',()=>{
  assert.deepEqual(names(filtered('  EtH  ',true)),['eth1','eth0'])
  assert.deepEqual(names(filtered('AB:00',true)),['eth1','eth0'])
  assert.deepEqual(names(filtered('2.21/24',true)),['wan0'])
  assert.deepEqual(names(filtered('DB8:42',true)),['vpn0'])
  assert.deepEqual(filtered('2.12/24',true),[])
  assert.deepEqual(names(filtered('2.12/24',false)),['eth2'])
  assert.deepEqual(filtered('UNKNOWN',true),[])
  assert.deepEqual(filtered('',false),rows)
})

test('汇总取完整快照，列表按接口计数，CSV 随过滤和排序展开并保留无地址行',()=>{
  const matches = sortInterfaces(filtered('eth',true),{column:'addresses',descending:true})
  assert.deepEqual(names(matches),['eth0','eth1'])
  assert.deepEqual(interfaceSummary(rows),{all:6,up:4,ipv4:4,ipv6:3})
  assert.deepEqual(interfaceCsv(matches).split('\r\n').slice(1,-1),[
    'eth0,,UP,,02:00:00:ab:00:10,IPv4,192.0.2.10/24',
    'eth0,,UP,,02:00:00:ab:00:10,IPv6,2001:db8:ab::1/64',
    'eth1,,UP,,02:00:00:ab:00:11,,',
  ])
})

test('单个地址命中仍导出整个接口，保留各地址族的原始次序',()=>{
  const matches = sortInterfaces(filtered('2.21/24',true),{column:'name',descending:false})
  assert.deepEqual(names(matches),['wan0'])
  assert.deepEqual(interfaceCsv(matches).split('\r\n').slice(1,-1),[
    'wan0,,UP,,,IPv4,192.0.2.22/24',
    'wan0,,UP,,,IPv4,192.0.2.21/24',
    'wan0,,UP,,,IPv6,2001:db8:10::1/64',
  ])
})

test('1024 个接口与单接口 128 条地址的边界，反转快照不改变各键排序结果',()=>{
  const ipv6 = Array.from({length:128},(_,i)=>'2001:db8::'+(i+1).toString(16)+'/64')
  const full = Object.freeze(Array.from({length:1024},(_,i)=>
    nic('net'+i,i%2===0,i%3===0?'UNKNOWN':'UP',[],i===1022 ? ipv6 : [])))
  const reversed = [...full].reverse()
  for (const column of columns) {
    for (const descending of [false,true]) {
      assert.deepEqual(ordered(full,column,descending),ordered(reversed,column,descending))
    }
  }
  assert.equal(filterUpInterfaces(full,true).length,512)
  const matches = filterUpInterfaces(interfaceList(full,'::80/64').matches,true)
  assert.deepEqual(names(matches),['net1022'])
  assert.equal(interfaceCsv(matches).split('\r\n').slice(1,-1).length,128)
})

test('空快照和零匹配支持原序、所有排序键、两个方向与仅 UP 切换',()=>{
  for (const list of [Object.freeze([]),filtered('missing',false),filtered('idle0',true)]) {
    for (const onlyUp of [false,true]) {
      const matches = filterUpInterfaces(list,onlyUp)
      assert.deepEqual(sortInterfaces(matches,null),[])
      for (const column of columns) {
        assert.deepEqual(ordered(matches,column),[])
        assert.deepEqual(ordered(matches,column,true),[])
      }
    }
  }
})
