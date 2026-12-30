// findMatches returns ordered cell offsets. A match crossing a soft wrap
// counts only on its starting row, numbered from 1 in the active buffer.
export function searchSummary(starts:readonly number[], cols:number) {
  let lineCount = 0
  let firstLine:number|null = null, lastLine:number|null = null
  for (const start of starts) {
    const line = Math.floor(start/cols)+1
    if (line===lastLine) continue
    firstLine ??= line
    lastLine = line
    lineCount++
  }
  return {total:starts.length,lineCount,firstLine,lastLine}
}

// Keep navigation independent of the scan, even on a large scrollback.
export function matchOrdinal(index:number, total:number) {
  return Math.min(total,Math.max(1,index+1))
}
