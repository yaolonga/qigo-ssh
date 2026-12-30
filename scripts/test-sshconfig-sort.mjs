import assert from 'node:assert/strict'
import test from 'node:test'
import {nextSort,sortSshConfig,sshConfigColumns} from '../src/sshConfigSort.ts'
import {sshConfigCsv,sshConfigFilters,sshConfigSummary} from '../src/sshConfigSummary.ts'

const columns = ['name','host','status']
const row = (line,patch={})=>Object.freeze({
  line,name:'节点'+line,host:'node'+line+'.invalid',port:22,username:'demo',
  aliases:[],key:false,jump:null,warnings:[],requested:true,blocked:null,...patch,
})
const preview = rows=>Object.freeze(sshConfigSummary(rows).matches.map(Object.freeze))
const indices = matches=>matches.map(match=>match.index)
const order = (matches,column,descending=false)=>indices(sortSshConfig(matches,{column,descending}))

test('默认及恢复原序保留传入顺序，显式排序仅重排副本，保留原始下标和行对象',()=>{
  const rows = Object.freeze([row(10),row(3,{requested:false}),row(2),row(1)])
  const {matches} = sshConfigSummary(rows,'ready')
  Object.freeze(matches)
  assert.deepEqual(indices(sortSshConfig(matches)),[0,2,3])
  for (const column of columns) {
    for (const descending of [false,true]) {
      const result = sortSshConfig(matches,{column,descending})
      assert.notEqual(result,matches)
      assert.deepEqual(indices(result).sort(),[0,2,3])
      for (const match of result) {
        assert.ok(matches.includes(match))
        assert.equal(match.row,rows[match.index])
      }
    }
  }
  assert.deepEqual(indices(sortSshConfig(matches,null)),[0,2,3])
})

test('三键首次及换键升序，同键反转，再点恢复升序',()=>{
  assert.deepEqual(Object.keys(sshConfigColumns),columns)
  for (const column of columns) {
    const asc = Object.freeze(nextSort(null,column))
    const desc = Object.freeze(nextSort(asc,column))
    assert.deepEqual(asc,{column,descending:false})
    assert.deepEqual(desc,{column,descending:true})
    assert.deepEqual(nextSort(desc,column),asc)
    for (const other of columns.filter(key=>key!==column)) {
      assert.deepEqual(nextSort(desc,other),{column:other,descending:false})
    }
  }
})

test('别名取最终名称，多个数字段及重命名后缀按数值比较，忽略其他别名',()=>{
  const matches = preview([
    row(1,{name:'节点2 (10)',aliases:['a'],warnings:['已重命名']}),
    row(2,{name:'节点10 (1)'}),
    row(3,{name:'节点2 (2)',aliases:['z'],warnings:['已重命名']}),
    row(4,{name:'节点1'}),
  ])
  assert.deepEqual(order(matches,'name'),[3,2,0,1])
  assert.deepEqual(order(matches,'name',true),[1,0,2,3])
})

test('主机按地址中的数字段排序，同主机不比较用户名、端口或名称',()=>{
  const matches = preview([
    row(8,{host:'192.0.2.10',port:2222,username:'z'}),
    row(6,{host:'192.0.2.2'}),
    row(3,{host:'192.0.2.10',port:22,username:'a'}),
    row(1,{host:'192.0.2.100'}),
  ])
  assert.deepEqual(order(matches,'host'),[1,0,2,3])
  assert.deepEqual(order(matches,'host',true),[3,0,2,1])
})

for (const column of ['name','host']) {
  test(column+' 忽略大小写，等值数字段及重复值双向保序',()=>{
    const matches = preview(['web10','WEB02','web2','web1','web2'].map((v,i)=>row(10-i,{[column]:v})))
    assert.deepEqual(order(matches,column),[3,1,2,4,0])
    assert.deepEqual(order(matches,column,true),[0,1,2,4,3])
  })

  test(column+' 为空、空白、缺失或类型异常时稳定置尾，降序不翻转末尾组',()=>{
    const matches = preview(['',null,'node2',' \t　',undefined,'node10',42].map((v,i)=>row(i+1,{[column]:v})))
    assert.deepEqual(order(matches,column),[2,5,0,1,3,4,6])
    assert.deepEqual(order(matches,column,true),[5,2,0,1,3,4,6])
  })
}

