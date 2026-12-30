import assert from 'node:assert/strict'
import test from 'node:test'
import {
  expandInterfaceRows,
  interfaceCsv,
  interfaceFileName,
  interfaceSummary,
} from '../src/interfaceExport.ts'

const rows = Object.freeze([
  {
    name:'eth0', ifindex:7, linkType:'ether', up:true, operState:'UP', mac:'02:00:00:00:00:07',
    ipv4:['192.0.2.7/24','198.51.100.7/32'], ipv6:['2001:db8::7/64'],
  },
  {
    name:'lo', ifindex:1, link_type:'loopback', up:true, operState:'UNKNOWN', mac:null,
    ipv4:[], ipv6:[],
  },
  {
    name:'down0', ifindex:9, linkType:'none', up:false, operState:'DOWN', mac:'02:00:00:00:00:09',
    ipv4:[], ipv6:['2001:db8::9/128'],
  },
])

test('summary counts the complete snapshot, independent of filtering',()=>{
  assert.deepEqual(interfaceSummary(rows),{all:3,up:2,ipv4:2,ipv6:2})
})

test('address expansion keeps one row per address and preserves no-address interfaces',()=>{
  assert.deepEqual(expandInterfaceRows(rows),[
    {name:'eth0',index:7,status:'UP',linkType:'ether',mac:'02:00:00:00:00:07',family:'IPv4',address:'192.0.2.7/24'},
    {name:'eth0',index:7,status:'UP',linkType:'ether',mac:'02:00:00:00:00:07',family:'IPv4',address:'198.51.100.7/32'},
    {name:'eth0',index:7,status:'UP',linkType:'ether',mac:'02:00:00:00:00:07',family:'IPv6',address:'2001:db8::7/64'},
    {name:'lo',index:1,status:'UP',linkType:'loopback',mac:'',family:'',address:''},
    {name:'down0',index:9,status:'DOWN',linkType:'none',mac:'02:00:00:00:00:09',family:'IPv6',address:'2001:db8::9/128'},
  ])
})

test('CSV quotes cells and neutralizes formula prefixes',()=>{
  const hostile = [{
    name:'=SUM(A1:A2),"quoted"', ifindex:4, linkType:'ether', up:true, operState:'UP', mac:' +1',
    ipv4:['@run\r\nnext/24'], ipv6:[],
  }]
  const csv = interfaceCsv(hostile)
  assert.match(csv,/^接口名,索引,状态,链路类型,MAC,地址族,带前缀地址\r\n/)
  assert.match(csv,/"'=SUM\(A1:A2\),""quoted""",4,UP,ether,' \+1,IPv4,"'@run\r\nnext\/24"\r\n/)
})

test('empty export has only the header and a date-bearing filename',()=>{
  assert.equal(interfaceCsv([]),'接口名,索引,状态,链路类型,MAC,地址族,带前缀地址\r\n')
  assert.equal(expandInterfaceRows([]).length,0)
  assert.equal(interfaceFileName(new Date(2026,11,29)),'harbor-interfaces-2026-12-29.csv')
})
