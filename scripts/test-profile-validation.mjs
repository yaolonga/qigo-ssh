import assert from 'node:assert/strict'
import test from 'node:test'
import { blank } from '../src/api.ts'
import { validateProfile } from '../src/profileValidation.ts'

const sample = Object.freeze({
  ...blank,id:'fixture',name:'测试连接',host:'node.example.invalid',username:'demo',
  tags:Object.freeze(['原标签']),favorite:true,lastUsedAt:100,
})
const surrogateMessage = '包含不完整的 Unicode 字符，请重新输入'
const controlMessage = '不能包含换行或控制字符'
const bidiMessage = '请移除双向文本控制符'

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

test('分组末尾的高代理和标签开头的低代理不能跨字段配对，修正一边只清除该项提示',()=>{
  for (const [high,low] of [['\ud800','\udc00'],['\udbff','\udfff'],['\ud83c','\udf10']]) {
    for (const [group,text,expected] of [
      ['组'+high,low+'标',['group','tags']],
      [high,low,['group','tags']],
      ['组',low+'标',['tags']],
      ['组'+high,'标',['group']],
    ]) {
      const result = validateProfile({...sample,group},text)
      assert.deepEqual(result.issues.map(issue=>issue.field),expected)
      assert.equal(result.profile,null)
    }
    const pair = high+low
    const result = valid({group:'组'+pair},pair+'标')
    assert.equal(result.group,'组'+pair)
    assert.deepEqual(result.tags,[pair+'标'])
  }
})

test('标签不能跨中英文分隔符拼出完整字符，跨字段反序代理也各自报错',()=>{
  for (const comma of [',','，']) {
    const {issues,profile} = validateProfile(sample,'a\ud800'+comma+'\udc00b')
    assert.deepEqual(issues.map(issue=>issue.field),['tags'])
    assert.equal(profile,null)
  }
  const {issues,profile} = validateProfile({...sample,group:'\udc00'},'\ud800')
  assert.deepEqual(issues.map(issue=>issue.field),['group','tags'])
  assert.equal(profile,null)
})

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

test('名称和用户名各按去掉首尾空白后的 UTF-8 字节数接受 128、拒绝 129',()=>{
  for (const value of ['a'.repeat(128),'字'.repeat(42)+'ab','🌐'.repeat(32)]) {
    const padded = '　'+value+'\u00a0'
    const profile = valid({name:padded,username:padded})
    assert.equal(profile.name,value)
    assert.equal(profile.username,value)
    invalid({name:value+'a'},'','name','连接名称不能超过 128 个 UTF-8 字节')
    invalid({username:value+'a'},'','username','用户名不能超过 128 个 UTF-8 字节')
  }
})

test('名称允许内部空白，用户名允许 / 和 @ 但拒绝内部空白',()=>{
  const profile = valid({name:' A / B　@ ',username:' 用户/ops@example.invalid '})
  assert.equal(profile.name,'A / B　@')
  assert.equal(profile.username,'用户/ops@example.invalid')
  for (const space of [' ','\u00a0','\u2003','　']) {
    invalid({username:'a'+space+'b'},'','username','用户名不能包含空白字符')
  }
})

test('主机保留合法的 IPv6、内嵌 IPv4、下划线、大小写和纯数字分段',()=>{
  for (const host of ['::','::1','2001:DB8::1','::ffff:192.0.2.1','1:2:3:4:5:6:7:8',
    'node_01.example.invalid','_','A-B.c_','localhost','192.0.2.1','0123.456']) {
    const profile = valid({host:'\t'+host+'　'})
    assert.equal(profile.host,host)
  }
})

test('主机名按总长 253 字节、单段 63 字节检查，拒绝空段、段首尾连字符和非法字符',()=>{
  const label = 'a'.repeat(63)
  const host = [label,label,label,'b'.repeat(61)].join('.')
  assert.equal(valid({host:' '+host+' '}).host,host)
  invalid({host:host+'c'},'','host','主机地址不能超过 253 个 UTF-8 字节')
  for (const value of [label+'b.invalid','.node','node.','x..y','a.-b','a-.b','中文','a+b','a\\b']) {
    invalid({host:value},'','host','主机名每段限 1–63 个英文字母、数字、下划线或连字符，首尾不能用连字符')
  }
})

test('拒绝主机中混入端口、方括号、作用域、重复压缩及不合法的 IPv6 分段',()=>{
  for (const host of ['node:22','192.0.2.1:22','[::1]','[::1]:22','fe80::1%eth0','1::2::3',
    '2001:db8:','1:2:3:4:5:6:7:8:9','::12345','::ffff:192.0.2.256','::ffff:192.0.2.01']) {
    invalid({host},'','host','请填写有效的 IPv6 地址，不加方括号或端口')
  }
})

