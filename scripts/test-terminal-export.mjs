import test from 'node:test'
import assert from 'node:assert/strict'
import {terminalFileName,terminalText,maxLines,maxBytes} from '../src/terminalText.ts'
globalThis.self=globalThis
const {default:{Terminal}}=await import('@xterm/xterm')

async function buffer(t,text,cols=40) {
  const term=new Terminal({cols,rows:4,scrollback:50000})
  t.after(()=>term.dispose())
  await new Promise(done=>term.write(text,done))
  return term
}

test('local timestamp and a bounded safe filename without traversal or controls',()=>{
  const now=new Date(2026,0,2,3,4,5)
  const name=terminalFileName('../演示\\web:\u202e\x1b 站点',now)
  assert.equal(name,'演示_web_ 站点-20260102-030405.txt')
  assert.equal(terminalFileName('.\\/\n<>*?|',now),'terminal-20260102-030405.txt')
  assert.ok(Buffer.byteLength(terminalFileName('中'.repeat(300),now))<=255)
})

test('rendered history, screen, hard breaks and pending input are preserved without escape sequences',async t=>{
  const term=await buffer(t,'\x1b[32m绿\x1b[0m  \r\n\r\n  indented  \r\nthree\r\nfour\r\n$ partial ')
  term.scrollToTop()
  const before=term.buffer.active.viewportY
  const text='绿\n\n  indented\nthree\nfour\n$ partial'
  assert.deepEqual(terminalText(term),{text,bytes:Buffer.byteLength(text),lines:6,truncated:false})
  assert.equal(term.buffer.active.viewportY,before)
  assert.equal(terminalText(term).text,text)
})

test('wide wrap padding is removed, interior spaces and combining characters survive',async t=>{
  const term=await buffer(t,'12345中e\u0301\r\n1234  abc',6)
  assert.equal(terminalText(term).text,'12345中e\u0301\n1234  abc')
})

test('blank buffers and trailing empty rows yield no phantom output',async t=>{
  assert.deepEqual(terminalText(await buffer(t,'   \r\n  \r\n')),{text:'',lines:0,bytes:0,truncated:false})
})

test('logical line limit keeps recent hard lines including wrapped content',async t=>{
  const term=await buffer(t,'first\r\nsecond-long\r\nlast',6)
  assert.equal(terminalText(term,3).truncated,false)
  assert.deepEqual(terminalText(term,2),{text:'second-long\nlast',lines:2,bytes:16,truncated:true})
  assert.equal(maxLines,10000)
})

test('UTF-8 limit counts LF and never splits a multibyte character',async t=>{
  const term=await buffer(t,'中\r\nabc文',4)
  assert.equal(terminalText(term,10,10).truncated,false)
  assert.deepEqual(terminalText(term,10,5),{text:'bc文',bytes:5,lines:1,truncated:true})
  assert.deepEqual(terminalText(term,10,3),{text:'文',bytes:3,lines:1,truncated:true})
  assert.equal(maxBytes,1048576)
})
