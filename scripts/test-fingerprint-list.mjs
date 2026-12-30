import test from 'node:test'
import assert from 'node:assert/strict'
import {address, blank, pinned} from '../src/api.ts'
import {fingerprintCsv, fingerprintFileName, fingerprintJson, fingerprintList} from '../src/fingerprintList.ts'

process.env.TZ = 'America/New_York'
const pin = 'SHA256:AbC+/z'+'Q'.repeat(36)+'E'
const other = 'SHA256:'+'B'.repeat(42)+'0'
const header = 'name,host,port,status,fingerprint\r\n'

function row(patch) {
  const profile = {...blank,username:'demo',name:'演示 East',host:'east.example.test',...patch}
  return {profile,address:address(profile),fixed:pinned(profile)}
}

const rows = [
  row({id:'one',fingerprint:pin}),
  row({id:'two',username:'reader'}),
  row({id:'three',name:'演示 West',host:'2001:db8::7',port:2201,fingerprint:other}),
  row({id:'four',name:'West [2]',host:'192.0.2.9',fingerprint:'invalid-raw-text'}),
  row({id:'five',name:'未设置',username:'',host:'192.0.2.10',fingerprint:undefined}),
]
const totals = {all:5,pinned:2,missing:2,invalid:1}

test('same-name connections retain their order, identity and original data',()=>{
  const original = structuredClone(rows)
  const {matches,counts} = fingerprintList(rows,' \t ','all')
  assert.deepEqual(counts,totals)
  assert.deepEqual(matches,rows)
  matches.forEach((item,i)=>assert.equal(item,rows[i]))
  fingerprintJson(matches)
  fingerprintCsv(matches)
  assert.deepEqual(rows,original)
})

test('search matches names, login addresses, IPv6, ports and visible digest fragments literally',()=>{
  for (const [query,indices] of [
    ['  演示 eAsT ',[0,1]],['EAST.Example',[0,1]],[' reader@east ',[1]],
    ['DEMO@[2001:db8::7]:2201',[2]],[':2201',[2]],['192.0.2.9',[3]],['[2]',[3]],['.*',[]],
    ['待填用户名',[4]],['  bc+/ZQ\t',[0]],['sha256:',[0,2]],[other,[2]],['invalid-raw-text',[]],
  ]) {
    assert.deepEqual(fingerprintList(rows,query,'all').matches,indices.map(i=>rows[i]),query)
  }
})

test('a keyword and status intersect without hiding invalid pins from the global counts',()=>{
  for (const [query,filter,indices] of [
    ['','pinned',[0,2]],['','missing',[1,4]],['','invalid',[3]],
    ['East','pinned',[0]],['east','missing',[1]],['west','invalid',[3]],
    ['+/z','pinned',[0]],['+/z','missing',[]],['east','invalid',[]],['absent','all',[]],
  ]) {
    const {matches,counts} = fingerprintList(rows,query,filter)
    assert.deepEqual(matches,indices.map(i=>rows[i]),query+' '+filter)
    assert.deepEqual(counts,totals)
  }
})

test('only visible search fields are matched and only the five export fields leave the panel',()=>{
  const extended = row({
    id:'internal-id',username:'local-account',fingerprint:pin,auth:'key',keyPath:'/demo/unused',
    group:'hidden-group',tags:['hidden-tag'],jumpProfileId:'hidden-hop',mcp:true,
    favorite:true,lastUsedAt:12345678,extra:'future-field',
  })
  for (const query of ['internal-id','unused','hidden-group','hidden-tag','hidden-hop','12345678','future-field']) {
    assert.deepEqual(fingerprintList([extended],query,'all').matches,[])
  }
  const {matches} = fingerprintList([extended],'local-account','pinned')
  assert.deepEqual(JSON.parse(fingerprintJson(matches)),[
    {name:'演示 East',host:'east.example.test',port:22,status:'已固定',fingerprint:pin},
  ])
  assert.equal(fingerprintCsv(matches),header+'演示 East,east.example.test,22,已固定,'+pin+'\r\n')
})

