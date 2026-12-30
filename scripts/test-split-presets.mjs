import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { minSplitHeight, splitGeometry } from '../src/terminalLayout.ts'

// Resolve Vite's extensionless import when running TypeScript directly in Node 22.
register('data:text/javascript,'+encodeURIComponent(
  "export function resolve(id,ctx,next) { return next(id==='./terminalLayout'?'./terminalLayout.ts':id,ctx) }"
))
const {splitPresets,nearestSplitPreset,formatSplitPercent,splitPresetState} = await import('../src/splitPresets.ts')

const pressed = state=>state.presets.filter(p=>p.pressed).map(p=>p.label)
const targets = state=>state.presets.map(p=>p.actual)

test('五档按左侧或上方窗格的份额递增，两个三分比保留精度',()=>{
  assert.deepEqual(splitPresets.map(p=>p.label),['3:7','1:2','1:1','2:1','7:3'])
  assert.deepEqual(splitPresets.map(p=>p.ratio),[.3,1/3,.5,2/3,.7])
  for (const preset of splitPresets) assert.equal(nearestSplitPreset(preset.ratio,0),preset)
})

test('默认容差包含两端的 0.5 个百分点，超出后不选中',()=>{
  for (const preset of splitPresets) {
    for (const sign of [-1,1]) {
      assert.equal(nearestSplitPreset(preset.ratio+sign*.005),preset)
      assert.equal(nearestSplitPreset(preset.ratio+sign*.00501),undefined)
    }
  }
  assert.equal(nearestSplitPreset(.501,0),undefined)
  assert.equal(nearestSplitPreset(1-1/3,0).label,'2:1')
})

test('多个档位进入容差时只选最近的，等距取较小份额',()=>{
  const middle = (.3+1/3)/2
  assert.equal(nearestSplitPreset(middle),undefined)
  assert.equal(nearestSplitPreset(middle,.02).label,'3:7')
  assert.equal(nearestSplitPreset(middle+.001,.02).label,'1:2')
  assert.equal(nearestSplitPreset(1-middle,.02).label,'2:1')
  assert.equal(nearestSplitPreset(.69,.04).label,'7:3')
})

test('非法比例不匹配也不显示虚构百分比，非法容差不匹配',()=>{
  for (const value of [NaN,Infinity,-Infinity,-.001,1.001]) {
    assert.equal(nearestSplitPreset(value,1),undefined)
    assert.equal(formatSplitPercent(value),'—')
  }
  for (const tolerance of [NaN,Infinity,-.001]) assert.equal(nearestSplitPreset(.5,tolerance),undefined)
})

test('整数百分比省略小数，非整数最多一位，顺序为第一格再第二格',()=>{
  assert.deepEqual(splitPresets.map(p=>formatSplitPercent(p.ratio)),[
    '30% / 70%','33.3% / 66.7%','50% / 50%','66.7% / 33.3%','70% / 30%',
  ])
  assert.equal(formatSplitPercent(0),'0% / 100%')
  assert.equal(formatSplitPercent(1),'100% / 0%')
  assert.equal(formatSplitPercent(.5005),'50.1% / 49.9%')
  assert.equal(formatSplitPercent(.42549),'42.5% / 57.5%')
})

test('两侧百分比互补，舍入临界点也不多算或少算',()=>{
  for (let i=0;i<=2000;i++) {
    const text = formatSplitPercent(i/2000)
    const [,first,second] = /^(\d+(?:\.\d)?)% \/ (\d+(?:\.\d)?)%$/.exec(text)
    assert.equal(Number(first)*10,Math.round(i/2))
    assert.equal(Number(second)*10,1000-Math.round(i/2))
  }
})

test('空间充足时并排和堆叠都能到达全部预设',()=>{
  for (const [width,height,stacked] of [[1010,300,false],[500,430,true]]) {
    for (const preset of splitPresets) {
      const state = splitPresetState(width,height,preset.ratio)
      assert.equal(state.stacked,stacked)
      assert.equal(state.ratio,preset.ratio)
      assert.deepEqual(targets(state),splitPresets.map(p=>p.ratio))
      assert.ok(state.presets.every(p=>!p.limited))
      assert.deepEqual(pressed(state),[preset.label])
    }
  }
})

