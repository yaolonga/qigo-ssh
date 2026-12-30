import type { NetworkInterface } from './api'

/**
 * The current IPC model does not expose ifindex or link_type.  Keep the
 * exporter tolerant of those fields if a newer backend includes them without
 * making the current data model depend on them.
 */
export type InterfaceExportInput = NetworkInterface & {
  ifindex?: number
  ifIndex?: number
  index?: number
  linkType?: string
  link_type?: string
}

export type InterfaceSummary = {
  all: number
  up: number
  ipv4: number
  ipv6: number
}

export type InterfaceCsvRow = {
  name: string
  index: number | string
  status: string
  linkType: string
  mac: string
  family: string
  address: string
}

const headers = ['接口名', '索引', '状态', '链路类型', 'MAC', '地址族', '带前缀地址']

function positiveIndex(value: unknown): number | string {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : ''
}

function metadata(row: InterfaceExportInput) {
  return {
    // Accept the spellings used by iproute2 and by a possible camelCase IPC
    // extension. Invalid or absent values remain blank in the export.
    index: positiveIndex(row.ifindex ?? row.ifIndex ?? row.index),
    linkType: typeof (row.linkType ?? row.link_type) === 'string'
      ? (row.linkType ?? row.link_type)!
      : '',
  }
}

export function interfaceSummary(rows: readonly NetworkInterface[]): InterfaceSummary {
  let up = 0
  let ipv4 = 0
  let ipv6 = 0
  for (const row of rows) {
    if (row.up) up++
    ipv4 += row.ipv4.length
    ipv6 += row.ipv6.length
  }
  return {all:rows.length,up,ipv4,ipv6}
}

export const interfaceCounts = interfaceSummary

export function expandInterfaceRows(rows: readonly InterfaceExportInput[]): InterfaceCsvRow[] {
  const expanded: InterfaceCsvRow[] = []
  for (const row of rows) {
    const {index,linkType} = metadata(row)
    const common = {
      name:row.name,
      index,
      status:row.up ? 'UP' : 'DOWN',
      linkType,
      mac:row.mac ?? '',
    }
    for (const address of row.ipv4) {
      expanded.push({...common,family:'IPv4',address})
    }
    for (const address of row.ipv6) {
      expanded.push({...common,family:'IPv6',address})
    }
    if (!row.ipv4.length && !row.ipv6.length) {
      expanded.push({...common,family:'',address:''})
    }
  }
  return expanded
}

export const interfaceCsvRows = expandInterfaceRows

/** Quote CSV cells and neutralize spreadsheet formula prefixes. */
export function csvCell(value: string | number | null | undefined) {
  if (value == null || (typeof value === 'number' && !Number.isFinite(value))) return ''
  let text = String(value)
  if (/^[\s\p{Cf}]*[=+\-@＝＋－＠\t\r\n]/u.test(text)) text = "'" + text
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"','""') + '"' : text
}

export function interfaceCsv(rows: readonly InterfaceExportInput[]) {
  const lines = [headers.map(csvCell).join(',')]
  for (const row of expandInterfaceRows(rows)) {
    lines.push([
      row.name,row.index,row.status,row.linkType,row.mac,row.family,row.address,
    ].map(csvCell).join(','))
  }
  return lines.join('\r\n') + '\r\n'
}

export function interfaceFileName(now: Date) {
  const date = [now.getFullYear(),now.getMonth()+1,now.getDate()]
    .map(value=>String(value).padStart(2,'0')).join('-')
  return `harbor-interfaces-${date}.csv`
}

export const interfaceFilename = interfaceFileName
