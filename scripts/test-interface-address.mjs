import assert from 'node:assert/strict'
import test from 'node:test'
import {
  addressClassKeys, classifyInterfaceAddress, filterInterfaceAddresses,
  interfaceAddressSummary, summarizeInterfaceAddresses,
} from '../src/interfaceAddress.ts'
import { allInterfaceFilters, clearInterfaceFilters, filterInterfaces } from '../src/interfaceFilter.ts'
import { interfaceCsv, interfaceSummary } from '../src/interfaceExport.ts'
import { sortInterfaces } from '../src/interfaceSort.ts'

function check(expected, ...addresses) {
  for (const ip of addresses) assert.equal(classifyInterfaceAddress(ip),expected,String(ip))
}

test('IPv4 私网只匹配 RFC 1918 三个网段，前缀不改变主机分类',()=>{
  check('ipv4Private','10.0.0.0/0','10.255.255.255/32','172.16.0.0/12','172.31.255.255',
    '192.168.0.0/16','192.168.255.255/8')
  check('ipv4Public','9.255.255.255','11.0.0.0','172.15.255.255','172.32.0.0',
    '192.167.255.255','192.169.0.0','192.0.2.10/24')
})

test('IPv4 回环包含整个 127/8，两侧不命中',()=>{
  check('ipv4Loopback','127.0.0.0','127.0.0.1/8','127.255.255.255/32')
  check('ipv4Public','126.255.255.255','128.0.0.0')
})

test('IPv4 链路本地限 169.254/16',()=>{
  check('ipv4LinkLocal','169.254.0.0/0','169.254.255.255')
  check('ipv4Public','169.253.255.255','169.255.0.0')
})

test('未指定、共享、组播和保留 IPv4 不标记为公网',()=>{
  check('special','0.0.0.0/0','0.255.255.255','100.64.0.0/10','100.127.255.255',
    '224.0.0.0','239.255.255.255','240.0.0.0','255.255.255.255/32')
  check('ipv4Public','1.0.0.0','100.63.255.255','100.128.0.0','223.255.255.255')
})

test('IPv6 全局按 2000::/3 识别，允许展开、压缩与内嵌 IPv4',()=>{
  check('ipv6Global','2000::/0','2001:DB8:0:1::a/64','3fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff/128',
    '2001:0db8:0000:0000:0000:0000:192.0.2.1/96','3000::255.255.255.255')
  check('special','1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff','4000::')
})

test('IPv6 ULA 覆盖 fc 与 fd 两段，忽略十六进制大小写',()=>{
  check('ipv6Ula','FC00::/7','fcff:0:0:0:0:0:0:1','Fd00:abcd::1','fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff')
  check('special','fbff::1','fe00::1')
})

test('IPv6 链路本地覆盖 fe80::/10，区分短首段和相邻网段',()=>{
  check('ipv6LinkLocal','fe80::/10','fe90::1','FeA0:1234::1','FEBF:ffff:ffff:ffff:ffff:ffff:ffff:ffff')
  check('special','fe7f::1','fec0::1','fe8::1','fe::1')
})

test('IPv6 回环按地址值判断，映射 IPv4、未指定、组播不算回环',()=>{
  check('ipv6Loopback','::1','::0001/128','0:0:0:0:0:0:0:1/0','0000:0:0000::0001','::0.0.0.1')
  check('special','::','::0/128','::2','1::','::ffff:127.0.0.1','::ffff:7f00:1/128','ff02::1')
})

test('拒绝宽松 IPv4 写法、越界、非十进制、首尾空白和额外字符',()=>{
  check('invalid','1.2.3','1.2.3.4.5','10..1.1','10.0.0.','01.2.3.4','192.168.0.256',
    '127.0.-1.0','+127.0.0.1','0x7f.0.0.1','127.0.0.1:22','2130706433','１.２.３.４',
    ' 127.0.0.1','127.0.0.1\n','169.254.0.1 ','host.invalid','127.0.0.1\u0000')
})