test('并排扣除分隔条后每格至少 300px，多档受限时显示实际值',()=>{
  const left = splitPresetState(810,600,.3)
  assert.equal(left.span,800)
  assert.deepEqual(targets(left),[.375,.375,.5,.625,.625])
  assert.deepEqual(left.presets.map(p=>p.limited),[true,true,false,true,true])
  assert.equal(formatSplitPercent(left.ratio),'37.5% / 62.5%')
  assert.deepEqual(pressed(left),[])
  const right = splitPresetState(810,600,2/3)
  assert.equal(formatSplitPercent(right.ratio),'62.5% / 37.5%')
  assert.deepEqual(pressed(right),[])
})

test('预设恰好被限制到另一档时只选中实际可达的一档',()=>{
  for (const [preferred,label] of [[.3,'1:2'],[.7,'2:1']]) {
    const state = splitPresetState(910,420,preferred)
    assert.deepEqual(pressed(state),[label])
    assert.deepEqual(state.presets.map(p=>p.limited),[true,false,false,false,true])
  }
})

test('即使实际比例在容差内也不会选中受限预设，手动微调不会吸附',()=>{
  const clamped = splitPresetState(1000,400,.3)
  assert.equal(nearestSplitPreset(clamped.ratio).label,'3:7')
  assert.equal(formatSplitPercent(clamped.ratio),'30.3% / 69.7%')
  assert.deepEqual(pressed(clamped),[])
  const dragged = splitPresetState(1200,400,clamped.ratio)
  assert.deepEqual(pressed(dragged),['3:7'])
  assert.equal(dragged.ratio,clamped.ratio)
})

test('610px 只能并排平分，609px 改按高度扣除 10px 并限制到每格 124px',()=>{
  const columns = splitPresetState(610,410,.3)
  assert.equal(columns.stacked,false)
  assert.deepEqual(targets(columns),[.5,.5,.5,.5,.5])
  assert.deepEqual(pressed(columns),['1:1'])
  const stacked = splitPresetState(609,410,.3)
  assert.equal(stacked.stacked,true)
  assert.equal(stacked.span,400)
  assert.deepEqual(targets(stacked),[.31,1/3,.5,2/3,.69])
  assert.equal(formatSplitPercent(stacked.ratio),'31% / 69%')
  assert.deepEqual(pressed(stacked),[])
})

test('紧凑窗口即使宽度可并排也按上下约束计算，恢复宽窗后重新匹配',()=>{
  const compact = splitPresetState(700,320,.7,true)
  assert.equal(compact.stacked,true)
  assert.deepEqual(targets(compact),[.4,.4,.5,.6,.6])
  assert.equal(formatSplitPercent(compact.ratio),'60% / 40%')
  assert.deepEqual(pressed(compact),[])
  const columns = splitPresetState(700,320,.7,false)
  assert.equal(columns.stacked,false)
  assert.equal(formatSplitPercent(columns.ratio),'56.5% / 43.5%')
  assert.deepEqual(pressed(splitPresetState(1010,320,.7)),['7:3'])
})

test('初始未测量、低于或恰好等于最小堆叠高度时均只标记平分',()=>{
  for (const [width,height] of [[0,0],[320,10],[320,minSplitHeight-1],[320,minSplitHeight]]) {
    const state = splitPresetState(width,height,.7)
    assert.equal(state.stacked,true)
    assert.equal(formatSplitPercent(state.ratio),'50% / 50%')
    assert.deepEqual(targets(state),[.5,.5,.5,.5,.5])
    assert.deepEqual(pressed(state),['1:1'])
  }
})

test('小数尺寸和两端越界输入沿用原分隔条几何，点击各档的结果与显示一致',()=>{
  for (const [width,height,compact] of [[609.9,332.5,false],[700.25,390.5,true],[835.5,410,false]]) {
    for (const preferred of [-1,.498,.701,2]) {
      const {presets,...current} = splitPresetState(width,height,preferred,compact)
      assert.deepEqual(current,splitGeometry(width,height,preferred,compact))
      for (const [i,{actual}] of presets.entries()) {
        assert.equal(actual,splitGeometry(width,height,splitPresets[i].ratio,compact).ratio)
        assert.equal(splitPresetState(width,height,actual,compact).ratio,actual)
      }
    }
  }
})
