import assert from 'node:assert/strict'
import test from 'node:test'
import {address,blank,pinned} from '../src/api.ts'
import {fingerprintCsv,fingerprintJson,fingerprintList} from '../src/fingerprintList.ts'
import {nextFingerprintSort,sortFingerprints} from '../src/fingerprintSort.ts'

const pin = 'SHA256:'+'A'.repeat(43)
const columns = ['name','address','status']

function row(name,patch={}) {
  const profile = Object.freeze({...blank,id:name,name,username:'demo',host:'edge.example.test',...patch})
  return Object.freeze({profile,address:address(profile),fixed:pinned(profile)})
}

const rows = Object.freeze([
  row('db10',{fingerprint:pin}),
  row('db2',{fingerprint:'invalid-raw-text'}),
  row('db6',{host:'2001:db8::2',port:2200}),
  row('db1',{fingerprint:pin,host:'2001:db8::2'}),
  row('db7',{fingerprint:''}),
  row('db3',{fingerprint:undefined}),
])
const ids = list=>list.map(({profile})=>profile.id)
const ordered = (list,column,descending=false)=>ids(sortFingerprints(list,{column,descending}))

test('默认与恢复原序保留快照或匹配行顺序，主动排序只重排副本',()=>{
  const original = ['db10','db2','db6','db1','db7','db3']
  assert.deepEqual(ids(sortFingerprints(rows,null)),original)
  const {matches} = fingerprintList(rows,'edge','all')
  for (const column of columns) {
    for (const descending of [false,true]) {
      const result = sortFingerprints(rows,{column,descending})
      assert.notEqual(result,rows)
      assert.equal(result.length,rows.length)
      assert.ok(result.every(item=>rows.includes(item)))
      sortFingerprints(matches,{column,descending})
    }
  }
  assert.deepEqual(ids(sortFingerprints(matches,null)),['db10','db2','db7','db3'])
  assert.deepEqual(ids(rows),original)
})

test('首次点击升序，再次点击反转，换键从升序开始',()=>{
  for (const column of columns) {
    const asc = Object.freeze(nextFingerprintSort(null,column))
    const desc = nextFingerprintSort(asc,column)
    assert.deepEqual(asc,{column,descending:false})
    assert.deepEqual(desc,{column,descending:true})
    assert.deepEqual(nextFingerprintSort(desc,column),asc)
    for (const other of columns.filter(key=>key!==column)) {
      assert.deepEqual(nextFingerprintSort(desc,other),{column:other,descending:false})
    }
  }
})

test('连接名按数字段自然升降序，中文名称同样处理',()=>{
  assert.deepEqual(ordered(rows,'name'),['db1','db2','db3','db6','db7','db10'])
  assert.deepEqual(ordered(rows,'name',true),['db10','db7','db6','db3','db2','db1'])
  assert.deepEqual(ordered([row('节点10'),row('节点2')],'name'),['节点2','节点10'])
})

test('登录地址包含用户名，先比较用户再比较主机与端口，同址双向均按连接名升序',()=>{
  const list = [
    row('z',{host:'192.0.2.2'}),row('b',{host:'192.0.2.10'}),
    row('a',{host:'192.0.2.2'}),row('last',{username:'viewer',host:'192.0.2.1'}),
    row('first',{username:'admin',host:'z.example.test'}),
  ]
  assert.deepEqual(ordered(list,'address'),['first','a','z','b','last'])
  assert.deepEqual(ordered(list,'address',true),['last','b','a','z','first'])
})

test('同一主机的端口按数值排序，覆盖 1、22、100 和 65535',()=>{
  const list = [65535,100,1,22].map(port=>row('p'+(65536-port),{port,id:String(port)}))
  assert.deepEqual(ordered(list,'address'),['1','22','100','65535'])
  assert.deepEqual(ordered(list,'address',true),['65535','100','22','1'])
})

test('IPv6 保留方括号和内部冒号，缺用户名使用面板占位文字',()=>{
  const list = [
    row('a',{username:'',host:'2001:db8::10'}),
    row('b',{username:'',host:'2001:db8::2',port:100}),
    row('c',{username:'',host:'2001:db8::2',port:22}),
  ]
  assert.equal(list[1].address,'待填用户名@[2001:db8::2]:100')
  assert.deepEqual(ordered(list,'address'),['c','b','a'])
  assert.deepEqual(ordered(list,'address',true),['a','b','c'])
  const {matches} = fingerprintList(list,' [2001:DB8::2]: ','all')
  assert.deepEqual(ordered(matches,'address'),['c','b'])
})

