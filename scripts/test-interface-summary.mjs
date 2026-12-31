import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { addressClassKeys, summarizeInterfaceAddresses } from '../src/interfaceAddress.ts'
import { interfaceCsv } from '../src/interfaceExport.ts'
import { sortInterfaces } from '../src/interfaceSort.ts'

// Vite resolves the extensionless TypeScript imports in the panel.
register('data:text/javascript,'+encodeURIComponent(`
  export function resolve(id,ctx,next) {
    return next(['./interfaceAddress','./interfaceExport','./interfaceFilter'].includes(id) ? id+'.ts' : id,ctx)
  }
`))
const { allSummaryFilters, filterSummaryInterfaces, summarizeInterfaces } =
  await import('../src/interfaceSummary.ts')

function nic(name,up,operState,mac,ipv4=[],ipv6=[]) {
  return Object.freeze({name,up,operState,mac,ipv4:Object.freeze(ipv4),ipv6:Object.freeze(ipv6)})
}
const mac = '02:00:00:ab:10:01'
const rows = Object.freeze([
  nic('lo',true,'UNKNOWN',null,['127.0.0.1/8','127.0.0.1/8'],['::1/128']),
  nic('mesh0',true,'DOWN',null,['10.0.0.2/8','169.254.1.1/16','192.0.2.11/24'],
    ['fd00::2/64','fe80::1/64','2001:db8::1/64']),
  nic('mesh1',false,'UP',mac,['172.31.0.1/12']),
  nic('wan0',false,'UNKNOWN',null,[],['2001:db8::2/64','::1']),
  nic('db1',true,'DOWN','02:00:00:cd:20:02'),
  nic('off0',false,'DOWN',null),
  nic('odd0',true,'UP','02:00:00:ee:30:03',['bad','100.64.0.0/10'],['::ffff:127.0.0.1','::/0']),
])
const full = summarizeInterfaces(rows)
const select = (summary,patch={})=>filterSummaryInterfaces(summary,{...allSummaryFilters,...patch})
const names = list=>list.map(row=>row.name)
const groups = ['loopback','linkLocal','private','public']
const header = '接口名,索引,状态,链路类型,MAC,地址族,带前缀地址\r\n'

test('空快照包含所有零值，任意筛选、排序均无匹配，CSV 仅含表头',()=>{
  const empty = summarizeInterfaces([])
  assert.deepEqual(empty.counts,{all:0,up:0,nonUp:0,noMac:0,ipv4:0,ipv6:0,dual:0,none:0})
  assert.deepEqual(empty.totals,{all:0,up:0,ipv4:0,ipv6:0})
  assert.equal(empty.classes.byRow.size,0)
  for (const key of [...groups,...addressClassKeys]) {
    assert.equal(empty.classes.entries[key],0)
    assert.equal(empty.classes.interfaces[key],0)
  }
  assert.equal(empty.classes.interfaces.onlyLoopback,0)
  for (const addressClass of ['all',...groups,...addressClassKeys,'onlyLoopback']) {
    const result = select(empty,{addressClass,state:'nonUp',noMac:true,address:'none',query:'eth'})
    assert.deepEqual(sortInterfaces(result,{column:'state',descending:true}),[])
    assert.equal(interfaceCsv(result),header)
  }
})

test('管理状态独立于链路状态，按接口计地址族，按条目计顶部地址总量',()=>{
  assert.deepEqual(full.counts,{all:7,up:4,nonUp:3,noMac:4,ipv4:4,ipv6:4,dual:3,none:2})
  assert.deepEqual(full.totals,{all:7,up:4,ipv4:8,ipv6:8})
  assert.deepEqual(names(select(full,{state:'up'})),['lo','mesh0','db1','odd0'])
  assert.deepEqual(names(select(full,{state:'nonUp'})),['mesh1','wan0','off0'])
  assert.deepEqual(names(select(full,{noMac:true})),['lo','mesh0','wan0','off0'])
  assert.deepEqual(names(select(full,{address:'dual'})),['lo','mesh0','odd0'])
  assert.deepEqual(names(select(full,{address:'none'})),['db1','off0'])
  assert.deepEqual(select(full),rows)
  rows.forEach((row,i)=>assert.equal(full.rows[i],row))
})

