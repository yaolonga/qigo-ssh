import type { ContainerRow } from './api'
import type { ContainerFilter } from './containerList'

// containerList counts the full snapshot by group, even when no rows match.
export function containerSummary(counts:Readonly<Record<ContainerFilter,number>>) {
  const share = (count:number)=>({count,percent:counts.all ? Math.round(count*100/counts.all) : 0})
  return {
    all:share(counts.all),running:share(counts.running),
    stopped:share(counts.stopped),other:share(counts.other),
  }
}

function csvCell(value:string) {
  // Neutralize spreadsheet prefixes before escaping CSV quotes and separators.
  if (/^[\s\p{Cf}]*[=+@＝＋＠－\t\r\n-]/u.test(value)) value = "'"+value
  return /[",\r\n]/.test(value) ? '"'+value.replaceAll('"','""')+'"' : value
}

export function containerCsv(matches:readonly ContainerRow[]) {
  const lines = ['短 ID,名称,镜像,状态,状态说明,创建时间,端口摘要']
  for (const row of matches) {
    lines.push([
      row.id,row.name,row.image,row.state,row.status,row.createdAt,row.ports,
    ].map(csvCell).join(','))
  }
  return lines.join('\r\n')+'\r\n'
}

export function containerFileName(now:Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  return `harbor-containers-${date}.csv`
}
