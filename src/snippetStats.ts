import type { SnippetDraft } from './api'

type SnippetText = Omit<SnippetDraft,'id'>

// Count Unicode code points, including the command's leading and trailing spaces.
const commandLength = (command:string) => [...command].length

export function snippetSummary(rows:readonly SnippetText[]) {
  const names = new Map<string,number>()
  let withDescription = 0, totalCharacters = 0, longestCommand = 0, duplicateGroups = 0
  for (const {name,description,command} of rows) {
    if (description.trim()) withDescription++
    const length = commandLength(command)
    totalCharacters += length
    longestCommand = Math.max(longestCommand,length)

    // Match the import preview's case-sensitive comparison. Count each group once.
    const key = name.trim()
    const count = (names.get(key) ?? 0)+1
    names.set(key,count)
    if (count===2) duplicateGroups++
  }
  return {
    total:rows.length,withDescription,withoutDescription:rows.length-withDescription,
    totalCharacters,longestCommand,duplicateGroups,
  }
}

function csvCell(value:string) {
  // CSV quoting alone doesn't prevent a spreadsheet from evaluating a formula.
  if (/^[\s\p{Cf}]*[=+@＝＋＠－\t\r\n-]/u.test(value)) value = "'"+value
  return /[",\r\n]/.test(value) ? '"'+value.replaceAll('"','""')+'"' : value
}

export function snippetCatalogCsv(rows:readonly SnippetText[]) {
  const lines = ['名称,说明,命令字符数']
  for (const {name,description,command} of rows) {
    lines.push([csvCell(name),csvCell(description),commandLength(command)].join(','))
  }
  return lines.join('\r\n')+'\r\n'
}

export function snippetCatalogFileName(now:Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  return `harbor-snippet-catalog-${date}.csv`
}