test('两族合并去重接口，重复地址逐条计，细分类和逐行结果与原分类器一致',()=>{
  const detail = summarizeInterfaceAddresses(rows)
  const {entries,interfaces,byRow} = full.classes
  assert.deepEqual(byRow,detail.byRow)
  for (const key of addressClassKeys) {
    assert.equal(entries[key],detail.entries[key])
    assert.equal(interfaces[key],detail.interfaces[key])
  }
  assert.deepEqual(groups.map(key=>entries[key]),[4,2,3,3])
  assert.deepEqual(groups.map(key=>interfaces[key]),[2,1,2,2])
  assert.equal(entries.special,3)
  assert.equal(entries.invalid,1)
  assert.equal(groups.reduce((sum,key)=>sum+entries[key],0)+entries.special+entries.invalid,
    full.totals.ipv4+full.totals.ipv6)
})

test('回环筛选允许混合地址，仅回环排除空、混合和异常地址',()=>{
  assert.deepEqual(names(select(full,{addressClass:'loopback'})),['lo','wan0'])
  assert.deepEqual(names(select(full,{addressClass:'onlyLoopback'})),['lo'])
  const mixed = summarizeInterfaces([nic('lo2',false,'UP',null,['127.2.3.4','?'],['::1'])])
  assert.equal(mixed.classes.entries.loopback,2)
  assert.equal(mixed.classes.interfaces.onlyLoopback,0)
  assert.equal(select(mixed,{addressClass:'loopback'}).length,1)
  assert.equal(select(mixed,{addressClass:'onlyLoopback'}).length,0)
})

// Each address must contribute to exactly one aggregate bucket. Using a
// single-address row also checks the filter independently of the totals.
function checkClass(family,expected,addresses) {
  for (const ip of addresses) {
    const row = nic('edge',true,'UP',null,family==='ipv4'?[ip]:[],family==='ipv6'?[ip]:[])
    const summary = summarizeInterfaces([row])
    for (const key of [...groups,'special','invalid']) {
      const n = Number(key===expected)
      assert.equal(summary.classes.entries[key],n,ip+' '+key)
      assert.equal(summary.classes.interfaces[key],n,ip+' '+key)
      assert.deepEqual(select(summary,{addressClass:key}),n?[row]:[],ip+' '+key)
    }
  }
}

test('回环和链路本地覆盖双族两端、压缩和展开写法，前缀不掩掉主机位',()=>{
  checkClass('ipv4','loopback',['127.0.0.0/0','127.255.255.255/32'])
  checkClass('ipv6','loopback',['::1/128','0:0:0:0:0:0:0:1/0','::0001'])
  checkClass('ipv4','linkLocal',['169.254.0.0/0','169.254.255.255/32'])
  checkClass('ipv6','linkLocal',['fe80::/10','FEBF:ffff:ffff:ffff:ffff:ffff:ffff:ffff/128'])
  checkClass('ipv4','public',['126.255.255.255','128.0.0.0','169.253.255.255','169.255.0.0'])
  checkClass('ipv6','special',['::','::2','fe7f::1','fec0::1','fe8::1'])
})

test('私有覆盖三个 IPv4 网段和 IPv6 ULA，公网含文档段和 IPv6 全局两端',()=>{
  checkClass('ipv4','private',['10.0.0.0/0','10.255.255.255','172.16.0.0','172.31.255.255',
    '192.168.0.0','192.168.255.255/32'])
  checkClass('ipv4','public',['9.255.255.255','11.0.0.0','172.15.255.255','172.32.0.0',
    '192.167.255.255','192.169.0.0','192.0.2.1/24'])
  checkClass('ipv6','private',['FC00::/7','fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'])
  checkClass('ipv6','public',['2000::/0','2001:db8::1/64','3fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff/128'])
  checkClass('ipv6','special',['fbff::1','fe00::1','1fff:ffff::1','4000::1'])
})

test('保留段、共享地址、组播和 IPv4 映射地址归特殊类，与异常文本分开',()=>{
  checkClass('ipv4','special',['0.0.0.0/0','0.255.255.255','100.64.0.0','100.127.255.255',
    '224.0.0.0','239.255.255.255','240.0.0.0','255.255.255.255'])
  checkClass('ipv4','public',['1.0.0.0','100.63.255.255','100.128.0.0','223.255.255.255'])
  checkClass('ipv6','special',['ff02::1','::ffff:127.0.0.1','::ffff:10.0.0.1','::ffff:192.0.2.1'])
})

test('错族、非法前缀、空白、作用域、前导零和超长地址只计无效',()=>{
  checkClass('ipv4','invalid',['::1','1.2.3','01.2.3.4','256.0.0.0','127.0.0.1/33',
    '10.0.0.2/-1','10.0.0.1/08','10.0.0.1/8/8',' 10.0.0.1',''])
  checkClass('ipv6','invalid',['127.0.0.1','::1/129','fe80::1%eth0','::1::','[::1]','::1 ','f'.repeat(50)])
})

