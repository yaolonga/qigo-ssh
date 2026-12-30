export function terminalExportStats(text:string) {
  let characters = 0, emptyLines = 0, nonEmptyLines = 0, tabLines = 0
  let longestLineLength = 0, longestLineNumber = 0, totalLineLength = 0
  let lineLength = 0, hasTab = false

  function finishLine() {
    if (lineLength) nonEmptyLines++
    else emptyLines++
    if (hasTab) tabLines++
    totalLineLength += lineLength
    if (!longestLineNumber || lineLength>longestLineLength) {
      longestLineLength = lineLength
      longestLineNumber = emptyLines+nonEmptyLines
    }
    lineLength = 0
    hasTab = false
  }

  // String iteration counts code points. LF counts toward the snapshot only.
  for (const char of text) {
    characters++
    if (char==='\n') finishLine()
    else {
      lineLength++
      if (char==='\t') hasTab = true
    }
  }
  // A final LF already closed its line, and an empty snapshot has no lines.
  if (lineLength) finishLine()

  return {
    characters,emptyLines,nonEmptyLines,tabLines,longestLineLength,longestLineNumber,
    averageNonEmptyLineLength:nonEmptyLines ? totalLineLength/nonEmptyLines : 0,
  }
}
