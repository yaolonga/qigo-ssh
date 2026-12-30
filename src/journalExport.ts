import type { JournalEntry } from './api'

export type JournalFormat = 'txt' | 'csv'

// JournalEntry has no priority. Count exact message repetitions across the
// snapshot, regardless of timestamp or any level-like words in the text.
export function journalSummary(entries:readonly JournalEntry[]) {
  const distinct = new Set(entries.map(entry=>entry.message)).size
  return {distinct,repeated:entries.length-distinct}
}

// Both formats consume the same filtered journalLines as display and copy.
// Keep even unexpected embedded line breaks within a single text record.
export function journalText(lines:readonly string[]) {
  return lines.map(line=>line.replaceAll('\r','\\r').replaceAll('\n','\\n')
    .replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029')).join('\n')
}

function csvCell(text:string) {
  // Quoting alone does not prevent spreadsheets from evaluating formulas.
  if (/^[\s\p{Cf}]*[=+@＝＋＠－-]/u.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text
  return /[",\r\n]/.test(text) ? '"'+text.replaceAll('"','""')+'"' : text
}

export function journalCsv(lines:readonly string[]) {
  const rows = ['时间（UTC）,消息']
  for (const line of lines) {
    // journalLines joins ISO UTC and message with exactly one ASCII space.
    const separator = line.indexOf(' ')
    if (separator<1) throw new Error('日志行缺少时间或分隔符')
    rows.push(csvCell(line.slice(0,separator))+','+csvCell(line.slice(separator+1)))
  }
  return rows.join('\r\n')+'\r\n'
}

export function journalFileName(unit:string, format:JournalFormat, now:Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  const prefix = 'harbor-journal-'
  const suffix = `.service-${date}.${format}`
  // Valid units may contain ':' and already occupy 255 bytes on their own.
  const name = unit.replace(/\.service$/,'').replace(/[^A-Za-z0-9._@-]/g,'_')
  return prefix + name.slice(0,255-prefix.length-suffix.length) + suffix
}
