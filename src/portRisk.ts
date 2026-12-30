import type { ListeningPort } from './api'

const services = new Map<number,string>([
  [22,'远程管理'], [23,'远程管理'], [2375,'远程管理'],
  [3306,'数据库'], [5432,'数据库'], [27017,'数据库'],
  [6379,'缓存'], [11211,'缓存'], [9200,'搜索服务'],
])

export function portService(port:number) {
  return services.get(port) ?? ''
}

// ss can put the interface either inside or outside IPv6 brackets. Classify
// the address part only and keep the original spelling for display and CSV.
export function addressScope(address:string) {
  const host = address.replace(/%[\w.@-]{1,15}(?=\]?$)/,'')
  if (host==='*' || host==='0.0.0.0') return 'wildcard'
  if (/^127(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(host) && host.split('.').every(n=>Number(n)<=255)) {
    return 'loopback'
  }

  const ip = host.startsWith('[') && host.endsWith(']') ? host.slice(1,-1) : host
  if (!ip.includes(':') || /[^a-f\d:.]/i.test(ip)) return 'other'
  try {
    // The URL parser normalizes expanded and IPv4-mapped literals without DNS.
    const normalized = new URL('http://['+ip+']/').hostname
    if (normalized==='[::]') return 'wildcard'
    if (normalized==='[::1]' || /^\[::ffff:7f[\da-f]{2}:/.test(normalized)) return 'loopback'
  } catch { return 'other' }
  return 'other'
}

export function portExposure(rows:readonly ListeningPort[]) {
  const counts = {tcp:{wildcard:0,loopback:0},udp:{wildcard:0,loopback:0}}
  for (const row of rows) {
    const scope = addressScope(row.address)
    if (scope!=='other') counts[row.protocol][scope]++
  }
  return counts
}

const scopeLabels = {wildcard:'全部地址',loopback:'仅本机',other:'其他'}

function csvCell(value:string | number) {
  let text = String(value)
  // CSV quoting alone does not stop spreadsheets from interpreting formulas.
  if (/^[\s\p{Cf}]*[=+\-@＝＋－＠\t\r\n]/u.test(text)) text = "'"+text
  return /[",\r\n]/.test(text) ? '"'+text.replaceAll('"','""')+'"' : text
}

export function portsCsv(rows:readonly ListeningPort[]) {
  const lines = ['protocol,port,address,scope,service_hint,processes']
  for (const {protocol,port,address,processes} of rows) {
    const owners = processes.map(p=>p.name+' (PID '+p.pid+')').join(' | ')
    lines.push([protocol.toUpperCase(),port,address,scopeLabels[addressScope(address)],portService(port),owners]
      .map(csvCell).join(','))
  }
  return lines.join('\r\n')+'\r\n'
}

export function portsFilename(date:Date) {
  const pad = (n:number)=>String(n).padStart(2,'0')
  return 'listening-ports-'+date.getFullYear()+'-'+pad(date.getMonth()+1)+'-'+pad(date.getDate())+'.csv'
}