test('状态复用汇总判定，升序跟随筛选菜单，降序只反转组序，警告不影响组内顺序',()=>{
  const matches = preview([
    row(9,{blocked:'配置无效',requested:false}),
    row(7,{warnings:['自动重命名']}),
    row(5,{requested:false}),
    row(4,{blocked:'连接名称重复',requested:false}),
    row(3,{blocked:'地址、端口和用户名重复',warnings:['提示']}),
    row(2),
    row(1,{blocked:'未选跳板'}),
  ])
  const ascending = sortSshConfig(matches,{column:'status',descending:false})
  assert.deepEqual([...new Set(ascending.map(m=>m.status))],Object.keys(sshConfigFilters).slice(1))
  assert.deepEqual(indices(ascending),[1,5,3,4,0,6,2])
  assert.deepEqual(order(matches,'status',true),[2,0,6,3,4,1,5])
})

test('缺失或未知状态始终在四类之后，排序不重新推断勾选状态',()=>{
  const matches = ['','blocked',undefined,'ready','other',null,'unselected','conflict']
    .map((status,index)=>({status,index,row:row(index+1)}))
  assert.deepEqual(order(matches,'status'),[3,7,1,6,0,2,4,5])
  assert.deepEqual(order(matches,'status',true),[6,1,7,3,0,2,4,5])
})

test('状态和警告交集先排序后分页，保留隐藏可导入项，七列 CSV 覆盖全部匹配页',()=>{
  const rows = Array.from({length:164},(_,i)=>row(i+1,{requested:i!==163,warnings:i%2 ? ['提示一','提示二'] : []}))
  const {counts,matches} = sshConfigSummary(rows,'ready',true)
  const sorted = sortSshConfig(matches,{column:'name',descending:true})
  assert.deepEqual(counts,{all:164,ready:163,conflict:0,blocked:0,unselected:1,skipped:1,warned:82})
  assert.equal(sorted.length,81)
  assert.equal(sorted[0].index,161)
  assert.equal(sorted[80].index,1)
  assert.equal(sorted[80].row,rows[1])
  const lines = Array.from({length:81},(_,i)=>{
    const n = 162-2*i
    return '节点'+n+',node'+n+'.invalid,22,demo,可导入,2,'+n
  })
  assert.equal(sshConfigCsv(sorted),['名称,主机,端口,用户名,状态,警告数,行号',...lines,''].join('\r\n'))
})

test('切换冲突策略后沿用排序，按新状态与新名称导出，受阻及未勾选行仍在清单中',()=>{
  const sort = nextSort(null,'status')
  const others = [row(2,{requested:false}),row(3),row(4,{blocked:'配置无效'})]
  const before = preview([row(1,{blocked:'连接名称重复'}),...others])
  assert.deepEqual(order(before,'status'),[2,0,3,1])
  const after = preview([row(1,{name:'节点1 (1)',warnings:['已重命名']}),...others])
  const sorted = sortSshConfig(after,sort)
  assert.deepEqual(indices(sorted),[0,2,3,1])
  assert.deepEqual(sshConfigCsv(sorted).split('\r\n').slice(1,-1),[
    '节点1 (1),node1.invalid,22,demo,可导入,1,1',
    '节点3,node3.invalid,22,demo,可导入,0,3',
    '节点4,node4.invalid,22,demo,其他受阻,0,4',
    '节点2,node2.invalid,22,demo,未勾选,0,2',
  ])
})

test('空预览、筛选零匹配及单行在原序和三键双向下均安全',()=>{
  const single = preview([row(1)])
  const empty = sshConfigSummary([row(1)],'conflict').matches
  for (const sort of [null,...columns.flatMap(column=>[false,true].map(descending=>({column,descending})))]) {
    assert.deepEqual(sortSshConfig([],sort),[])
    assert.deepEqual(sortSshConfig(empty,sort),[])
    assert.deepEqual(sortSshConfig(single,sort),single)
  }
})
