import type { AppSettings } from './settings'

export type Profile = {
  id: string
  name: string
  group: string
  tags: string[]
  host: string
  port: number
  username: string
  auth: 'key' | 'password'
  keyPath: string | null
  fingerprint: string | null
  jumpProfileId?: string | null
  mcp: boolean
  favorite?: boolean
  lastUsedAt?: number | null
}

export const blank: Profile = {
  id: '', name: '', group: '', tags: [], host: '', port: 22, username: '',
  auth: 'password', keyPath: null, fingerprint: null, jumpProfileId: null, mcp: false,
}

export function routeFor(target:Profile, index:Map<string,Profile>) {
  const path = [target]
  const seen = new Set([target.id])
  let next = target.jumpProfileId
  while (next != null) {
    if (seen.has(next)) throw Error('跳板机连接存在循环引用')
    const hop = index.get(next)
    if (!hop) throw Error('引用的跳板机不存在')
    seen.add(next)
    path.push(hop)
    next = hop.jumpProfileId
  }
  return path.reverse()
}

export function loginChanged(before:Profile, after:Profile) {
  return !!before.id && (before.host !== after.host.trim() || before.port !== after.port ||
    before.username !== after.username.trim() || before.auth !== after.auth ||
    before.keyPath !== after.keyPath || (before.jumpProfileId ?? null) !== (after.jumpProfileId ?? null))
}

export function hopLabel(p:Profile, i:number, count:number) {
  return (i === count - 1 ? '目标主机' : `跳板机（第 ${i+1} 跳）`) + '「' + p.name + '」'
}
// The last Base64 digit of a 32-byte digest has two zero padding bits.
const canonicalPin = /^SHA256:[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]$/
export const pinned = (p:Profile) => canonicalPin.test(p.fingerprint ?? '')

export function normalizeFingerprint(input:string) {
  const pin = input.endsWith('=') ? input.slice(0,-1) : input
  if (!canonicalPin.test(pin) || atob(pin.slice(7)).length !== 32)
    throw Error('指纹格式错误，请输入 SHA256: 加 32 字节摘要的标准 Base64（43 个字符，末尾可加一个 =）。')
  return pin
}

export function fingerprintTarget({id,name,host,port,username,jumpProfileId,fingerprint}:Profile) {
  return {id,name,host,port,username,jumpProfileId:jumpProfileId ?? null,fingerprint}
}
export type FingerprintTarget = ReturnType<typeof fingerprintTarget>

export function requireLogins(profiles:Profile[]) {
  const i = profiles.findIndex(hop=>!hop.username)
  if (i >= 0) throw Error(hopLabel(profiles[i],i,profiles.length) + '缺少用户名，请先编辑连接补填。')
}

export function requirePins(api:Backend, profiles:Profile[], forwardId?:string) {
  requireLogins(profiles)
  const i = profiles.findIndex(hop=>!pinned(hop))
  if (i >= 0) {
    const id = profiles[profiles.length-1].id
    void api.invoke('audit_pin_rejection',{id,forwardId}).catch(()=>{})
    throw Error(hopLabel(profiles[i],i,profiles.length) + '缺少有效的 SHA256 指纹，请先直连核对或在「主机指纹」导入已核实的指纹。')
  }
}