test('拒绝 IPv6 多重压缩、错误段数、非法点分尾部、方括号和作用域后缀',()=>{
  check('invalid',':',':::','::1::','fe80:::1','fc00::1::2','2001:db8:1:2:3:4:5',
    '2001:db8:1:2:3:4:5:6:7','2001:db8:1:2:3:4:5::6','12345::','fe80::zz',
    '::ffff:192.0.2.256','::ffff:010.0.0.1','2001:db8::1\t','[::1]','[::1]:80','::1]@test',
    'fe80::1%eth0/64','::1#x','::1?x','::1\n','::1'.repeat(10000))
})

test('前缀必须完整且在地址族范围内，非字符串一律无效',()=>{
  check('invalid',null,undefined,0,false,{},[],['::1'],'',' ','/0','/128','10.0.0.1/33','::1/129')
  for (const host of ['10.0.0.1','::1']) {
    for (const prefix of ['','-1','+1','00','024','1.0','1e1',' 1','1 ','1\n','1/','1/2','/','999']) {
      check('invalid',host+'/'+prefix)
    }
  }
})

test('逐个合法前缀不改变地址分类，接受最长 45 字节的 IPv6 主机',()=>{
  const host = '2001:0db8:0000:0000:0000:0000:255.255.255.255'
  assert.equal(host.length,45)
  for (let prefix=0;prefix<=128;prefix++) {
    check('ipv6Global',host+'/'+prefix)
    check(prefix<=32?'ipv4Loopback':'invalid','127.1.2.3/'+prefix)
  }
  check('invalid',host+'/129')
})

function nic(name,ipv4=[],ipv6=[],up=true,operState='UP',mac=null) {
  return Object.freeze({name,up,operState,mac,ipv4:Object.freeze(ipv4),ipv6:Object.freeze(ipv6)})
}
const zero = {
  ipv4Private:0,ipv4Public:0,ipv4Loopback:0,ipv4LinkLocal:0,
  ipv6Global:0,ipv6Ula:0,ipv6Loopback:0,ipv6LinkLocal:0,special:0,invalid:0,
}

test('按地址条目计数，重复 IP 保留，错族、无效与回环混合时不算仅回环',()=>{
  const mixed = nic('lo',['127.0.0.1/8','127.0.0.1/8','::1','bad'],['::1/128','127.0.0.1','fc00::/129'])
  assert.deepEqual(interfaceAddressSummary(mixed),{
    counts:{...zero,ipv4Loopback:2,ipv6Loopback:1,invalid:4},onlyLoopback:false,
  })
  assert.equal(interfaceAddressSummary(nic('bad',[null],['::1'])).onlyLoopback,false)
  assert.equal(interfaceAddressSummary(nic('bad',[],['::1','::'])).onlyLoopback,false)
})

test('仅回环要求至少一个地址且全部回环，与名称、UP 和地址族无关',()=>{
  for (const row of [nic('v4',['127.1.2.3']),nic('v6',[],['::1']),nic('both',['127.0.0.1'],['::1'],false)]) {
    assert.equal(interfaceAddressSummary(row).onlyLoopback,true)
  }
  assert.deepEqual(interfaceAddressSummary(nic('lo')),{counts:zero,onlyLoopback:false})
  assert.equal(interfaceAddressSummary(nic('lo',['10.0.0.1'],['::1'])).onlyLoopback,false)
})

const rows = Object.freeze([
  nic('netZ',['10.1.0.1/24','10.1.0.2/24'],['2001:db8::7/64','fd00::7/64'],true,'DOWN','02:00:00:00:00:07'),
  nic('netB',['172.16.0.1'],['2001:db8::8'],false,'UP'),
  nic('netA',['192.168.1.1'],['2001:db8::9'],true,'UNKNOWN'),
  nic('net4',['10.1.0.3']),
  nic('edge',['192.0.2.1','169.254.1.1'],['fe80::1','::1']),
  nic('local',['127.0.0.1'],['::1']),
  nic('odd',['bad','0.0.0.0'],['::1/129']),
  nic('idle'),
])
const snapshot = summarizeInterfaceAddresses(rows)
function select(filter,filters=allInterfaceFilters,sort=null) {
  const result = filterInterfaces(rows,filters)
  return sortInterfaces(filterInterfaceAddresses(result.matches,filter,snapshot),sort)
}
const names = matches=>matches.map(row=>row.name)

