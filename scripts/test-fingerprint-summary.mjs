import assert from 'node:assert/strict'
import test from 'node:test'
import {address,blank,pinned,routeFor} from '../src/api.ts'
import {fingerprintCsv,fingerprintJson,fingerprintList} from '../src/fingerprintList.ts'
import {sortFingerprints} from '../src/fingerprintSort.ts'
import {filterFingerprintSummary,fingerprintSummary} from '../src/fingerprintSummary.ts'

const pin = 'SHA256:'+'A'.repeat(43)
const malformed = 'not-a-pin'
const all = {viaJump:false,attention:false}
const jumps = {...all,viaJump:true}
const attention = {...all,attention:true}
const both = {viaJump:true,attention:true}
const ids = rows=>rows.map(row=>row.profile.id)

function row(id,fingerprint,jumpProfileId=null,extra={}) {
  const profile = Object.freeze({...blank,id,name:id,host:'edge.example.test',username:'demo',
    fingerprint,jumpProfileId,...extra})
  return Object.freeze({profile,address:address(profile),fixed:pinned(profile)})
}

const rows = Object.freeze([
  row('gate',pin),
  row('app10',null,'gate'),
  row('app2',malformed,'app10'),
  row('app3',pin,'app10',{host:'2001:db8::1',port:2200}),
  row('app11',undefined),
  row('dev9',''),
  row('dev2',null,'gate'),
])
const totals = {
  counts:{all:7,pinned:2,missing:3,invalid:2},
  percent:{pinned:29,missing:43,invalid:29},viaJump:4,attention:5,
}

function select(input,query,status,scope,sort=null) {
  const {matches} = fingerprintList(input,query,status)
  return sortFingerprints(filterFingerprintSummary(matches,scope),sort)
}

test('空库三种占比均为零，任意开关组合均无匹配',()=>{
  const empty = Object.freeze([])
  assert.deepEqual(fingerprintSummary(empty),{
    counts:{all:0,pinned:0,missing:0,invalid:0},
    percent:{pinned:0,missing:0,invalid:0},viaJump:0,attention:0,
  })
  for (const scope of [all,jumps,attention,both]) assert.deepEqual(filterFingerprintSummary(empty,scope),[])
})

test('单一状态占 100%，同名、同地址、同指纹的不同连接分别计数',()=>{
  for (const [value,state] of [[pin,'pinned'],[null,'missing'],[malformed,'invalid']]) {
    const pair = [row('z',value),row('a',value,null,{name:'z'})]
    const summary = fingerprintSummary(pair)
    assert.deepEqual(summary.counts,{all:2,pinned:0,missing:0,invalid:0,[state]:2})
    assert.deepEqual(summary.percent,{pinned:0,missing:0,invalid:0,[state]:100})
    assert.equal(summary.attention,state==='pinned'?0:2)
  }
})

test('各状态独立四舍五入，三等分合计 99%，两个 12.5% 向上取整后合计 101%',()=>{
  const third = [row('a',pin),row('b',null),row('c',malformed)]
  assert.deepEqual(fingerprintSummary(third).percent,{pinned:33,missing:33,invalid:33})
  const eighth = third.concat(Array.from({length:5},(_,i)=>row(String(i),'')))
  assert.deepEqual(fingerprintSummary(eighth).percent,{pinned:13,missing:13,invalid:75})
})

test('0.5% 边界前后保留实际计数，显示 0% 的非空清单仍可筛选',()=>{
  for (const [n,percent] of [[199,1],[200,1],[201,0]]) {
    const input = Array.from({length:n},(_,i)=>row(String(i),i?pin:null))
    const summary = fingerprintSummary(input)
    assert.equal(summary.percent.missing,percent)
    assert.equal(summary.percent.pinned,n===199?99:100)
    assert.equal(summary.attention,1)
    assert.deepEqual(ids(filterFingerprintSummary(input,attention)),['0'])
  }
})