test('非字符串占位仍按原地址族计数，搜索和 CSV 不转换对象，保留异常字符串',()=>{
  const object = {toString(){throw Error('unexpected conversion')}}
  const row = nic('broken',true,'UNKNOWN',null,[null,object,123,'01.2.3.4'],[false,'fd00::a/64'])
  const summary = summarizeInterfaces([row])
  assert.equal(summary.classes.entries.invalid,5)
  assert.equal(summary.classes.entries.private,1)
  assert.equal(summary.counts.dual,1)
  assert.deepEqual(select(summary,{query:'null'}),[])
  const result = select(summary,{query:' FD00::A ',addressClass:'invalid',address:'dual'})
  assert.deepEqual(names(result),['broken'])
  assert.deepEqual(result[0].ipv4,['','','','01.2.3.4'])
  assert.equal(interfaceCsv(result),header+'broken,,UP,,,IPv4,\r\n'.repeat(3)+
    'broken,,UP,,,IPv4,01.2.3.4\r\nbroken,,UP,,,IPv6,\r\nbroken,,UP,,,IPv6,fd00::a/64\r\n')
  assert.equal(row.ipv4[1],object)
})

test('空白和缺失 MAC 计无 MAC，缺失地址数组为空，MAC 与有无 IP 互不推断',()=>{
  const summary = summarizeInterfaces([
    nic('blank',false,'DOWN','  ',['192.0.2.1']),
    {...rows[0],name:'missing',mac:undefined,ipv4:undefined,ipv6:null},
    nic('empty',true,'DOWN',''),nic('present',true,'UP',mac),
  ])
  assert.equal(summary.counts.noMac,3)
  assert.equal(summary.counts.none,3)
  assert.deepEqual(names(select(summary,{noMac:true,address:'none'})),['missing','empty'])
  assert.deepEqual(names(select(summary,{noMac:true,address:'ipv4'})),['blank'])
  assert.deepEqual(names(select(summary,{address:'none',query:'AB:10'})),['present'])
})

test('五项条件在同一接口取交集，关键词可命中另一族，零匹配不改变完整快照',()=>{
  const before = structuredClone(full)
  const filters = {query:' 2.11/24 ',address:'dual',addressClass:'ipv6Ula',state:'up',noMac:true}
  assert.deepEqual(select(full,filters),[rows[1]])
  for (const patch of [{state:'nonUp'},{address:'none'},{addressClass:'loopback'},{query:'odd0'}]) {
    assert.deepEqual(select(full,{...filters,...patch}),[])
  }
  assert.deepEqual(select(full,{query:'  MESH ',state:'nonUp',addressClass:'private'}),[rows[2]])
  assert.deepEqual(select(full,{query:'AB:10:01',state:'nonUp',noMac:true}),[])
  assert.deepEqual(select(full,{query:' AB:10:01 ',state:'nonUp'}),[rows[2]])
  assert.deepEqual(select(full,{query:'  ',state:'up',address:'none'}),[rows[4]])
  assert.deepEqual(full,before)
})

test('所有分类的接口数与单项匹配数一致，和手工标注的五维交集逐一比对',()=>{
  const tags = [
    ['ipv4','ipv6','dual','loopback','onlyLoopback','ipv4Loopback','ipv6Loopback'],
    ['ipv4','ipv6','dual','private','public','linkLocal','ipv4Private','ipv4Public','ipv4LinkLocal',
      'ipv6Ula','ipv6Global','ipv6LinkLocal'],
    ['ipv4','private','ipv4Private'],
    ['ipv6','public','loopback','ipv6Global','ipv6Loopback'],
    ['none'],
    ['none'],
    ['ipv4','ipv6','dual','invalid','special'],
  ]
  const queries = {'':[0,1,2,3,4,5,6],' Mesh ':[1,2],'DB8::':[1,3],'ab:10':[2],'127.0.0.1':[0,6],'missing':[]}
  for (const addressClass of ['all',...groups,...addressClassKeys,'onlyLoopback']) {
    const count = addressClass==='all' ? rows.length : full.classes.interfaces[addressClass]
    assert.equal(select(full,{addressClass}).length,count,addressClass)
    for (const address of ['all','ipv4','ipv6','dual','none']) {
      for (const state of ['all','up','nonUp']) {
        for (const noMac of [false,true]) {
          for (const [query,indices] of Object.entries(queries)) {
            const filters = {query,state,noMac,address,addressClass}
            const expected = indices.filter(i=>
              (state==='all' || (state==='up')===[0,1,4,6].includes(i)) &&
              (!noMac || [0,1,3,5].includes(i)) &&
              [address,addressClass].every(key=>key==='all' || tags[i].includes(key))
            ).map(i=>rows[i])
            assert.deepEqual(select(full,filters),expected,JSON.stringify(filters))
          }
        }
      }
    }
  }
})

