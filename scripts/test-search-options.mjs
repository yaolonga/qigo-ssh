import test from 'node:test'
import assert from 'node:assert/strict'
import {findMatches, stepMatch, visibleMatches} from '../src/findMatches.ts'
import {matchOrdinal, searchSummary} from '../src/searchSummary.ts'

globalThis.self=globalThis
const {default:{Terminal}}=await import('@xterm/xterm')

const write=(term,text)=>new Promise(done=>term.write(text,done))
async function buffer(t,text,cols=40) {
  const term=new Terminal({cols,rows:4,allowProposedApi:false})
  t.after(()=>term.dispose())
  await write(term,text)
  return term
}

test('省略两个选项沿用忽略大小写、字面子串和不重叠计数',async t=>{
  const term=await buffer(t,'x[a.] [A.] [a.] aaa')
  const expected={starts:[1,6,11],ends:[5,10,15],cols:40}
  assert.deepEqual(findMatches(term,'[a.]'),expected)
  assert.deepEqual(findMatches(term,'[a.]',false),expected)
  assert.deepEqual(findMatches(term,'[a.]',false,false),expected)
  assert.deepEqual(findMatches(term,'aa'),{starts:[16],ends:[18],cols:40})
  assert.deepEqual(findMatches(term,' ').starts,[5,10,15])
})

test('原第三参数仍单独控制大小写，保留 Unicode 大小写折叠',async t=>{
  const term=await buffer(t,'k K K key')
  assert.deepEqual(findMatches(term,'k').starts,[0,2,4,6])
  assert.deepEqual(findMatches(term,'k',true).starts,[0,6])
  assert.deepEqual(findMatches(term,'K',true).starts,[4])
})

test('两个开关独立生效，组合筛选仍按起点排序',async t=>{
  const term=await buffer(t,'foo FOO fooX Foo _foo foo')
  assert.deepEqual(findMatches(term,'foo',false,false).starts,[0,4,8,13,18,22])
  assert.deepEqual(findMatches(term,'foo',true,false).starts,[0,8,18,22])
  assert.deepEqual(findMatches(term,'foo',false,true).starts,[0,4,13,22])
  assert.deepEqual(findMatches(term,'foo',true,true),{starts:[0,22],ends:[3,25],cols:40})
})

test('所有组合下空查询和无命中均没有匹配、高亮或序号',async t=>{
  const term=await buffer(t,'foo FOO')
  for (const sensitive of [false,true]) for (const wholeWord of [false,true]) {
    for (const query of ['','absent']) {
      const matches=findMatches(term,query,sensitive,wholeWord)
      assert.deepEqual(matches,{starts:[],ends:[],cols:40})
      assert.deepEqual(visibleMatches(matches,0,4),[])
      assert.equal(matchOrdinal(3,matches.starts.length),0)
    }
  }
})

test('全词两侧逐一排除所有 ASCII 字母、数字和下划线',async t=>{
  const chars='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_'
  const term=await buffer(t,[...chars].map(c=>c+'hit hit'+c).join('\r\n'))
  assert.equal(findMatches(term,'hit').starts.length,126)
  assert.deepEqual(findMatches(term,'hit',false,true).starts,[])
  assert.deepEqual(findMatches(term,'hit',true,true).starts,[])
})

test('行首行尾、空格和连续共享的标点都可作边界',async t=>{
  const term=await buffer(t,'hit,hit.hit-hit/hit:hit!hit hit\r\nhit')
  assert.deepEqual(findMatches(term,'hit',false,true).starts,[0,4,8,12,16,20,24,28,40])
})

test('相邻中文和全角标点算边界，中文查询同样检查两侧且不分词',async t=>{
  const term=await buffer(t,'中hit文，hit。中文\r\na中文 中文b')
  assert.deepEqual(findMatches(term,'hit',false,true),{starts:[2,9],ends:[5,12],cols:40})
  assert.deepEqual(findMatches(term,'中文',true,true).starts,[14])
  assert.deepEqual(findMatches(term,'中',true,true).starts,[14,46])
})

test('非 ASCII 邻字不受查询的忽略大小写规则影响',async t=>{
  const term=await buffer(t,'Khitſ éhitß')
  assert.deepEqual(findMatches(term,'hit',false,true).starts,[1,7])
  assert.deepEqual(findMatches(term,'hit',true,true).starts,[1,7])
})

test('全词只检查整段字面查询外侧，保留内部空格和正则特殊字符',async t=>{
  const term=await buffer(t,'xfoo bar foo bar!foo bar9\r\nx[a.] [A.]! [a.]y')
  assert.deepEqual(findMatches(term,'foo bar',false,true).starts,[9])
  assert.deepEqual(findMatches(term,'[a.]',false,true).starts,[46])
  assert.deepEqual(findMatches(term,'[a.]',true,true).starts,[])
})

