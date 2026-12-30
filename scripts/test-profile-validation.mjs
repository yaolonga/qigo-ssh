import assert from 'node:assert/strict'
import test from 'node:test'
import { blank } from '../src/api.ts'
import { validateProfile } from '../src/profileValidation.ts'

const sample = Object.freeze({
  ...blank,id:'fixture',name:'测试连接',host:'node.example.invalid',username:'demo',
  tags:Object.freeze(['原标签']),favorite:true,lastUsedAt:100,
})

function valid(fields={}, text='') {
  const {issues,profile} = validateProfile({...sample,...fields},text)
  assert.deepEqual(issues,[])
  assert.ok(profile)
  return profile
}

function invalid(fields, text, field, message) {
  const result = validateProfile({...sample,...fields},text)
  assert.deepEqual(result.issues,[{field,message}])
  assert.equal(result.profile,null)
}

test('新建时同时指出三个必填项，只有空白也视为空值',()=>{
  for (const value of ['', ' \t　']) {
    const {issues,profile} = validateProfile({...blank,name:value,host:value,username:value},'')
    assert.deepEqual(issues,[
      {field:'name',message:'请填写连接名称'},
      {field:'host',message:'请填写主机地址'},
      {field:'username',message:'请填写用户名'},
    ])
    assert.equal(profile,null)
  }
})

test('主机去掉首尾空白后拒绝内部空白、斜杠和 @',()=>{
  for (const separator of [' ','\t','\n','\u00a0','　','/','@']) {
    invalid({host:' a'+separator+'b '},'','host','主机地址不能包含空白字符、/ 或 @')
  }
})

test('主机保留 IPv6 和原有宽松格式，名称和用户名仍可含内部空格、/ 与 @',()=>{
  for (const host of ['2001:db8::1','node_01.example.invalid','192.0.2.1']) {
    const profile = valid({name:' A / B ',host:'\t'+host+'　',username:' a b@example.invalid '})
    assert.equal(profile.host,host)
    assert.equal(profile.name,'A / B')
    assert.equal(profile.username,'a b@example.invalid')
  }
})

test('端口接受 1、65535 和区间内的整数',()=>{
  for (const port of [1,22,65535]) assert.equal(valid({port}).port,port)
})

test('端口拒绝 0、负数、65536、非整数和非有限值',()=>{
  for (const port of [0,-1,65536,1.5,NaN,Infinity,-Infinity]) {
    invalid({port},'','port','端口须为 1–65535 的整数')
  }
})

test('分组按去掉首尾空白后的 UTF-8 字节数接受 64、拒绝 65',()=>{
  for (const group of ['a'.repeat(64),'组'.repeat(20)+'🌐']) {
    assert.equal(valid({group:'　'+group+' '}).group,group)
    invalid({group:group+'a'},'','group','分组名称不能超过 64 个 UTF-8 字节')
  }
})

test('每个标签分别按 UTF-8 字节数接受 32、拒绝 33，检查包含末项',()=>{
  for (const tag of ['a'.repeat(32),'标'.repeat(10)+'ab','🌐'.repeat(8)]) {
    assert.deepEqual(valid({},'first， '+tag+'　').tags,['first',tag])
    invalid({},'first,'+tag+'a','tags','单个标签不能超过 32 个 UTF-8 字节')
  }
})

test('中英文逗号混用时忽略空项，区分大小写精确去重并保持首次顺序',()=>{
  const profile = valid({group:'  A  B　'},' Web, Web，web, ，A  B, A B,,Web，')
  assert.equal(profile.group,'A  B')
  assert.deepEqual(profile.tags,['Web','web','A  B','A B'])
})

test('16 个标签全部保留，第 17 个即使重复或留空也会超限',()=>{
  const tags = Array.from({length:16},(_,i)=>'tag'+i)
  const text = tags.join('，')
  assert.deepEqual(valid({},text).tags,tags)
  for (const extra of [',extra','，tag0',',','， ']) {
    invalid({},text+extra,'tags','每条连接最多 16 个标签')
  }
})

test('全空项或完全相同的标签也按原始分隔项计数',()=>{
  for (const tag of ['','same']) {
    const text = Array(16).fill(tag).join(',')
    assert.deepEqual(valid({},text).tags,tag ? [tag] : [])
    invalid({},text+'，'+tag,'tags','每条连接最多 16 个标签')
  }
})

test('分组和标签在去空白前分别拒绝换行、控制字符、行段分隔符与孤立代理码元',()=>{
  const message = '分组和标签不能包含换行或控制字符'
  for (const char of ['\n','\r','\t','\0','\u007f','\u0085','\u2028','\u2029','\ud800','\udfff']) {
    invalid({group:char+'组'},'ok','group',message)
    invalid({group:'ok'},'a,标签'+char,'tags',message)
  }
})

test('同一字段优先提示标签数量或控制字符，其他字段仍独立报告',()=>{
  const bad = {name:' ',host:'a/b',port:0,username:'',group:'组'.repeat(22)+'\t'}
  const {issues,profile} = validateProfile({...sample,...bad},','.repeat(16)+'\t')
  assert.deepEqual(issues.map(issue=>issue.field),['name','host','port','username','group','tags'])
  assert.equal(issues[4].message,'分组和标签不能包含换行或控制字符')
  assert.equal(issues[5].message,'每条连接最多 16 个标签')
  assert.equal(profile,null)
})

test('清空可选项会移除原标签，兼容缺失的分组',()=>{
  for (const group of ['　 ',undefined]) {
    const profile = valid({group},'')
    assert.equal(profile.group,'')
    assert.deepEqual(profile.tags,[])
  }
})

test('合法输入生成独立保存副本，不修改原连接或无关属性',()=>{
  const original = Object.freeze({...sample,name:' Demo ',group:' 研发组 ',jumpProfileId:'jump-demo'})
  const {issues,profile} = validateProfile(original,'开发，Web,开发')
  assert.deepEqual(issues,[])
  assert.notEqual(profile,original)
  assert.deepEqual(profile,{...original,name:'Demo',group:'研发组',tags:['开发','Web']})
  assert.deepEqual(original.tags,['原标签'])
})