export type ForwardRule = {
  id:string
  profileId:string
  name:string
  localHost:string
  localPort:number
} & (
  | { type:'local'; targetHost:string; targetPort:number }
  | { type:'dynamic' }
  | { type:'remote'; remotePort:number }
)
export type ForwardStatus = { rule:ForwardRule } & (
  | { phase:'stopped'; message?:string }
  | { phase:'starting' }
  | { phase:'running'; listenAddr:string; activeConnections:number; lastError?:string }
  | { phase:'error'; message:string }
)
export type Snapshot = {
  cpu: number
  memoryUsed: number
  memoryTotal: number
  diskUsed: number
  diskTotal: number
  load: number[]
  uptime: number
}
export const metrics = ['cpu','memory','disk'] as const
export type Metric = typeof metrics[number]
export const metricNames = {cpu:'CPU',memory:'内存',disk:'磁盘'}
export type Hours = 1 | 24 | 168
export type Series = { peak:number; mean:number; latest:number; points:[number,number][] }
export type Trend = { start:number; end:number; count:number; series:Series[] | null }
export type Thresholds = Record<Metric,{ enabled:boolean; percent:number }>
export type Change = { metric:Metric; threshold:number; value:number; high:boolean }
export type Reading = Snapshot & {
  timestamp:number; changes:Change[]; high:boolean[]
  historyError:string | null; alertError:string | null
}
export function percentages(s:Snapshot) {
  return [s.cpu, 100*s.memoryUsed/s.memoryTotal, 100*s.diskUsed/s.diskTotal]
}
export type Entry = { name: string; kind: 'dir' | 'file' | 'other'; size: number; modified: number | null }
export type Service = { name:string; load:string; active:string; sub:string; description:string }
export type JournalEntry = { timestamp:number; message:string }
export const journalLimits = [50,100,200,500] as const
export type JournalLimit = typeof journalLimits[number]
export type ProcessRow = {
  pid:number; ppid:number; user:string; cpu:number; memory:number; rssKib:number
  stat:string; elapsed:string; name:string
}
export type ContainerRow = {
  id:string; name:string; image:string; state:string; status:string; createdAt:string; ports:string
  group:'running'|'stopped'|'other'
}
export type WslDistro = { name:string; state:string; version:1|2; isDefault:boolean }
export type WslContainer = Pick<ContainerRow,'id'|'name'|'image'|'state'|'status'|'ports'>
export type WslLogs = { stdout:string; stderr:string }
export type ListeningPort = {
  protocol:'tcp'|'udp'; address:string; port:number; processes:{name:string; pid:number}[]
}
export type Filesystem = {
  source:string; mountPoint:string; totalKib:number; usedKib:number; availableKib:number; usePercent:number
}
export type NetworkInterface = {
  name:string; up:boolean; operState:string; mac:string | null; ipv4:string[]; ipv6:string[]
}
export type Listing = { path: string; files: Entry[]; truncated: boolean }
export type TransferPolicy = 'skip' | 'overwrite' | 'rename'
export type Progress = { bytes:number; total:number | null; percent:number | null; speed:number }
export type Transfer = {
  id:string; sessionId:string; serverName:string
  direction:'upload' | 'download'; name:string; destination:string
  phase:'waiting' | 'running' | 'completed' | 'cancelled' | 'failed'
  reason:string; conflict:boolean; cancellable:boolean; retryable:boolean; progress:Progress
}
export type TransferSnapshot = { rows:Transfer[]; progress:Progress }
export type DownloadFile = Pick<Entry,'name'|'size'>
export type ShellEvent = { data?: number[]; closed?: boolean; error?: string }
export type ImportSummary = { imported: number; skipped: number }
export type SshConfigRow = Pick<Profile,'name'|'host'|'port'|'username'> & {
  line:number; aliases:string[]; key:boolean; jump:string | null; warnings:string[]
  requested:boolean; blocked:string | null
}
export type SshConfigPreview = {
  token:string; total:number; rename:boolean; rows:SshConfigRow[]; warnings:string[]
}
export const auditCategories = {
  connection:'连接管理', config:'配置备份', terminal:'终端', metrics:'指标告警', sftp:'SFTP',
  services:'服务状态', processes:'进程状态', containers:'容器状态', ports:'监听端口', filesystems:'文件系统容量', interfaces:'网络接口',
  forward:'端口转发', snippet:'命令片段', mcp:'MCP 工具', audit:'日志管理',
}
export type AuditEvent = {
  timestamp:number
  source:'desktop'|'mcp'
  processId:number
  category:keyof typeof auditCategories
  action:string
  serverId:string | null
  serverName:string | null
  success:boolean
  summary:string
  fileName?:string
  sizeBytes?:number
  snippetName?:string
  tool?:string
  command?:string
  durationMs?:number
}
export type AuditSnapshot = { path:string; sizeBytes:number; events:AuditEvent[] }
export type SnippetDraft = { id: string; name: string; command: string; description: string }
export type Snippet = SnippetDraft & { updatedAt: number }
export type Size = { cols: number; rows: number }
export type Ticket = { fingerprint:string; profiles:Profile[]; secrets:Record<string,string> }
export type Connect = Size & Ticket & { sessionId: string; id: string }
export type Reachability = {
  checkedName:string
  isJump:boolean
  reachable:boolean
  latencyMs:number
  error:'timeout' | 'refused' | 'dns' | 'other' | null
  message:string
}
type Session = { sessionId: string }
export type Commands = {
  get_settings: [undefined, AppSettings]
  save_settings: [{settings:AppSettings}, void]
  reset_settings: [undefined, AppSettings]
  read_audit: [undefined, AuditSnapshot]
  clear_audit: [undefined, void]
  audit_pin_rejection: [{id:string; forwardId?:string}, void]
  audit_broadcast: [{outcomes:[string,boolean][]}, void]
  audit_terminal_copy: [{profileId:string; success:boolean}, void]
  export_terminal_text: [{profileId:string; fileName:string; text:string}, boolean]
  list_servers: [undefined, Profile[]]
  set_favorite: [{ id:string; favorite:boolean }, void]
  reset_fingerprint: [{ target:FingerprintTarget }, Profile[]]
  import_fingerprint: [{ target:FingerprintTarget; fingerprint:string }, Profile[]]
  check_reachability: [{ id:string }, Reachability]
  export_servers: [{ date: string }, number | null]
  import_servers: [undefined, ImportSummary | null]
  choose_ssh_config: [undefined, SshConfigPreview | null]
  select_ssh_config: [{token:string; selected:number[]; rename:boolean}, SshConfigPreview]
  confirm_ssh_config: [{token:string}, ImportSummary]
  cancel_ssh_config: [{token:string}, void]
  save_server: [{ profile: Profile }, Profile]
  delete_server: [{ id: string }, void]
  list_forwards: [undefined, ForwardRule[]]
  forward_statuses: [undefined, ForwardStatus[]]
  save_forward: [{ rule:ForwardRule }, ForwardRule]
  delete_forward: [{ id:string }, void]
  start_forward: [{ rule:ForwardRule } & Pick<Ticket,'profiles'|'secrets'>, void]
  stop_forward: [{ id:string }, void]
  list_snippets: [undefined, Snippet[]]
  save_snippet: [{ snippet: SnippetDraft }, Snippet]
  delete_snippet: [{ id: string }, void]
  data_directory: [undefined, string]
  inspect_host: [{ id: string }, string]
  connect: [Connect, Profile & {usageWarning?:string}]
  disconnect: [Session, void]
  terminal_input: [Session & {data:string; snippetName?:string; broadcastEnter?:boolean}, void]
  terminal_resize: [Session & Size, void]
  exec_command: [Session & { command: string }, { output: string; exitCode: number }]
  list_files: [Session & { path: string }, Listing]
  upload: [Session & { path:string }, number]
  download: [Session & { path:string; files:DownloadFile[] }, number]
  transfer_status: [undefined, TransferSnapshot]
  cancel_transfer: [{ id:string }, void]
  retry_transfer: [{ id:string }, void]
  resolve_transfer: [{ id:string; policy:TransferPolicy; all:boolean }, void]
  clear_transfers: [{ finished:boolean }, void]
  get_status: [Session, Reading]
  list_services: [Session, Service[]]
  read_journal: [Session & {unit:string; lines:JournalLimit}, JournalEntry[]]
  audit_journal_copy: [Session & {success:boolean}, void]
  list_processes: [Session, ProcessRow[]]
  list_containers: [Session, ContainerRow[]]
  list_wsl_distros: [undefined, WslDistro[]]
  list_wsl_containers: [{distro:string}, WslContainer[]]
  read_wsl_logs: [{distro:string; containerId:string}, WslLogs]
  open_wsl_terminal: [{distro:string}, void]
  list_ports: [Session, ListeningPort[]]
  list_filesystems: [Session, Filesystem[]]
  list_interfaces: [Session, NetworkInterface[]]
  metric_history: [{id:string; hours:Hours}, Trend]
  clear_metric_history: [{id:string}, void]
  metric_thresholds: [undefined, Thresholds]
  save_metric_thresholds: [{thresholds:Thresholds}, void]
  reset_metric_thresholds: [undefined, void]
}
export interface Backend {
  preview: boolean
  invoke<K extends keyof Commands>(name: K, args: Commands[K][0]): Promise<Commands[K][1]>
  listen(id: string, handler: (event: ShellEvent) => void): Promise<() => void>
  pickKey(): Promise<string | null>
}

export function bytes(n: number, digits = 1) {
  const i = n > 0 ? Math.min(Math.floor(Math.log(n) / Math.log(1024)), 4) : 0
  return (n / (1024 ** i)).toFixed(i ? digits : 0).replace(/\.0$/, '') + ' ' + ['B','KB','MB','GB','TB'][i]
}
export function uptime(sec: number) {
  const days = Math.floor(sec / 86400)
  return (days ? days + ' 天 ' : '') + Math.floor(sec / 3600) % 24 + ' 小时 ' + Math.floor(sec / 60) % 60 + ' 分'
}
export const address = (p: Profile) => (p.username || '待填用户名') + '@' + (p.host.includes(':') ? '[' + p.host + ']' : p.host) + ':' + p.port
