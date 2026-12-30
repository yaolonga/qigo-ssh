import assert from 'node:assert/strict'
import test from 'node:test'
import {interfaceList} from '../src/interfaceList.ts'

const vpn={name:'vpn0',up:true,operState:'UNKNOWN',mac:null,ipv4:[],ipv6:['2001:db8::a/128']}
const spare={name:'Eth.1',up:false,operState:'DOWN',mac:'02:00:00:ab:00:01',ipv4:[],ipv6:[]}
const main={name:'eth0',up:true,operState:'DOWN',mac:'02:00:00:ab:00:02',
  ipv4:['192.0.2.2/24','198.51.100.8/32'],ipv6:['2001:db8:1::1/64','2001:db8:2::1/64']}
const rows=Object.freeze([vpn,spare,main])
const counts={all:3,up:2}

test('counts each administratively up interface once regardless of addresses or link state',()=>{
  assert.deepEqual(interfaceList(rows,'  '),{counts,matches:rows})
  assert.deepEqual(interfaceList(rows,' eTH '),{counts,matches:[spare,main]})
})

test('matches literal names and MACs even without IP addresses',()=>{
  assert.deepEqual(interfaceList(rows,'H.1'),{counts,matches:[spare]})
  assert.deepEqual(interfaceList(rows,'AB:00:01'),{counts,matches:[spare]})
  assert.deepEqual(interfaceList(rows,'VPN0'),{counts,matches:[vpn]})
})

test('searches every IPv4 and IPv6 address including the prefix, preserving row order',()=>{
  assert.deepEqual(interfaceList(rows,'100.8/32'),{counts,matches:[main]})
  assert.deepEqual(interfaceList(rows,' DB8:2::1 '),{counts,matches:[main]})
  assert.deepEqual(interfaceList(rows,'2001:db8'),{counts,matches:[vpn,main]})
})

test('does not search states or join fields, empty matches retain counts',()=>{
  for (const query of ['DOWN','UNKNOWN','0:192.0','.*','null','/99'])
    assert.deepEqual(interfaceList(rows,query),{counts,matches:[]})
})

test('a successful empty snapshot yields zero counts',()=>{
  assert.deepEqual(interfaceList([],''),{counts:{all:0,up:0},matches:[]})
})