test('无地址与每个分类都无交集，清除分类后仍按状态和无 MAC 匹配并保留一行',()=>{
  const filters = {address:'none',state:'nonUp',noMac:true,query:'OFF'}
  for (const addressClass of [...groups,...addressClassKeys,'onlyLoopback']) {
    assert.deepEqual(select(full,{...filters,addressClass}),[])
  }
  assert.equal(interfaceCsv(select(full,filters)),header+'off0,,DOWN,,,,\r\n')
})

test('分类筛选保留全部地址，列表先排序，CSV 再按 IPv4、IPv6 和组内原序展开',()=>{
  const matches = select(full,{noMac:true,addressClass:'public'})
  assert.deepEqual(names(matches),['mesh0','wan0'])
  const sorted = sortInterfaces(matches,{column:'addresses',descending:false})
  assert.deepEqual(names(sorted),['wan0','mesh0'])
  assert.equal(interfaceCsv(sorted),header+[
    'wan0,,DOWN,,,IPv6,2001:db8::2/64','wan0,,DOWN,,,IPv6,::1',
    'mesh0,,UP,,,IPv4,10.0.0.2/8','mesh0,,UP,,,IPv4,169.254.1.1/16','mesh0,,UP,,,IPv4,192.0.2.11/24',
    'mesh0,,UP,,,IPv6,fd00::2/64','mesh0,,UP,,,IPv6,fe80::1/64','mesh0,,UP,,,IPv6,2001:db8::1/64',
  ].join('\r\n')+'\r\n')
  assert.deepEqual(names(matches),['mesh0','wan0'])
})

test('异常文本仍由七列 CSV 转义，筛选隐藏的接口不进入导出',()=>{
  const summary = summarizeInterfaces([nic('=fake',false,'DOWN',null,['@abc','a,"b"','10.1.1.1']),...rows])
  const matches = select(summary,{state:'nonUp',addressClass:'invalid',noMac:true})
  assert.equal(interfaceCsv(matches),header+
    "'=fake,,DOWN,,,IPv4,'@abc\r\n'=fake,,DOWN,,,IPv4,\"a,\"\"b\"\"\"\r\n'=fake,,DOWN,,,IPv4,10.1.1.1\r\n")
})

test('刷新替换同名接口，分类、筛选和导出只使用对应快照',()=>{
  const filters = {query:'mesh0',addressClass:'private',noMac:true}
  const old = select(full,filters)
  const next = summarizeInterfaces([nic('mesh0',false,'UP',mac,[],['2001:db8::3/64'])])
  assert.deepEqual(select(next,filters),[])
  assert.equal(next.classes.entries.private,0)
  assert.equal(next.classes.interfaces.public,1)
  assert.equal(next.classes.byRow.has(old[0]),false)
  assert.equal(interfaceCsv(select(next,{state:'nonUp'})),header+'mesh0,,DOWN,,'+mac+',IPv6,2001:db8::3/64\r\n')
  assert.deepEqual(select(full,filters),[rows[1]])
})

test('1,024 个接口和单接口 128 条地址，末条命中仍导出全部 128 条',()=>{
  const addresses = Array.from({length:128},(_,i)=>'2001:db8::'+i.toString(16)+'/128')
  const large = summarizeInterfaces(Array.from({length:1024},(_,i)=>
    nic('net'+i,i!==1023,'DOWN',null,[],i===1023?addresses:[])))
  assert.deepEqual(large.counts,{all:1024,up:1023,nonUp:1,noMac:1024,ipv4:0,ipv6:1,dual:0,none:1023})
  assert.equal(large.classes.entries.public,128)
  assert.equal(large.classes.interfaces.public,1)
  const result = select(large,{state:'nonUp',noMac:true,addressClass:'public',address:'ipv6',query:'::7F/128'})
  assert.deepEqual(names(result),['net1023'])
  assert.equal(interfaceCsv(result),header+addresses.map(ip=>'net1023,,DOWN,,,IPv6,'+ip+'\r\n').join(''))
})
