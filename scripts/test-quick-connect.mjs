import test from 'node:test'
import assert from 'node:assert/strict'
import {quickMatches,relativeTime,serverSections,sortServers} from '../src/connectionList.ts'

const db = {id:'db',name:'Database 01',username:'Admin',host:'DB.Example.invalid',port:2222,
  group:'华东生产环境',tags:['数据库','Primary'],keyPath:'/demo/unused',fingerprint:'fake-pin'}
const web = {id:'web',name:'中文网站',username:'deploy',host:'2001:db8::5',port:22,group:'',tags:['Web']}
const rows = [db,web]

test('case-insensitive substrings, abbreviations and combined terms',()=>{
  for (const q of ['dB01','DaTaBaSe 01','EXAMPLE','ADmiN','primary','admin@db.example.invalid:2222',' 产环  PRI  admin '])
    assert.deepEqual(quickMatches(rows,q),[db],q)
  for (const q of ['文网','未分组','Web DeP','db8::5','[2001:db8::5]:22'])
    assert.deepEqual(quickMatches(rows,q),[web],q)
  assert.deepEqual(quickMatches(rows,'   '),rows)
})

test('Chinese and address fragments stay contiguous, queries never search private fields',()=>{
  for (const q of ['华产','数库','中站','2:5','.*','unused','fake-pin','数据库 Web'])
    assert.deepEqual(quickMatches(rows,q),[],q)
  assert.deepEqual(quickMatches(rows,'数据'),[db])
  assert.deepEqual(quickMatches([{...db,tags:undefined,group:undefined}],'未分组').length,1)
})

test('relative times respect minute, hour and day boundaries and clock rollback',()=>{
  const now = 10*86400000
  for (const [delta,label] of [[-1000,'刚刚'],[0,'刚刚'],[59999,'刚刚'],[60000,'1 分钟前'],
    [3599999,'59 分钟前'],[3600000,'1 小时前'],[10800000,'3 小时前'],[86399999,'23 小时前'],
    [86400000,'1 天前'],[now,'10 天前']])
    assert.equal(relativeTime(now-delta,now),label)
  for (const value of [undefined,null,NaN]) assert.equal(relativeTime(value,now),'从未使用')
})

test('stable favorite, recent, name order survives filtering without mutating the input',()=>{
  const input = [
    ['a','a',false,null],['b','Z',false,100],['c','z',true,null],['d','bravo',true,5],
    ['e','Alpha',true,5],['f','C',true,7],['g','alpha',true,5],['h','D',false,0],
  ].map(([id,name,favorite,lastUsedAt])=>({...db,id,name,favorite,lastUsedAt}))
  const ids = list=>list.map(p=>p.id).join('')
  const sorted = sortServers(input)
  assert.equal(ids(sorted),'fegdcbha')
  assert.equal(ids(input),'abcdefgh')
  assert.equal(ids(quickMatches(sorted,'primary')),'fegdcbha')
  assert.equal(ids(sortServers(input.filter(p=>p.name.length===1))),'fcbha')
})

test('interleaved groups retain ranking and fold or expand all their matches together',()=>{
  const list = [db,web,{...db,id:'two'},{...db,id:'three'}]
  const sections = serverSections(list,new Set())
  assert.deepEqual(sections.flatMap(s=>s.profiles),list)
  assert.deepEqual(sections.map(s=>[s.name,s.total,s.continued]),[
    [db.group,3,false],['',1,false],[db.group,3,true],
  ])
  const folded = serverSections(list,new Set([db.group]))
  assert.deepEqual(folded.map(s=>[s.name,s.total]),[[db.group,3],['',1]])
  assert.deepEqual(serverSections([],new Set()),[])
})