test('固定状态升序为已固定、未固定、格式异常，降序反转分组，组内始终按连接名升序',()=>{
  assert.deepEqual(ordered(rows,'status'),['db1','db10','db3','db6','db2','db7'])
  assert.deepEqual(ordered(rows,'status',true),['db2','db7','db3','db6','db1','db10'])
})

test('非布尔的核验结果视为未知，升降序均留在末尾并按连接名升序',()=>{
  const list = [
    {...row('z',{fingerprint:pin}),fixed:'pending'},row('c',{fingerprint:pin}),
    {...row('a'),fixed:undefined},row('b'),row('d',{fingerprint:'malformed'}),
    {...row('y'),fixed:null},
  ]
  assert.deepEqual(ordered(list,'status'),['c','b','d','a','y','z'])
  assert.deepEqual(ordered(list,'status',true),['d','b','c','a','y','z'])
})

test('同键同名保留输入顺序和独立连接，不按 ID 重排或合并',()=>{
  const list = [row('重复',{id:'z'}),row('重复',{id:'a'}),row('重复',{id:'m'})]
  for (const column of columns) {
    for (const descending of [false,true]) {
      assert.deepEqual(ordered(list,column,descending),['z','a','m'])
      assert.deepEqual(ordered([...list].reverse(),column,descending),['m','a','z'])
    }
  }
})

test('有效指纹搜索与状态筛选取交集，排序不影响隐藏的格式异常计数',()=>{
  const {matches,counts} = fingerprintList(rows,' sha256:aaa ','pinned')
  assert.deepEqual(ordered(matches,'name'),['db1','db10'])
  assert.deepEqual(counts,{all:6,pinned:2,missing:2,invalid:2})
  assert.deepEqual(fingerprintList(rows,'invalid-raw-text','all').matches,[])
})

test('排序沿用面板的严格核验，畸形指纹仍不参与搜索或导出',()=>{
  for (const fingerprint of [pin+'=',pin.toLowerCase(),pin.slice(0,-1)+'B',' '+pin]) {
    const list = [row('a',{fingerprint}),row('b'),row('c',{fingerprint:pin})]
    assert.deepEqual(ordered(list,'status'),['c','b','a'])
    assert.deepEqual(ids(fingerprintList(list,'sha256:','all').matches),['c'])
    const sorted = sortFingerprints(list,{column:'status',descending:true})
    assert.equal(JSON.parse(fingerprintJson(sorted))[0].fingerprint,null)
    assert.equal(fingerprintCsv(sorted).split('\r\n')[1],'a,edge.example.test,22,格式异常,')
  }
})

test('JSON 和 CSV 仅按排序后的匹配行写出五个字段，缺失与异常仍分别标注',()=>{
  const {matches} = fingerprintList(rows,'edge','all')
  const sorted = sortFingerprints(matches,{column:'status',descending:true})
  const fields = [['db2','格式异常',null],['db7','格式异常',null],['db3','未固定',null],['db10','已固定',pin]]
  assert.deepEqual(JSON.parse(fingerprintJson(sorted)),fields.map(([name,status,fingerprint])=>({
    name,host:'edge.example.test',port:22,status,fingerprint,
  })))
  assert.equal(fingerprintCsv(sorted),'name,host,port,status,fingerprint\r\n'+
    fields.map(([name,status,fingerprint])=>[name,'edge.example.test',22,status,fingerprint].join(',')+'\r\n').join(''))
})

test('空数组和零匹配支持原序与所有键双向排序',()=>{
  for (const list of [Object.freeze([]),fingerprintList(rows,':2200','pinned').matches]) {
    assert.deepEqual(sortFingerprints(list,null),[])
    for (const column of columns) {
      for (const descending of [false,true]) {
        assert.deepEqual(sortFingerprints(list,{column,descending}),[])
      }
    }
  }
})

test('刷新快照后沿用当前方向，单条匹配保持原对象，恢复原序使用新快照',()=>{
  const sort = {column:'status',descending:true}
  const single = fingerprintList(rows,':2200','missing').matches
  assert.equal(sortFingerprints(single,sort)[0],rows[2])
  const updated = [row('db6',{fingerprint:pin}),row('db1')]
  assert.deepEqual(ids(sortFingerprints(updated,sort)),['db1','db6'])
  assert.deepEqual(ids(sortFingerprints(updated,null)),['db6','db1'])
})
