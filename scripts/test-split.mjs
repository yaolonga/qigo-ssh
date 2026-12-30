import test from 'node:test'
import assert from 'node:assert/strict'
import {
  openTab, removeTab, selectTab, splitTab, updateTab, splitGeometry,
} from '../src/terminalLayout.ts'

const tabs = ['a','b','c'].map(id=>({id,phase:'live',profile:{id:'profile-'+id}}))
const single = {tabs,current:'b'}
const split = splitTab(single,'a')

test('the current session stays first and focus changes never reorder the pair',()=>{
  assert.deepEqual(split,{tabs,current:'b',pair:['b','a']})
  const second = selectTab(split,'a')
  assert.equal(second.current,'a')
  assert.equal(second.pair,split.pair)
  assert.deepEqual(selectTab(second,'b'),split)
  assert.equal(second.tabs,tabs)
})

test('only two distinct open session IDs qualify, including when selection goes stale',()=>{
  for (const id of ['b','missing','profile-a']) assert.equal(splitTab(single,id),single)
  assert.equal(splitTab(split,'c'),split)
  assert.equal(selectTab(split,'missing'),split)
  const empty = {tabs:[],current:''}
  assert.equal(splitTab(empty,'a'),empty)
})

test('selecting an outside tab or opening a new session returns to one pane',()=>{
  assert.deepEqual(selectTab(split,'c'),{tabs,current:'c'})
  const next = {id:'d',phase:'opening',profile:{id:'profile-d'}}
  assert.deepEqual(openTab(split,next),{tabs:[...tabs,next],current:'d'})
})

test('closing either pane selects the survivor even when a third tab is last',()=>{
  for (const current of split.pair) {
    for (const id of split.pair) {
      const after = removeTab(selectTab(split,current),id)
      assert.deepEqual(after,{tabs:tabs.filter(t=>t.id!==id),current:id==='a'?'b':'a'})
    }
  }
  assert.deepEqual(removeTab(split,'c'),{...split,tabs:tabs.slice(0,2)})
  assert.equal(removeTab(single,'b').current,'c')
  assert.deepEqual(removeTab({tabs:[tabs[0]],current:'a'},'a'),{tabs:[],current:''})
})

test('remote disconnect preserves focus and both buffers, reconnect replaces only the ended session',()=>{
  for (const id of split.pair) {
    const offline = updateTab(split,id,{phase:'closed'})
    assert.equal(offline.current,'b')
    assert.equal(offline.pair,split.pair)
    assert.equal(offline.tabs.find(t=>t.id===id).phase,'closed')
    const next = {id:'new',profile:{id:'profile-'+id},phase:'opening'}
    const reconnected = openTab(offline,next)
    assert.deepEqual(reconnected,{tabs:[...tabs.filter(t=>t.id!==id),next],current:'new'})
    assert.deepEqual(updateTab(reconnected,id,{phase:'live'}),reconnected)
  }
})

test('pixel minimums clamp both ends of a drag and adapt to the available axis',()=>{
  assert.deepEqual(splitGeometry(1010,480,-1),{stacked:false,span:1000,min:.3,ratio:.3})
  assert.equal(splitGeometry(1010,480,1.2).ratio,.7)
  assert.equal(splitGeometry(1010,480,.62).ratio,.62)
  assert.equal(splitGeometry(640,420,.5,true).stacked,true)
  assert.equal(splitGeometry(610,450,.9).ratio,.5)
  assert.deepEqual(splitGeometry(609,410,0),{stacked:true,span:400,min:.31,ratio:.31})
  assert.equal(splitGeometry(521,410,2).ratio,.69)
  assert.equal(splitGeometry(521,258,.7).ratio,.5)
  assert.equal(splitGeometry(0,0,.2).ratio,.5)
})