test('仅 null 或缺失为未固定，存储格式仍严格检查大小写、填充、空白和尾位',()=>{
  const invalid = ['',malformed,pin+'=',pin.toLowerCase(),' '+pin,pin+'\n',pin.slice(0,-1)+'B',pin.replace('A','-')]
  const input = [row('ok',pin),row('missing',null),row('absent',undefined),...invalid.map((v,i)=>row(String(i),v))]
  const summary = fingerprintSummary(input)
  assert.deepEqual(summary.counts,{all:11,pinned:1,missing:2,invalid:8})
  assert.deepEqual(summary.counts,fingerprintList(input,'','all').counts)
  assert.equal(summary.attention,10)
  assert.deepEqual(ids(select(input,'sha256:','all',all)),['ok'])
  assert.deepEqual(select(input,'sha256:','all',attention),[])
})

test('非布尔核验结果按异常计入写入保护，不因真值或缺少原文算成已固定或未固定',()=>{
  const unexpected = [undefined,null,0,1,'pending','false',{},NaN]
  const input = unexpected.map((fixed,i)=>({...row(String(i),i%2?pin:null),fixed}))
  assert.deepEqual(fingerprintSummary(input),{
    counts:{all:8,pinned:0,missing:0,invalid:8},
    percent:{pinned:0,missing:0,invalid:100},viaJump:0,attention:8,
  })
  assert.deepEqual(filterFingerprintSummary(input,attention),input)
})

test('汇总只含数字，清单去掉已固定项，不保留连接、跳板或指纹原文',()=>{
  const summary = fingerprintSummary(rows)
  assert.deepEqual(summary,totals)
  assert.deepEqual(ids(filterFingerprintSummary(rows,attention)),['app10','app2','app11','dev9','dev2'])
  for (const value of [pin,malformed,'edge.example.test','demo','gate','app10']) {
    assert.ok(!JSON.stringify(summary).includes(value))
  }
})

test('多级跳板每条连接计一次，目标状态独立于中间跳的未固定状态',()=>{
  const index = new Map(rows.map(({profile})=>[profile.id,profile]))
  assert.deepEqual(ids(filterFingerprintSummary(rows,jumps)),['app10','app2','app3','dev2'])
  const [target] = select(rows,'','pinned',jumps)
  const path = routeFor(target.profile,index)
  assert.deepEqual(path.map(p=>p.id),['gate','app10','app3'])
  assert.deepEqual(path.map(pinned),[true,false,true])
  assert.equal(fingerprintSummary(rows).viaJump,4)
  assert.deepEqual(ids(filterFingerprintSummary(rows,both)),['app10','app2','dev2'])
})

test('经跳板按配置计数，空引用不计，同一缺失引用按连接分计且无需解链',()=>{
  const input = [row('a',pin),row('b',null,''),row('c',null,'gone'),row('d',pin,'gone'),
    row('e',pin,null,{jumpProfileId:undefined})]
  assert.equal(fingerprintSummary(input).viaJump,2)
  assert.deepEqual(ids(filterFingerprintSummary(input,jumps)),['c','d'])
  assert.deepEqual(ids(filterFingerprintSummary(input,both)),['c'])
})

test('搜索、状态和两个开关取交集，登录地址与有效指纹片段仍可搜索',()=>{
  for (const [query,status,scope,expected] of [
    ['  ApP  ','all',both,['app10','app2']],
    ['app','missing',both,['app10']],
    ['app','missing',attention,['app10','app11']],
    ['demo@EDGE','invalid',both,['app2']],
    ['[2001:DB8::1]:2200','pinned',jumps,['app3']],
    ['sha256:aaa','pinned',jumps,['app3']],
    ['','pinned',attention,[]],
    ['app','pinned',both,[]],
    [malformed,'invalid',all,[]],
  ]) {
    assert.deepEqual(ids(select(rows,query,status,scope)),expected)
    assert.deepEqual(fingerprintSummary(rows),totals)
  }
})

