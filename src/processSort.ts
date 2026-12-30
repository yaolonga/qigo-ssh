import type { ProcessRow } from './api'
import type { ProcessColumn as NumericColumn } from './processList'

export type ProcessColumn = NumericColumn | 'name'
export type ProcessSort = {column:ProcessColumn; descending:boolean}

export function nextSort(current:ProcessSort, column:ProcessColumn):ProcessSort {
  const descending = current.column===column ? !current.descending : column==='cpu' || column==='memory'
  return {column,descending}
}

const natural = new Intl.Collator('en',{numeric:true,sensitivity:'accent'})

// Match the numeric ranges of the process snapshot. Multi-core CPU can exceed 100%.
function numericValue(row:ProcessRow, column:NumericColumn|'rssKib') {
  const value = row[column]
  if (!Number.isFinite(value) || value<0) return null
  switch (column) {
    case 'cpu': return value<=99_999_999.9 ? value : null
    case 'memory': return value<=100 ? value : null
    case 'pid': return Number.isInteger(value) && value>0 && value<=2_147_483_647 ? value : null
    case 'rssKib': return Number.isSafeInteger(value) ? value : null
  }
}

function compareNumbers(a:ProcessRow, b:ProcessRow, column:NumericColumn|'rssKib', descending:boolean):number {
  const left = numericValue(a,column)
  const right = numericValue(b,column)
  if (left===null) return right===null ? 0 : 1
  if (right===null) return -1
  // ps rounds percentages. Only equal, valid memory percentages need an RSS comparison.
  if (column==='memory' && left===right) return compareNumbers(a,b,'rssKib',descending)
  return descending ? right-left : left-right
}

export function sortProcesses(rows:readonly ProcessRow[], {column,descending}:ProcessSort) {
  return [...rows].sort((a,b)=>{
    const primary = column==='name'
      ? (descending ? -1 : 1)*natural.compare(a.name,b.name)
      : compareNumbers(a,b,column,descending)
    return primary || compareNumbers(a,b,'pid',false)
  })
}
