import type { Filesystem } from './api'

// Individual KiB values are safe integers, but a full snapshot can exceed that range.
export function diskTotals(rows:readonly Filesystem[]) {
  let totalKib = 0n
  let availableKib = 0n
  for (const row of rows) {
    totalKib += BigInt(row.totalKib)
    availableKib += BigInt(row.availableKib)
  }
  return {totalKib,availableKib}
}

const units = ['KiB','MiB','GiB','TiB','PiB','EiB','ZiB']

export function formatDiskTotal(kib:bigint) {
  let unit = 0
  let scale = 1n
  while (unit<units.length-1 && kib>=scale*1024n) {
    scale *= 1024n
    unit++
  }
  // Match the row display's two decimal places. Round before converting to Number.
  const hundredths = (kib*100n+scale/2n)/scale
  return Number(hundredths)/100+' '+units[unit]
}

function csvCell(value:string | number) {
  let text = String(value)
  // Quoted CSV cells can still be interpreted as formulas by spreadsheets.
  if (/^[\s\p{Cf}]*[=+@＝＋＠－\t\r\n-]/u.test(text)) text = "'"+text
  return /[",\r\n]/.test(text) ? '"'+text.replaceAll('"','""')+'"' : text
}

export function diskCsv(rows:readonly Filesystem[]) {
  const lines = ['来源,挂载点,总容量 KiB,已用 KiB,可用 KiB,使用率']
  for (const row of rows) {
    lines.push([
      row.source,row.mountPoint,row.totalKib,row.usedKib,row.availableKib,row.usePercent+'%',
    ].map(csvCell).join(','))
  }
  return lines.join('\r\n')+'\r\n'
}

export function diskFileName(now:Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  return `harbor-disks-${date}.csv`
}