test('both formats include only matches in panel order and never expose malformed raw values',()=>{
  const {matches} = fingerprintList(rows,'west','all')
  assert.deepEqual(JSON.parse(fingerprintJson(matches)),[
    {name:'演示 West',host:'2001:db8::7',port:2201,status:'已固定',fingerprint:other},
    {name:'West [2]',host:'192.0.2.9',port:22,status:'格式异常',fingerprint:null},
  ])
  assert.equal(fingerprintCsv(matches),header+'演示 West,2001:db8::7,2201,已固定,'+other+'\r\n'+
    'West [2],192.0.2.9,22,格式异常,\r\n')
})

test('null and absent fingerprints export as missing, distinct from malformed fingerprints',()=>{
  const {matches} = fingerprintList(rows,'','missing')
  assert.deepEqual(JSON.parse(fingerprintJson(matches)).map(({status,fingerprint})=>[status,fingerprint]),
    [['未固定',null],['未固定',null]])
  assert.equal(fingerprintCsv(matches),header+'演示 East,east.example.test,22,未固定,\r\n未设置,192.0.2.10,22,未固定,\r\n')
})

test('malformed stored SHA256 values stay masked until the refreshed snapshot is valid',()=>{
  for (const fingerprint of [pin+'=',pin.slice(0,-1)+'B',pin.toLowerCase(),'']) {
    const invalid = row({fingerprint})
    const {matches,counts} = fingerprintList([invalid],'','invalid')
    assert.equal(counts.invalid,1)
    assert.deepEqual(matches,[invalid])
    assert.deepEqual(fingerprintList([invalid],'+/z','all').matches,[])
    assert.equal(JSON.parse(fingerprintJson(matches))[0].fingerprint,null)
    assert.equal(fingerprintCsv(matches),header+'演示 East,east.example.test,22,格式异常,\r\n')
  }
  const refreshed = fingerprintList([row({fingerprint:pin})],'+/z','pinned')
  assert.deepEqual(refreshed.counts,{all:1,pinned:1,missing:0,invalid:0})
  assert.equal(refreshed.matches.length,1)
})

test('CSV escapes commas, double quotes, single line breaks and CRLF without changing JSON',()=>{
  for (const [text,encoded] of [
    ['甲,乙','"甲,乙"'],['"示例"','"""示例"""'],['a\rb','"a\rb"'],['a\nb','"a\nb"'],
    ['a\r\n"b",c','"a\r\n""b"",c"'],
  ]) {
    const sample = [row({name:text,host:text})]
    assert.equal(fingerprintCsv(sample),header+encoded+','+encoded+',22,未固定,\r\n')
    assert.equal(JSON.parse(fingerprintJson(sample))[0].name,text)
  }
})

test('CSV prefixes all formula markers before quoting, including after leading whitespace',()=>{
  for (const prefix of ['=','+','-','@',' \t=','\uFEFF+','  -','\t@']) {
    const text = prefix+'demo'
    const sample = [row({name:text+', "x"',host:text})]
    const safe = "'"+text
    assert.equal(fingerprintCsv(sample),header+'"'+safe+', ""x""",'+safe+',22,未固定,\r\n')
    assert.equal(JSON.parse(fingerprintJson(sample))[0].host,text)
    assert.equal(sample[0].profile.name,text+', "x"')
  }
  assert.equal(fingerprintCsv([row({name:'a=b+c-d@e'})]),header+'a=b+c-d@e,east.example.test,22,未固定,\r\n')
})

test('an empty snapshot and an empty intersection export an array and a header only',()=>{
  const empty = fingerprintList([],'demo','pinned')
  assert.deepEqual(empty.counts,{all:0,pinned:0,missing:0,invalid:0})
  for (const {matches} of [empty,fingerprintList(rows,'west','missing')]) {
    assert.deepEqual(matches,[])
    assert.equal(fingerprintJson(matches),'[]')
    assert.equal(fingerprintCsv(matches),header)
  }
})

test('download filenames use the local date at the year boundary and pad month and day',()=>{
  for (const format of ['csv','json']) {
    assert.equal(fingerprintFileName(format,new Date('2027-01-01T02:00:00Z')),'harbor-fingerprints-2026-12-31.'+format)
    assert.equal(fingerprintFileName(format,new Date('2027-01-01T05:00:00Z')),'harbor-fingerprints-2027-01-01.'+format)
  }
})