test('端口接受 1、65535 和区间内的整数',()=>{
  for (const port of [1,22,65535]) assert.equal(valid({port}).port,port)
})

test('端口拒绝 0、负数、65536、非整数、非有限值和未转换的输入',()=>{
  for (const port of [0,-1,65536,1.5,65534.5,NaN,Infinity,-Infinity,'22','',null,undefined]) {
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

test('六项同时达到上限仍可保存，首尾空白不占字节额度',()=>{
  const label = 'a'.repeat(63)
  const host = [label,label,label,'b'.repeat(61)].join('.')
  const name = '🌐'.repeat(32)
  const username = '用'.repeat(42)+'ab'
  const group = '🌐'.repeat(16)
  const tags = Array.from({length:16},(_,i)=>'🌐'.repeat(7)+String(i).padStart(4,'0'))
  const profile = valid({name:' '+name,host:host+' ',port:65535,username:'　'+username,group:group+'　'},
    tags.map(tag=>' '+tag+' ').join('，'))
  assert.deepEqual(profile,{...sample,name,host,port:65535,username,group,tags})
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
  const controls = ['\n','\r','\t','\0','\u001f','\u007f','\u0085','\u009f','\u2028','\u2029']
  for (const char of [...controls,'\ud800','\udfff']) {
    const message = controls.includes(char) ? controlMessage : surrogateMessage
    for (const value of [char,char+'组','组'+char]) {
      invalid({group:value},'ok','group',message)
      invalid({group:'ok'},'a,'+value,'tags',message)
    }
  }
})

test('名称、主机、用户名中的控制字符、行段分隔符和孤立代理都不能提交',()=>{
  for (const char of ['\0','\u001b','\u007f','\u0085','\u009f','\ud800','\udfff','\n','\t','\u2028','\u2029']) {
    const value = 'a'+char+'b'
    const result = validateProfile({...sample,name:value,host:value,username:value},'')
    assert.deepEqual(result.issues.map(issue=>issue.field),['name','host','username'])
    assert.equal(result.profile,null)
  }
})

test('五项文本各自拦截全部 Unicode 双向控制符',()=>{
  for (const char of ['\u061c','\u200e','\u200f','\u202a','\u202b','\u202c','\u202d','\u202e',
    '\u2066','\u2067','\u2068','\u2069']) {
    const text = 'a'+char
    for (const field of ['name','host','username','group']) invalid({[field]:text},'ok',field,bidiMessage)
    invalid({},char+'a','tags',bidiMessage)
  }
})

test('普通双向文字、组合符、零宽连接符与完整代理对保留原文，不折叠等价拼写',()=>{
  const name = '研发 👩‍💻 مرحبا'
  const group = 'צוות 🌐'
  const username = 'مستخدم'
  const tags = ['é','e\u0301','👩‍💻','研发','عربي']
  const profile = valid({name,group,username},tags.join('，'))
  assert.deepEqual(profile,{...sample,name,group,username,tags})
})

test('跨字段代理和另外四项错误同时报告，标签超限不掩盖分组错误',()=>{
  const input = {...sample,name:'\u202e',host:'-bad',port:65536,username:'a b',group:'组\ud800'}
  for (const [text,message] of [['\udc00标',surrogateMessage],['\udc00'+','.repeat(16),'每条连接最多 16 个标签']]) {
    const {issues,profile} = validateProfile(input,text)
    assert.deepEqual(issues.map(issue=>issue.field),['name','host','port','username','group','tags'])
    assert.equal(issues[4].message,surrogateMessage)
    assert.equal(issues[5].message,message)
    assert.equal(profile,null)
  }
})

test('同一字段优先提示标签数量或控制字符，其他字段仍独立报告',()=>{
  const bad = {name:' ',host:'a/b',port:0,username:'',group:'组'.repeat(22)+'\t'}
  const {issues,profile} = validateProfile({...sample,...bad},','.repeat(16)+'\t')
  assert.deepEqual(issues.map(issue=>issue.field),['name','host','port','username','group','tags'])
  assert.equal(issues[4].message,controlMessage)
  assert.equal(issues[5].message,'每条连接最多 16 个标签')
  assert.equal(profile,null)
})

test('清空可选项会移除原标签，兼容缺失的分组和只含空白的标签项',()=>{
  for (const group of ['','　 ',undefined]) {
    for (const text of ['',' ,　，\u00a0,']) {
      const profile = valid({group},text)
      assert.equal(profile.group,'')
      assert.deepEqual(profile.tags,[])
    }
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
