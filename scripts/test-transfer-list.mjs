import test from 'node:test'
import assert from 'node:assert/strict'
import {transferList} from '../src/transferList.ts'

const rows = [
  ['waiting','upload','batch.csv','Demo North'],
  ['waiting','download','README.md','Demo East','README.md',true],
  ['running','upload','report.log','Demo North'],
  ['completed','download','Draft.TXT','Demo West','Final Copy (1).txt'],
  ['failed','upload','report.zip','Demo West'],
  ['cancelled','download','sample.json','演示站点'],
  ['waiting','upload','readme.md','Demo North','readme.md',true],
  ['failed','download','report.zip','Demo East'],
].map(([phase,direction,name,serverName,destination=name,conflict=false],i)=>({
  id:'task-'+i,sessionId:'session-'+serverName,serverName,phase,direction,name,destination,conflict,
  reason:phase==='failed'?'模拟写入中断':'',
}))
const totals = {all:8,waiting:3,running:1,completed:1,failed:2,cancelled:1}

test('all transfers keep queue order and identity without modifying the snapshot',()=>{
  const original = structuredClone(rows)
  const result = transferList(rows,'','all','all')
  assert.deepEqual(result,{counts:totals,matches:original,hiddenConflicts:0})
  result.matches.forEach((row,i)=>assert.equal(row,rows[i]))
  transferList(rows,'report','failed','download')
  assert.deepEqual(rows,original)
})

test('phase counts cover the full queue and include pending conflicts in waiting',()=>{
  for (const [phase,indices] of Object.entries({
    waiting:[0,1,6],running:[2],completed:[3],failed:[4,7],cancelled:[5],
  })) {
    const {counts,matches} = transferList(rows,'',phase,'all')
    assert.deepEqual(counts,totals)
    assert.deepEqual(matches,indices.map(i=>rows[i]),phase)
  }
})

test('search trims outer whitespace and matches only source, destination or connection literally',()=>{
  for (const [query,indices] of [
    ['  dRaFT.  ',[3]],['  COPY (1).T\t',[3]],['deMO weST',[3,4]],['站点',[5]],
    ['ReadME',[1,6]],['  \t ',[0,1,2,3,4,5,6,7]],['Final  Copy',[]],['.*',[]],
    ['task-3',[]],['session-',[]],['模拟写入中断',[]],['failed',[]],['upload',[]],
  ]) {
    assert.deepEqual(transferList(rows,query,'all','all').matches,indices.map(i=>rows[i]),query)
  }
})

test('each direction keeps the original order across phases',()=>{
  for (const [direction,indices] of [['upload',[0,2,4,6]],['download',[1,3,5,7]]]) {
    const {counts,matches} = transferList(rows,'','all',direction)
    assert.deepEqual(counts,totals)
    assert.deepEqual(matches,indices.map(i=>rows[i]))
  }
})

test('query, phase and direction intersect without reducing counts even for zero matches',()=>{
  for (const [query,phase,direction,indices] of [
    [' RePoRt ','failed','upload',[4]],['report','failed','download',[7]],
    ['demo','waiting','upload',[0,6]],['east','failed','upload',[]],['report','running','download',[]],
  ]) {
    const {counts,matches} = transferList(rows,query,phase,direction)
    assert.deepEqual(counts,totals)
    assert.deepEqual(matches,indices.map(i=>rows[i]))
  }
})

test('hidden conflict hint counts only excluded conflicts, including those on other connections',()=>{
  for (const [query,phase,direction,hidden] of [
    ['readme','waiting','all',0],['','all','upload',1],['east','all','all',1],
    ['','completed','all',2],['missing','all','all',2],['east','waiting','upload',2],
  ]) {
    assert.equal(transferList(rows,query,phase,direction).hiddenConflicts,hidden)
  }
  const next = rows.map(row=>row.conflict ? {...row,conflict:false,phase:'cancelled'} : row)
  const result = transferList(next,'missing','waiting','all')
  assert.equal(result.hiddenConflicts,0)
  assert.deepEqual(result.counts,{...totals,waiting:1,cancelled:3})
})

test('empty queue has zero counts, no rows and no hidden conflicts',()=>{
  assert.deepEqual(transferList([],'file','failed','upload'),{
    counts:{all:0,waiting:0,running:0,completed:0,failed:0,cancelled:0},matches:[],hiddenConflicts:0,
  })
})