test('完整快照区分地址条目和接口数，一个接口可同时命中多类',()=>{
  assert.deepEqual(snapshot.entries,{
    ipv4Private:5,ipv4Public:1,ipv4Loopback:1,ipv4LinkLocal:1,
    ipv6Global:3,ipv6Ula:1,ipv6Loopback:2,ipv6LinkLocal:1,special:1,invalid:2,
  })
  assert.deepEqual(snapshot.interfaces,{...snapshot.entries,ipv4Private:4,invalid:1,onlyLoopback:1})
  assert.equal(snapshot.byRow.size,8)
  assert.deepEqual(snapshot.byRow.get(rows[0]).counts,{...zero,ipv4Private:2,ipv6Global:1,ipv6Ula:1})
  const totals = interfaceSummary(rows)
  assert.deepEqual(totals,{all:8,up:7,ipv4:10,ipv6:8})
  assert.equal(Object.values(snapshot.entries).reduce((sum,n)=>sum+n,0),totals.ipv4+totals.ipv6)
})

test('分类筛选保留源对象和快照原序，全部包括无地址，回环与仅回环分别可筛',()=>{
  assert.deepEqual(select('all'),rows)
  const expected = {
    ipv4Private:['netZ','netB','netA','net4'],ipv4Public:['edge'],ipv4Loopback:['local'],ipv4LinkLocal:['edge'],
    ipv6Global:['netZ','netB','netA'],ipv6Ula:['netZ'],ipv6Loopback:['edge','local'],ipv6LinkLocal:['edge'],
    special:['odd'],invalid:['odd'],onlyLoopback:['local'],
  }
  for (const key of [...addressClassKeys,'onlyLoopback']) {
    const found = select(key)
    assert.deepEqual(names(found),expected[key],key)
    assert.equal(found.length,snapshot.interfaces[key])
    for (const row of found) assert.ok(rows.includes(row))
  }
})

test('分类、地址族、仅 UP 和关键词在同一接口取交集，关键词可命中另一族',()=>{
  const active = {query:'  DB8::  ',onlyUp:true,address:'dual'}
  assert.deepEqual(names(select('ipv4Private',active)),['netZ','netA'])
  assert.deepEqual(names(select('ipv4Private',{...active,query:' 00:07 '})),['netZ'])
  assert.deepEqual(names(select('ipv4Private',{...active,query:' NeT '})),['netZ','netA'])
  assert.deepEqual(names(select('ipv6Ula',{...active,query:'0.2/24',address:'ipv4'})),['netZ'])
  assert.deepEqual(names(select('ipv6Global',{...active,onlyUp:false})),['netZ','netB','netA'])
  assert.deepEqual(select('ipv6Global',{...active,query:'::8'}),[])
  assert.deepEqual(select('ipv4Private',{...active,query:'edge'}),[])
  assert.deepEqual(names(select('all',{...active,address:'none',query:''})),['idle'])
})

test('零匹配、逐项清除与全部清除保留完整计数，排序独立',()=>{
  const active = {address:'none',onlyUp:true,query:'net'}
  const sort = {column:'name',descending:false}
  const before = structuredClone(snapshot.entries)
  assert.deepEqual(select('ipv4Private',active,sort),[])
  assert.deepEqual(names(select('ipv4Private',clearInterfaceFilters(active,'address'),sort)),['net4','netA','netZ'])
  assert.deepEqual(select('ipv4Private',clearInterfaceFilters(active,'query'),sort),[])
  assert.deepEqual(names(select('all',clearInterfaceFilters(active,'query'),sort)),['idle'])
  assert.deepEqual(names(select('all',clearInterfaceFilters(active),sort)),names(rows).sort())
  assert.deepEqual(snapshot.entries,before)
  assert.equal(snapshot.interfaces.ipv4Private,4)
  assert.deepEqual(filterInterfaces(rows,active).counts,{all:8,up:7,ipv4:7,ipv6:6,dual:6,none:1})
})

