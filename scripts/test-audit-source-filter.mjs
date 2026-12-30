import test from 'node:test'
import assert from 'node:assert/strict'
import {auditCategories} from '../src/api.ts'
import {allAudits, auditSource, auditSourceKey, filterAudit} from '../src/auditFilter.ts'

process.env.TZ = 'America/New_York'
const now = new Date(2026,2,11,12,30,0).getTime()
const base = {
  timestamp:now,source:'desktop',processId:1432,category:'terminal',action:'connect',
  serverId:'demo-7',serverName:'Demo East',success:true,summary:'建立终端连接',
}
const event = patch=>({...base,...patch})
const match = (events,patch={})=>filterAudit(events,{...allAudits,...patch},now,auditCategories)

test('source labels and keys keep MCP separate and classify unknown values as desktop',()=>{
  const desktop = event({source:'desktop'})
  const mcp = event({source:'mcp'})
  const unknown = event({source:'future'})
  assert.equal(auditSourceKey(desktop),'desktop')
  assert.equal(auditSourceKey(mcp),'mcp')
  assert.equal(auditSourceKey(unknown),'desktop')
  assert.equal(auditSource(desktop),'桌面端')
  assert.equal(auditSource(mcp),'MCP')
  assert.equal(auditSource(unknown),'桌面端')
})

test('all, desktop and MCP source filters preserve snapshot order',()=>{
  const rows = [event({serverId:'desktop-1'}),event({source:'mcp',serverId:'mcp-1'}),
    event({source:'future',serverId:'unknown-1'}),event({source:'mcp',serverId:'mcp-2'})]
  assert.deepEqual(match(rows),rows)
  assert.deepEqual(match(rows,{source:'desktop'}),[rows[0],rows[2]])
  assert.deepEqual(match(rows,{source:'mcp'}),[rows[1],rows[3]])
})

test('source intersects with result, keyword and the other existing dimensions',()=>{
  const rows = [
    event({source:'mcp',success:false,serverName:'MCP East',summary:'部署失败'}),
    event({source:'desktop',success:false,serverName:'MCP East',summary:'部署失败'}),
    event({source:'mcp',success:true,serverName:'MCP West',summary:'部署成功'}),
    event({source:'mcp',category:'connection',success:false,serverName:'MCP East',summary:'部署失败'}),
  ]
  const filters = {source:'mcp',category:'terminal',action:'connect',result:'failed',query:' east '}
  assert.deepEqual(match(rows,filters),[rows[0]])
  assert.deepEqual(match(rows,{...filters,result:'success'}),[])
  assert.deepEqual(match(rows,{...filters,source:'desktop'}),[rows[1]])
  assert.deepEqual(match(rows,{...filters,query:'west'}),[])
})

test('empty snapshots and unmatched source filters return an empty array',()=>{
  assert.deepEqual(match([],{source:'desktop'}),[])
  assert.deepEqual(match([event({source:'mcp'})],{source:'desktop'}),[])
  assert.deepEqual(match([event({source:'future'})],{source:'mcp'}),[])
})

