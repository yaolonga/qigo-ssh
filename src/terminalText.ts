import type { Terminal } from '@xterm/xterm'

export const maxLines = 10_000
export const maxBytes = 1024 * 1024

export function terminalFileName(name:string, now=new Date()) {
  const clean = name.replace(/[^\p{L}\p{N} _-]+/gu,'_').replace(/^[ _-]+|[ _-]+$/g,'')
  const stem = Array.from(clean).slice(0,48).join('').trim() || 'terminal'
  const two = (n:number)=>String(n).padStart(2,'0')
  const date = String(now.getFullYear())+two(now.getMonth()+1)+two(now.getDate())
  return stem+'-'+date+'-'+two(now.getHours())+two(now.getMinutes())+two(now.getSeconds())+'.txt'
}

// xterm has already interpreted escape sequences. Read displayed cells from
// newest to oldest, so a large buffer never requires a second full text copy.
export function terminalText(term:Terminal, lineLimit=maxLines, byteLimit=maxBytes) {
  const {cols} = term
  const buffer = term.buffer.active
  const cell = buffer.getNullCell()
  const encoder = new TextEncoder()
  const pieces:string[] = []
  let bytes=0, lines=0, truncated=false, trim=true
  for (let i=buffer.length-1;i>=0;i--) {
    const line = buffer.getLine(i)!
    const next = buffer.getLine(i+1)
    const wrap = next?.isWrapped
    if (!wrap && lines===lineLimit) { truncated=true; break }
    // As in terminal search, skip the empty margin before a wide glyph.
    const pad = wrap && next.getCell(0,cell)?.getWidth()===2 &&
      line.getCell(cols-1,cell)?.getWidth()===1 && cell.getChars()===''
    let part = line.translateToString(!wrap,0,pad?cols-1:cols)
      .replace(/[\p{Cc}\p{Cs}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu,'')
    if (!wrap || trim) part = part.replace(/ +$/,'')
    trim = !part
    if (!part && !pieces.length) continue
    if (!wrap && pieces.length) part += '\n'
    const encoded = encoder.encode(part)
    if (bytes+encoded.length>byteLimit) {
      let start = encoded.length-(byteLimit-bytes)
      while (start<encoded.length && (encoded[start]&0xc0)===0x80) start++
      pieces.push(new TextDecoder('utf-8',{ignoreBOM:true}).decode(encoded.subarray(start)))
      bytes += encoded.length-start
      truncated = true
      break
    }
    if (!wrap || !pieces.length) lines++
    pieces.push(part)
    bytes += encoded.length
  }
  const text = pieces.reverse().join('')
  return {text,bytes,lines:text ? text.split('\n').length : 0,truncated}
}
