import type { Terminal } from '@xterm/xterm'

// Keep ASCII word boundaries independent of the query's Unicode case folding.
const wordChar = /[A-Za-z0-9_]/

// Positions are absolute cell offsets in the current buffer, with exclusive ends.
export function findMatches(term:Terminal, query:string, sensitive=false, wholeWord=false) {
  const starts:number[] = [], ends:number[] = []
  const {cols} = term
  if (!query) return {starts,ends,cols}
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),sensitive?'gu':'giu')
  const buffer = term.buffer.active
  const cell = buffer.getNullCell()
  for (let row=0; row<buffer.length; row++) {
    const first = row
    let text = ''
    // Soft-wrapped rows form a single logical line. xterm can leave one empty
    // cell at the right margin when a double-width glyph wraps to the next row.
    const parts:number[] = []
    for (;;) {
      const line = buffer.getLine(row)!
      const next = buffer.getLine(row+1)
      const wrap = next?.isWrapped
      const pad = wrap && next.getCell(0,cell)?.getWidth()===2 &&
        line.getCell(cols-1,cell)?.getWidth()===1 && cell.getChars()===''
      text += line.translateToString(!wrap,0,pad ? cols-1 : cols)
      parts.push(text.length)
      if (!wrap) break
      row++
    }
    // Only decode individual cells in matching lines. RegExp indices count UTF-16
    // units, whereas xterm gives combined characters one cell and wide glyphs two.
    let part = 0, x = 0, offset = 0, start = 0, end = 0
    let line = buffer.getLine(first)!
    function locate(index:number) {
      while (offset<=index) {
        if (offset===parts[part]) {
          line = buffer.getLine(first + ++part)!
          x = 0
        }
        line.getCell(x,cell)
        const width = cell.getWidth() || 1
        start = (first+part)*cols+x
        end = start+width
        offset += cell.getChars().length || 1
        x += width
      }
    }
    for (let hit; (hit=pattern.exec(text));) {
      if (wholeWord && (wordChar.test(text.charAt(hit.index-1)) || wordChar.test(text.charAt(pattern.lastIndex)))) {
        // A rejected candidate can overlap a valid one. Advance one code point
        // so a Unicode regexp never restarts inside a surrogate pair.
        pattern.lastIndex = hit.index + (text.codePointAt(hit.index)!>0xffff ? 2 : 1)
        continue
      }
      locate(hit.index)
      starts.push(start)
      locate(pattern.lastIndex-1)
      ends.push(end)
    }
  }
  return {starts,ends,cols}
}

export function stepMatch(current:number, direction:1|-1, count:number) {
  return count ? (current+direction+count)%count : 0
}

export function visibleMatches(matches:ReturnType<typeof findMatches>, top:number, rows:number) {
  const {starts,ends,cols} = matches
  const spans = []
  // Skip off-screen matches even for a common query in a large scrollback.
  let lo = 0, hi = ends.length
  while (lo<hi) {
    const mid = (lo+hi)>>>1
    if (ends[mid]<=top*cols) lo=mid+1
    else hi=mid
  }
  const bottom = (top+rows)*cols
  for (let i=lo; i<starts.length && starts[i]<bottom; i++) {
    for (let p=Math.max(starts[i],top*cols); p<ends[i] && p<bottom;) {
      const x = p%cols, width = Math.min(cols-x,ends[i]-p)
      spans.push({i,x,y:Math.floor(p/cols)-top,width})
      p += width
    }
  }
  return spans
}