test('拒绝的候选不吞掉重叠起点，接受后仍不重叠，代理对完整前进',async t=>{
  const term=await buffer(t,'x.....\r\nx𝄞𝄞𝄞')
  assert.deepEqual(findMatches(term,'..',false,true).starts,[2,4])
  assert.deepEqual(findMatches(term,'𝄞𝄞',true,true),{starts:[42],ends:[44],cols:40})
})

test('软折行两侧继续检查邻字，跨折行命中只计起点且高亮按视口裁剪',async t=>{
  const term=await buffer(t,'.....xhit...\r\n...hitz....\r\n....hit!',6)
  assert.deepEqual(findMatches(term,'hit').starts,[6,15,28])
  const matches=findMatches(term,'hit',false,true)
  assert.deepEqual(matches,{starts:[28],ends:[31],cols:6})
  assert.deepEqual(searchSummary(matches.starts,6),{total:1,lineCount:1,firstLine:5,lastLine:5})
  assert.deepEqual(visibleMatches(matches,4,2),[{i:0,x:4,y:0,width:2},{i:0,x:0,y:1,width:1}])
  assert.deepEqual(visibleMatches(matches,5,1),[{i:0,x:0,y:0,width:1}])
})

test('硬换行提供独立边界，无法跨行拼出查询',async t=>{
  const term=await buffer(t,'x\r\nhit\r\nx\r\nh\r\nit',6)
  assert.deepEqual(findMatches(term,'hit',true,true).starts,[6])
  assert.deepEqual(findMatches(term,'xhit',false,true).starts,[])
})

test('双宽折行占位格不制造全词边界，跨格高亮仍使用物理列',async t=>{
  const term=await buffer(t,'....a中文!',6)
  assert.deepEqual(findMatches(term,'中文',true,true).starts,[])
  assert.deepEqual(findMatches(term,'a 中文',true,true).starts,[])
  const matches=findMatches(term,'a中文',true,true)
  assert.deepEqual(matches,{starts:[4],ends:[10],cols:6})
  assert.deepEqual(visibleMatches(matches,0,2),[{i:0,x:4,y:0,width:2},{i:0,x:0,y:1,width:4}])
})

test('组合附加符占同一单元格，后续命中不偏移',async t=>{
  const term=await buffer(t,'中e\u0301!E\u0301 xe\u0301')
  assert.deepEqual(findMatches(term,'e\u0301',false,true),{starts:[2,4],ends:[3,5],cols:40})
  assert.deepEqual(findMatches(term,'e\u0301',true,true).starts,[2])
})

test('普通和替代缓冲区独立筛选，切回后恢复原来的起点',async t=>{
  const term=await buffer(t,'foo fooX\r\nFOO')
  const normal=findMatches(term,'foo',false,true)
  assert.deepEqual(normal.starts,[0,40])
  await write(term,'\x1b[?1049h\x1b[H...FOO fooX')
  assert.equal(term.buffer.active.type,'alternate')
  assert.deepEqual(findMatches(term,'foo',false,true).starts,[3])
  assert.deepEqual(findMatches(term,'foo',true,true).starts,[])
  await write(term,'\x1b[?1049l')
  assert.equal(term.buffer.active.type,'normal')
  assert.deepEqual(findMatches(term,'foo',false,true),normal)
})

test('筛选更新行统计和首末位置，原序号钳制后向前向后回绕',async t=>{
  const term=await buffer(t,'xhit\r\nhit HIT\r\nhit!hit\r\nhit9',12)
  const all=findMatches(term,'hit')
  const matches=findMatches(term,'hit',true,true)
  const {total,...lines}=searchSummary(matches.starts,matches.cols)
  assert.deepEqual(matches.starts,[12,24,28])
  assert.equal(total,3)
  assert.deepEqual(lines,{lineCount:2,firstLine:2,lastLine:3})
  assert.equal(matchOrdinal(1,total),2)
  const last=matchOrdinal(all.starts.length-1,total)-1
  assert.equal(last,2)
  assert.equal(stepMatch(last,1,total),0)
  assert.equal(stepMatch(0,-1,total),last)
  assert.deepEqual(visibleMatches(matches,2,1),[{i:1,x:0,y:0,width:3},{i:2,x:4,y:0,width:3}])
})

test('新输出可使行末变为词内，重排列宽后仍按同一逻辑行筛选',async t=>{
  const term=await buffer(t,'....hit',12)
  assert.deepEqual(findMatches(term,'hit',false,true).starts,[4])
  // Move the cursor off the row so xterm reflows it instead of truncating it.
  await write(term,'2 HIT\r\n')
  assert.deepEqual(findMatches(term,'hit',false,true).starts,[9])
  term.resize(7,4)
  assert.equal(term.buffer.active.getLine(1).isWrapped,true)
  assert.deepEqual(findMatches(term,'hit',false,true),{starts:[9],ends:[12],cols:7})
  assert.deepEqual(findMatches(term,'hit',true,true).starts,[])
})
