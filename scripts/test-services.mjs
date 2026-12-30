import test from 'node:test'
import assert from 'node:assert/strict'
import {serviceList,serviceState} from '../src/serviceList.ts'

const units = [
  ['Stream@blue','active','running','同步 Gateway'],
  ['beacon','failed','failed','同步作业'],
  ['shuttle','inactive','dead','队列'],
  ['init','active','exited','一次性'],
  ['ferry','activating','auto-restart',''],
  ['port','deactivating','stop',''],
].map(([name,active,sub,description])=>({name:name+'.service',active,sub,description,load:'loaded'}))

test('only active/running is running, exited and transitional states stay separate',()=>{
  assert.deepEqual(units.map(serviceState),['running','failed','stopped','other','other','other'])
  assert.equal(serviceState({...units[0],active:'reloading'}),'other')
  assert.equal(serviceState({...units[1],sub:'dead'}),'failed')
  assert.equal(serviceState({...units[2],load:'masked'}),'stopped')
})

test('search is a trimmed literal substring of name or description only',()=>{
  for (const [q,expected] of [['  stREAM@b ',[0]],['gateWAY',[0]],['同步',[0,1]],['  ',[0,1,2,3,4,5]],
    ['.service$' ,[]],['loaded',[]],['failed',[]],['dead',[]]]) {
    assert.deepEqual(serviceList(units,q,'all').matches,expected.map(i=>units[i]),q)
  }
})

test('status and search intersect while all counts reflect the complete snapshot',()=>{
  const totals = {all:6,running:1,failed:1,stopped:1,other:3}
  for (const [filter,n] of Object.entries(totals)) {
    const {matches,counts} = serviceList(units,'',filter)
    assert.equal(matches.length,n)
    assert.deepEqual(counts,totals)
  }
  assert.deepEqual(serviceList(units,'同步','failed'),{counts:totals,matches:[units[1]]})
  assert.deepEqual(serviceList(units,'同步','stopped'),{counts:totals,matches:[]})
})

test('empty service snapshots yield zero counts and no rows',()=>{
  assert.deepEqual(serviceList([],'test','running'),{
    counts:{all:0,running:0,failed:0,stopped:0,other:0},matches:[],
  })
})