test('未知筛选值不退回全部，零匹配时全量异常计数和导出边界不变',()=>{
  for (const status of ['unknown','__proto__','constructor',null,1]) {
    const result = select(rows,'',status,both)
    assert.deepEqual(result,[])
    assert.equal(fingerprintJson(result),'[]')
    assert.equal(fingerprintCsv(result),'name,host,port,status,fingerprint\r\n')
    assert.equal(fingerprintSummary(rows).counts.invalid,2)
  }
})

test('隐藏全部异常时导入与重置所用计数仍为 2，清除筛选保留排序和原数组',()=>{
  const sort = {column:'name',descending:true}
  const matched = select(rows,'app','pinned',jumps,sort)
  assert.deepEqual(ids(matched),['app3'])
  assert.equal(fingerprintSummary(matched).counts.invalid,0)
  assert.equal(fingerprintSummary(rows).counts.invalid,2)
  assert.deepEqual(ids(select(rows,'','all',all,sort)),['gate','dev9','dev2','app11','app10','app3','app2'])
  assert.equal(filterFingerprintSummary(rows,all),rows)
  assert.deepEqual(ids(rows),['gate','app10','app2','app3','app11','dev9','dev2'])
})

test('JSON 和 CSV 仅写出排序后的交集，清单中两种状态均无指纹原文',()=>{
  const matched = select(rows,'app','all',both,{column:'name',descending:false})
  assert.deepEqual(ids(matched),['app2','app10'])
  assert.deepEqual(JSON.parse(fingerprintJson(matched)),[
    {name:'app2',host:'edge.example.test',port:22,status:'格式异常',fingerprint:null},
    {name:'app10',host:'edge.example.test',port:22,status:'未固定',fingerprint:null},
  ])
  assert.equal(fingerprintCsv(matched),'name,host,port,status,fingerprint\r\n'+
    'app2,edge.example.test,22,格式异常,\r\napp10,edge.example.test,22,未固定,\r\n')
})

test('刷新替换整批数据，保留的筛选可先归零再恢复，旧异常不残留',()=>{
  const clean = Object.freeze([row('gate',pin),row('app2',pin,'gate')])
  for (const [snapshot,expected,invalid] of [[rows,['app2'],2],[clean,[],0],[rows,['app2'],2]]) {
    assert.deepEqual(ids(select(snapshot,'app','invalid',both)),expected)
    assert.equal(fingerprintSummary(snapshot).counts.invalid,invalid)
  }
  assert.equal(fingerprintSummary(clean).attention,0)
})

test('2,048 条连接的全量汇总与交集分离，逐行核对滚动区外的两种降序导出',()=>{
  const input = Object.freeze(Array.from({length:2048},(_,i)=>
    row('node'+i,[pin,null,malformed,undefined][i%4],i%8>=4?'node0':null,
      {username:i%16<8?'reader':'demo'})))
  const summary = fingerprintSummary(input)
  assert.deepEqual(summary,{
    counts:{all:2048,pinned:512,missing:1024,invalid:512},
    percent:{pinned:25,missing:50,invalid:25},viaJump:1024,attention:1536,
  })
  const matched = select(input,' READER@ ','all',both,{column:'name',descending:true})
  const json = JSON.parse(fingerprintJson(matched))
  const csv = fingerprintCsv(matched).trimEnd().split('\r\n').slice(1)
  assert.equal(matched.length,384)
  assert.equal(json.length,384)
  assert.equal(csv.length,384)
  for (let i=0;i<384;i++) {
    const name = 'node'+((127-Math.floor(i/3))*16+7-i%3)
    const status = i%3===1?'格式异常':'未固定'
    assert.equal(matched[i].profile.name,name)
    assert.deepEqual(json[i],{name,host:'edge.example.test',port:22,status,fingerprint:null})
    assert.equal(csv[i],name+',edge.example.test,22,'+status+',')
  }
})