const header = '接口名,索引,状态,链路类型,MAC,地址族,带前缀地址\r\n'
test('无效地址仍可按原文搜索，CSV 保留合法同伴并沿用转义和公式防护',()=>{
  const malformed = [nic('odd',['=fixture,"bad"','10.0.0.1/8'],['::1'])]
  const full = summarizeInterfaceAddresses(malformed)
  const {matches} = filterInterfaces(malformed,'FIXTURE','dual',true)
  const found = filterInterfaceAddresses(matches,'invalid',full)
  assert.deepEqual(found,malformed)
  assert.equal(full.entries.invalid,1)
  assert.equal(interfaceCsv(found),header+
    'odd,,UP,,,IPv4,"\'=fixture,""bad"""\r\n'+
    'odd,,UP,,,IPv4,10.0.0.1/8\r\n'+
    'odd,,UP,,,IPv6,::1\r\n')
  assert.equal(found[0].ipv4[0],'=fixture,"bad"')
})

test('三种排序使用整接口，同一份结果导出七列 CSV 并保留两族的所有条目',()=>{
  const filters = {address:'dual',onlyUp:true,query:'DB8'}
  for (const column of ['name','addresses','state']) {
    const asc = column==='state' ? ['netZ','netA'] : ['netA','netZ']
    for (const descending of [false,true]) {
      const found = select('ipv4Private',filters,{column,descending})
      const expected = descending && column!=='state' ? [...asc].reverse() : asc
      assert.deepEqual(names(found),expected)
      assert.deepEqual(interfaceCsv(found).slice(header.length).trimEnd().split('\r\n').map(s=>s.split(',')[0]),
        expected.flatMap(name=>Array(name==='netA'?2:4).fill(name)))
    }
  }
  assert.equal(interfaceCsv(select('ipv6Ula',filters)),header+
    'netZ,,UP,,02:00:00:00:00:07,IPv4,10.1.0.1/24\r\n'+
    'netZ,,UP,,02:00:00:00:00:07,IPv4,10.1.0.2/24\r\n'+
    'netZ,,UP,,02:00:00:00:00:07,IPv6,2001:db8::7/64\r\n'+
    'netZ,,UP,,02:00:00:00:00:07,IPv6,fd00::7/64\r\n')
  assert.equal(interfaceCsv(select('all',{...filters,address:'none',query:''})),header+'idle,,UP,,,,\r\n')
})

test('空快照所有分类归零，分类筛选无结果，CSV 只有表头',()=>{
  const empty = summarizeInterfaceAddresses([])
  assert.deepEqual(empty.entries,zero)
  assert.deepEqual(empty.interfaces,{...zero,onlyLoopback:0})
  assert.equal(empty.byRow.size,0)
  for (const key of ['all',...addressClassKeys,'onlyLoopback']) {
    const matches = filterInterfaceAddresses([],key,empty)
    assert.deepEqual(matches,[])
    assert.equal(interfaceCsv(matches),header)
  }
})

test('同名接口刷新后使用新地址，不修改上次成功快照',()=>{
  const refreshed = [nic('netZ',['127.0.0.1'])]
  const current = summarizeInterfaceAddresses(refreshed)
  assert.deepEqual(filterInterfaceAddresses(refreshed,'ipv4Private',current),[])
  assert.deepEqual(filterInterfaceAddresses(refreshed,'onlyLoopback',current),refreshed)
  assert.equal(current.entries.ipv4Private,0)
  assert.equal(snapshot.entries.ipv4Private,5)
  assert.equal(select('ipv6Ula')[0],rows[0])
})

test('1024 个接口，单接口 128 条地址，搜索最后一条仍导出全部 128 条',()=>{
  const addresses = Array.from({length:128},(_,i)=>'2001:0db8:1234:5678:9abc:def0:0000:'+i.toString(16).padStart(4,'0')+'/128')
  const full = [nic('multi',[],addresses),...Array.from({length:1023},(_,i)=>nic('v'+i,[],['::1/128']))]
  const index = summarizeInterfaceAddresses(full)
  assert.equal(index.interfaces.onlyLoopback,1023)
  assert.equal(index.interfaces.ipv6Global,1)
  assert.equal(index.entries.ipv6Global,128)
  const matches = filterInterfaceAddresses(filterInterfaces(full,'007F/128','ipv6',true).matches,'ipv6Global',index)
  assert.deepEqual(names(matches),['multi'])
  assert.deepEqual(interfaceCsv(matches).slice(header.length).trimEnd().split('\r\n').map(line=>line.split(',')[6]),addresses)
})
