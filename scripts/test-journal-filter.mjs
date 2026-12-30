import assert from 'node:assert/strict'
import test from 'node:test'
import {
  filterJournalLines,
  journalLevel,
  journalLevelCounts,
  journalLevels,
} from '../src/journalFilter.ts'

const stamp = '1970-01-01T00:00:00.000Z '
const row = message => stamp + message

test('recognizes explicit level markers case-insensitively, including brackets',()=>{
  assert.equal(journalLevel(row('[ERROR] disk full')),'error')
  assert.equal(journalLevel(row('error: disk full')),'error')
  assert.equal(journalLevel(row('WARN [a.b] retrying')),'warn')
  assert.equal(journalLevel(row('[warning] retrying')),'warn')
  assert.equal(journalLevel(row('Info service started')),'info')
  assert.equal(journalLevel(row('[DEBUG] socket details')),'debug')
  assert.equal(journalLevel('[debug] raw message'),'debug')
})

test('does not infer a level from arbitrary message text',()=>{
  for (const line of [
    row('normal INFO text'),
    row('information is ready'),
    row('ERRORish value'),
    row('[TRACE] low-level detail'),
    row('<3> priority is part of the message'),
    row('warned about a stale cache'),
    row(''),
  ]) assert.equal(journalLevel(line),'unknown',line)
})

test('counts levels over the complete snapshot and handles empty input',()=>{
  const lines = [row('[ERROR] failed'),row('WARN retry'),row('INFO ready'),row('[DEBUG] details'),row('plain'),row('WARN retry')]
  assert.deepEqual(journalLevelCounts(lines),{error:1,warn:2,info:1,debug:1,unknown:1})
  assert.deepEqual(journalLevelCounts([]),{error:0,warn:0,info:0,debug:0,unknown:0})
  assert.deepEqual(journalLevels,['error','warn','info','debug','unknown'])
})

test('keyword and level selections form an intersection while preserving rows',()=>{
  const lines = [row('[ERROR] Disk full'),row('WARN disk retry'),row('INFO disk ready'),row('INFO network ready')]
  assert.deepEqual(filterJournalLines(lines,' disk ',['error','warn','info']),[lines[0],lines[1],lines[2]])
  assert.deepEqual(filterJournalLines(lines,'DISK',new Set(['error','warn'])),[lines[0],lines[1]])
  assert.deepEqual(filterJournalLines(lines,'',new Set(['unknown'])),[])
  assert.deepEqual(filterJournalLines(lines,'network',['info']),[lines[3]])
  assert.deepEqual(filterJournalLines(lines,'disk',[]),[])
  assert.deepEqual(lines,[row('[ERROR] Disk full'),row('WARN disk retry'),row('INFO disk ready'),row('INFO network ready')])
})
