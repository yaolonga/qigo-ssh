// Browser-only fixtures. No network, local file access, password storage or OS commands.
import { metrics, metricNames, percentages, type Change, type Hours, type Reading, type Thresholds, type Trend,
  blank, fingerprintTarget, loginChanged, normalizeFingerprint, pinned, routeFor,
  type Backend, type Connect, type FingerprintTarget, type ForwardRule, type ForwardStatus, type Listing,
  type Profile, type Reachability, type ShellEvent, type Snapshot, type Snippet, type SnippetDraft } from './api'
import { defaults as appDefaults, settingsError, type AppSettings } from './settings'
import { snippetError } from './snippet'
import { broadcastError } from './commandText'
import { forwardNames, listenAddr, listenPort, validateForward } from './forward'
import type { AuditEvent, AuditSnapshot, ContainerRow, DownloadFile, Filesystem, ListeningPort, NetworkInterface, ProcessRow, Service, TransferPolicy } from './api'
import { PreviewTransfers } from './previewTransfers'
import { PreviewSshConfig } from './previewSshConfig'
import type { WslContainer, WslDistro, WslLogs } from './api'

const wslDistros: WslDistro[] = [
  {name:'Ubuntu-24.04',state:'Running',version:2,isDefault:true},
  {name:'开发环境',state:'正在运行',version:2,isDefault:false},
  {name:'Debian',state:'Stopped',version:2,isDefault:false},
  {name:'Legacy',state:'已停止',version:1,isDefault:false},
]
const wslContainers: WslContainer[] = [
  {id:'a1b2c3d4'.repeat(8),name:'local-api',image:'demo.invalid/harbor/api:2.1',state:'running',
    status:'Up 23 minutes (healthy)',ports:'127.0.0.1:8080->80/tcp, [::1]:8080->80/tcp'},
  {id:'b2c3d4e5'.repeat(8),name:'local-cache',image:'demo.invalid/cache:7',state:'paused',
    status:'Up 1 hour (Paused)',ports:'6379/tcp'},
  {id:'c3d4e5f6'.repeat(8),name:'local-build',image:'demo.invalid/build:4',state:'exited',
    status:'Exited (1) 5 minutes ago',ports:''},
]
const wslLogs: WslLogs[] = [
  {stdout:'10:12:04  服务启动\n10:12:05  Listening on port 80\n10:13:00  GET /health 200',stderr:''},
  {stdout:'',stderr:''},
  {stdout:'10:30:02  Building demo',stderr:'10:30:05  示例构建未通过检查'},
]

const snippets: Snippet[] = []
const servers: Profile[] = [
  ['Web Production', '192.0.2.10', 'deploy', '生产环境', 'Web,华东'],
  ['Database 01', '192.0.2.24', 'admin', '生产环境', '数据库,华东'],
  ['Staging', '198.51.100.8', 'ubuntu', '测试环境', 'Web,预发布'],
  ['Dev Sandbox', '203.0.113.5', 'dev', '', '开发'],
].map(([name, host, username, group, labels], i) => ({
  ...blank, name, id: String(i + 1), host, username, group, tags:labels.split(','), auth: 'key',
  lastUsedAt: i===1 ? Date.now()-3600000 : i===2 ? Date.now()-3*3600000 : null,
  keyPath: '/demo/key', fingerprint: 'SHA256:' + btoa(String.fromCharCode(i).repeat(32)).slice(0,43), mcp: i === 0,
}))
let sshConfig:PreviewSshConfig
const rules = new Map<string,ForwardRule>()
const forwards = new Map<string,ForwardStatus>()
const journal: AuditEvent[] = []
type Details = Pick<AuditEvent,'fileName'|'sizeBytes'|'snippetName'|'tool'|'command'|'durationMs'>
function record(category:AuditEvent['category'], action:string, summary:string,
                p?:Pick<Profile,'id'|'name'>, success=true, details:Details={}) {
  journal.unshift({
    timestamp:Date.now(), source:category==='mcp'?'mcp':'desktop', processId:category==='mcp'?1094:1082,
    category, action, summary,
    serverName:p?.name ?? null, serverId:category === 'metrics' || category === 'sftp' ? null : p?.id ?? null, success, ...details,
  })
}
record('config','import','导入 4 条连接，跳过 0 条')
record('connection','update','修改连接',servers[1])
record('terminal','connect','建立终端连接',servers[3],false)
record('forward','start','启动本地转发「测试数据库」 · 端口 15432',servers[1])
record('snippet','fill','填入命令片段',servers[2],true,{snippetName:'系统负载'})
record('sftp','download','下载文件',servers[2],true,{fileName:'README.md',sizeBytes:3840})
record('mcp','call','调用只读工具',servers[0],false,{tool:'get_status',durationMs:1520})
record('mcp','call','调用只读工具',servers[0],true,{tool:'exec_command',command:'df -h',durationMs:86})
journal.forEach((row,i)=>{ row.timestamp -= (i+1)*60000 })

function auditSnapshot():AuditSnapshot {
  const sizeBytes = new TextEncoder().encode(journal.map(e=>JSON.stringify(e)+'\n').join('')).length
  return {path:'演示模式 / audit.jsonl',sizeBytes,events:[...journal]}
}

function auditForward(rule:ForwardRule, start:boolean, success=true) {
  const description = (start?'启动':'停止')+forwardNames[rule.type]+'「'+rule.name+'」 · 端口 '+listenPort(rule)
  record('forward',start?'start':'stop',description,servers.find(p=>p.id===rule.profileId),success)
}
function ensureIdle(id:string) {
  const index = new Map(servers.map(p=>[p.id,p]))
  for (const {rule} of forwards.values()) {
    const owner = index.get(rule.profileId)
    if (owner && routeFor(owner,index).some(p=>p.id===id))
      throw Error('请先停止使用此连接的端口转发：「' + rule.name + '」')
  }
  for (const {profile} of sessions.values()) {
    if (routeFor(profile,index).some(p=>p.id===id)) throw Error('请先断开使用该主机的连接')
  }
}

function revoke(profile:Profile, index:Map<string,Profile>) {
  servers.forEach((s,i)=>{
    if (s.mcp && routeFor(s,index).includes(profile)) servers[i] = {...s,mcp:false}
  })
}

function changeFingerprint(target:FingerprintTarget, fingerprint:string | null) {
  const index = new Map(servers.map(s=>[s.id,s]))
  const p = index.get(target.id)
  if (!p) throw Error('连接不存在')
  const expected = fingerprintTarget(p)
  if ((Object.keys(expected) as (keyof FingerprintTarget)[]).some(key=>expected[key]!==target[key]))
    throw Error('连接或指纹已变更，请刷新列表后重新核对')
  if (fingerprint !== null && p.fingerprint === fingerprint) return [...servers]
  if (fingerprint !== null && p.fingerprint !== null) throw Error('已固定其他指纹，请先核实密钥轮换并重置')
  if (fingerprint === null && p.fingerprint === null) throw Error('该连接尚未固定指纹')
  ensureIdle(p.id)
  const i = servers.indexOf(p)
  revoke(p,index)
  servers[i] = {...p,fingerprint,mcp:false}
  if (fingerprint === null) record('connection','resetFingerprint','重置主机指纹',p)
  else record('connection','importFingerprint','导入主机指纹',p)
  return [...servers]
}

const listeners = new Map<string, (event: ShellEvent) => void>()
const sessions = new Map<string, { profile: Profile; line: string; started: number }>()
const webServices: Service[] = [
  {name:'harbor-gateway.service',load:'loaded',active:'active',sub:'running',description:'入口网关 · Web Gateway'},
  {name:'tide-sync.service',load:'loaded',active:'failed',sub:'failed',description:'资源同步任务'},
  {name:'island-cache.service',load:'loaded',active:'active',sub:'running',description:'页面缓存'},
  {name:'beacon-export.service',load:'masked',active:'inactive',sub:'dead',description:'报表导出'},
  {name:'jetty-setup.service',load:'loaded',active:'active',sub:'exited',description:'一次性初始化'},
  {name:'shore-worker.service',load:'loaded',active:'activating',sub:'start',description:'后台队列'},
]
const databaseServices: Service[] = [
  {name:'reef-store.service',load:'loaded',active:'active',sub:'running',description:'数据存储'},
  {name:'reef-archive.service',load:'loaded',active:'inactive',sub:'dead',description:'离线归档'},
]
const webProcesses: ProcessRow[] = [
  {pid:4102,ppid:320,user:'tide',cpu:125.4,memory:6.2,rssKib:524288,stat:'Rl',elapsed:'01:42:21',name:'tide worker'},
  {pid:320,ppid:1,user:'tide',cpu:21.7,memory:1.5,rssKib:126976,stat:'Sl',elapsed:'2-04:10:12',name:'tide-queue'},
  {pid:806,ppid:1,user:'coral',cpu:8.6,memory:18.7,rssKib:1572864,stat:'Ssl',elapsed:'14:02:18',name:'island-cache'},
  {pid:79,ppid:1,user:'beacon',cpu:3.2,memory:0.3,rssKib:28672,stat:'S',elapsed:'02:16',name:'资源同步'},
  {pid:1,ppid:0,user:'harbor',cpu:0.1,memory:0.1,rssKib:12288,stat:'Ss',elapsed:'28-06:42:00',name:'harbor-init'},
  {pid:5711,ppid:320,user:'tide',cpu:0,memory:0,rssKib:0,stat:'Z',elapsed:'00:08',name:'tide-job'},
]
const databaseProcesses: ProcessRow[] = [
  {pid:62,ppid:1,user:'reef',cpu:43.9,memory:23.2,rssKib:973824,stat:'Sl',elapsed:'4-00:03:25',name:'reef-store'},
  {pid:93,ppid:62,user:'reef',cpu:2.4,memory:0.2,rssKib:9216,stat:'D',elapsed:'00:39',name:'reef-archive'},
]
const gib = 1024 ** 2 // KiB per GiB
const rootDisk: Filesystem = {
  source:'/dev/vda1',mountPoint:'/',totalKib:100*gib,usedKib:42*gib,availableKib:58*gib,usePercent:42,
}
const webDisks: Filesystem[] = [
  rootDisk,
  {source:'/dev/vdb1',mountPoint:'/data',totalKib:500*gib,usedKib:450*gib,availableKib:50*gib,usePercent:90},
  {source:'tmpfs',mountPoint:'/run',totalKib:2*gib,usedKib:gib/4,availableKib:7*gib/4,usePercent:13},
  {source:'/dev/mapper/web-logs',mountPoint:'/var/log',totalKib:50*gib,usedKib:49*gib,availableKib:gib,usePercent:98},
]
const databaseDisks: Filesystem[] = [
  rootDisk,
  {source:'/dev/mapper/reef-db',mountPoint:'/srv/db',totalKib:1024*gib,usedKib:768*gib,availableKib:256*gib,usePercent:75},
]
const webInterfaces: NetworkInterface[] = [
  {name:'ens3',up:true,operState:'UP',mac:'02:00:00:ab:10:01',
    ipv4:['192.0.2.10/24','192.0.2.11/24'],ipv6:['2001:db8:10::a/64']},
  {name:'tunnel0',up:true,operState:'UNKNOWN',mac:null,ipv4:[],ipv6:['2001:db8:42::2/128']},
  {name:'ens4',up:false,operState:'DOWN',mac:'02:00:00:ab:10:02',ipv4:[],ipv6:[]},
]
const databaseInterfaces: NetworkInterface[] = [
  {name:'db0',up:true,operState:'UP',mac:'02:00:00:cd:20:01',ipv4:['192.0.2.24/24'],ipv6:[]},
  {name:'db1',up:true,operState:'DOWN',mac:'02:00:00:cd:20:02',ipv4:[],ipv6:[]},
]
const webPorts: ListeningPort[] = [
  {protocol:'udp',address:'[fe80::1]%eth0',port:546,processes:[]},
  {protocol:'tcp',address:'[::]',port:443,processes:[{name:'tide-gateway',pid:4102},{name:'tide worker',pid:4103}]},
  {protocol:'tcp',address:'127.0.0.1',port:8080,processes:[{name:'shore-api',pid:6200}]},
  {protocol:'udp',address:'127.0.0.53%lo',port:53,processes:[{name:'reef-dns',pid:708}]},
  {protocol:'tcp',address:'0.0.0.0',port:443,processes:[{name:'tide-gateway',pid:4102}]},
  {protocol:'tcp',address:'*',port:22,processes:[]},
]
const databasePorts: ListeningPort[] = [
  {protocol:'tcp',address:'[::1]',port:5432,processes:[{name:'reef-store',pid:2061}]},
  {protocol:'udp',address:'192.0.2.24',port:123,processes:[]},
]

const webContainers: ContainerRow[] = [
  {id:'a731ce294d85',name:'tide-worker',image:'demo.invalid/fleet:2.4',group:'other',state:'restarting',
    status:'Restarting (1) 8 seconds ago',createdAt:'2026-12-27 09:12:00 +0000 UTC',ports:''},
  {id:'9fab618ec340',name:'web-gateway',image:'demo.invalid/shore:1.8',group:'running',state:'running',
    status:'Up 2 days (healthy)',createdAt:'2026-12-26 18:45:13 +0000 UTC',ports:'127.0.0.1:8080->80/tcp, [::1]:8443->443/tcp'},
  {id:'3b84c52da160',name:'beacon-export',image:'demo.invalid/fleet:2.3',group:'stopped',state:'exited',
    status:'Exited (0) 4 hours ago',createdAt:'2026-12-25 13:00:05 +0000 UTC',ports:''},
  {id:'f923108a5ec4',name:'island-cache',image:'demo.invalid/coral:7',group:'running',state:'running',
    status:'Up 5 hours',createdAt:'2026-12-28 15:31:00 +0000 UTC',ports:'6379/tcp'},
  {id:'815bd3042ac9',name:'shore-sync',image:'demo.invalid/shore:1.7',group:'other',state:'paused',
    status:'Up 1 day (Paused)',createdAt:'2026-12-27 22:05:42 +0000 UTC',ports:''},
]
const databaseContainers: ContainerRow[] = [
  {id:'70ad48cebf16',name:'reef-store',image:'demo.invalid/lagoon:16',group:'running',state:'running',
    status:'Up 4 days',createdAt:'2026-12-24 04:00:00 +0000 UTC',ports:'127.0.0.1:5432->5432/tcp'},
  {id:'d40ac95f63b8',name:'reef-archive',image:'demo.invalid/vault:1',group:'stopped',state:'exited',
    status:'Exited (0) 2 hours ago',createdAt:'2026-12-28 19:00:00 +0000 UTC',ports:''},
]
const transfers = new PreviewTransfers(row=>{
  const cancel = row.phase==='cancelled'
  const up = row.direction==='upload'
  const action = cancel ? (up?'cancelUpload':'cancelDownload') : row.direction
  const summary = cancel ? (up?'取消上传':'取消下载') : up?'上传文件':'下载文件'
  record('sftp',action,summary,sessions.get(row.sessionId)?.profile,row.phase==='completed',
    {fileName:row.name,sizeBytes:row.progress.total ?? undefined})
})
function write(id: string, text: string) {
  listeners.get(id)?.({ data: Array.from(new TextEncoder().encode(text)) })
}
function hostname(p: Profile) { return p.name.toLowerCase().replace(/\W+/g, '-') }
function prompt(p: Profile) {
  return '\x1b[1;32m' + p.username + '@' + hostname(p) + '\x1b[0m:\x1b[1;34m~\x1b[0m$ '
}
function input(id: string, data: string) {
  const s = sessions.get(id)
  if (!s) return
  const p = s.profile
  const demo: Record<string, string> = {
    'whoami': p.username, 'hostname': hostname(p), 'pwd': '/home/' + p.username,
    'uptime': ' 14:32:07 up 28 days, 6:42,  1 user,  load average: 0.38, 0.42, 0.35',
    'ls': '\x1b[1;34mapps   backups   logs   scripts\x1b[0m   README.md   deploy.sh',
    'df -h': 'Filesystem      Size  Used Avail Use% Mounted on\r\n/dev/vda1       100G   42G   58G  42% /',
    'free -m': '            total   used   free   shared   buff/cache   available\r\nMem:         8192   3400   1120      124         3672        4792',
    'ss -lntu': 'Netid State   Recv-Q Send-Q Local Address:Port Peer Address:Port\r\ntcp   LISTEN  0      128    127.0.0.1:8080     0.0.0.0:*',
    'clear': '\x1b[2J\x1b[H', 'help': '演示命令  ls   pwd   uptime   df -h   free -m   ss -lntu   hostname   whoami   clear   exit',
  }
  if (data.startsWith('\x1b')) return
  for (const key of data) {
    if (key === '\r' || key === '\n') {
      const cmd = s.line.trim()
      s.line = ''
      if (cmd === 'exit') {
        record('terminal','disconnect','断开终端连接',p)
        transfers.disconnect(id); high.delete(id); sessions.delete(id); listeners.get(id)?.({closed:true}); return
      }
      const out = Object.hasOwn(demo,cmd) ? demo[cmd] : '演示终端仅支持示例命令，输入 help 查看。'
      write(id, '\r\n' + (cmd ? out + '\r\n' : '') + prompt(p))
    } else if (key === '\x7f' && s.line) {
      s.line = s.line.slice(0,-1)
      write(id,'\b \b')
    } else if (key === '\x03') {
      s.line = ''
      write(id, '^C\r\n' + prompt(p))
    } else if (key >= ' ' && key !== '\x7f') {
      s.line += key
      write(id,key)
    }
  }
}
function snapshot(id: string): Snapshot {
  const seconds = Math.floor((Date.now() - (sessions.get(id)?.started ?? Date.now())) / 1000)
  return {
    cpu: Math.round((18.4 + 5 * Math.sin(seconds / 3)) * 10) / 10,
    memoryUsed: 3564822856, memoryTotal: 8 * 1024 ** 3,
    diskUsed: 42 * 1024 ** 3, diskTotal: 100 * 1024 ** 3,
    load: [0.38,0.42,0.35], uptime: 2443320 + seconds,
  }
}
const defaults = ():Thresholds => ({
  cpu:{enabled:true,percent:90}, memory:{enabled:true,percent:90}, disk:{enabled:true,percent:90},
})
let thresholds = defaults()
let settings = appDefaults
const high = new Map<string,boolean[]>()
type Point = { timestamp:number; values:number[] }
const histories = new Map<string,Point[]>()
const hour = 3600_000
const initialTime = Date.now()
// A week's sparse fixtures, with a finer interval during the last hour.
for (const [i,server] of servers.entries()) {
  const rows:Point[] = []
  for (let t = 168*hour; t>0; t -= t>24*hour ? hour : t>hour ? 5*60000 : 30000) {
    const k = rows.length + i*11
    rows.push({timestamp:initialTime-t,values:[
      19 + 5*Math.sin(k*.74) + 4*Math.sin(k*1.9) + (k%37===0 ? 26 : 0),
      43 + 6*Math.sin(k*.16) + 2*Math.cos(k*.98),
      42 - 10*t/(168*hour) + 1.5*Math.cos(k*.23),
    ]})
  }
  histories.set(server.id,rows)
}

function trend(id:string, hours:Hours):Trend {
  const end = Date.now()
  const start = end - hours*hour
  const rows = (histories.get(id) ?? []).filter(p=>p.timestamp>=start && p.timestamp<=end)
  const series = rows.length ? metrics.map((_,i)=>{
    let peak=0, sum=0
    const points = rows.map(({timestamp,values}):[number,number]=>{
      peak = Math.max(peak,values[i])
      sum += values[i]
      return [timestamp,values[i]]
    })
    return {points,peak,mean:sum/rows.length,latest:rows[rows.length-1].values[i]}
  }) : null
  return {start,end,count:rows.length,series}
}

function collect(sessionId:string):Reading {
  const profile = sessions.get(sessionId)?.profile
  if (!profile) throw Error('连接已断开')
  const timestamp = Date.now()
  const s = snapshot(sessionId)
  const values = percentages(s)
  const rows = histories.get(profile.id) ?? []
  rows.push({timestamp,values})
  while (rows.length>100800 || rows[0].timestamp<timestamp-168*hour) rows.shift()
  histories.set(profile.id,rows)
  const changes:Change[] = []
  const before = high.get(sessionId)
  const flags = metrics.map((metric,i)=>{
    const value = values[i]
    const {enabled,percent:threshold} = thresholds[metric]
    const over = enabled && value>threshold
    if (enabled && over !== !!before?.[i]) {
      changes.push({metric,threshold,value,high:over})
      const summary = metricNames[metric]+(over?'超限':'已恢复')+' · 当前 '+value.toFixed(2)+'% · 阈值 '+threshold+'%'
      record('metrics',over?'high':'recovered',summary,profile,!over)
    }
    return over
  })
  high.set(sessionId,flags)
  return {...s,timestamp,changes,high:flags,historyError:null,alertError:null}
}

function listing(id: string, arg: string): Listing {
  const home = '/home/' + sessions.get(id)?.profile.username
  const resolved = new URL(arg, 'https://preview.invalid' + home + '/').pathname
  const path = decodeURIComponent(resolved).replace(/\/$/,'') || '/'
  const folders = path === '/' ? ['etc','home','opt','tmp','usr','var']
    : path === home ? ['apps','backups','logs','scripts']
    : path === '/home' ? [home.slice(6)] : []
  const files = path === home ? ['README.md','deploy.sh'] : folders.length ? [] : ['example.txt']
  const remote = transfers.directory(sessions.get(id)?.profile.id+'|'+path)
  files.forEach((name,i)=>{ if (!remote.has(name)) remote.set(name,(folders.length+i+1)*640) })
  return { path, truncated: false, files: [...folders,...remote.keys()].map((name,i) => ({
    name, kind: folders.includes(name) ? 'dir' : 'file', size: remote.get(name) ?? 0,
    modified: 1798527720 - i*31560,
  })) }
}

async function invoke(name: string, args?: unknown): Promise<unknown> {
  const a = args as Connect & { token:string; selected:number[]; rename:boolean; files:DownloadFile[]; policy:TransferPolicy; all:boolean; finished:boolean; path: string; profile: Profile; data: string; snippet: SnippetDraft;
    hours:Hours; thresholds:Thresholds; settings:AppSettings; rule:ForwardRule; snippetName?:string; target:FingerprintTarget; forwardId?:string; favorite:boolean
    profileId:string; success:boolean; broadcastEnter?:boolean; outcomes:[string,boolean][] }
  switch (name) {
    case 'list_wsl_distros': return wslDistros
    case 'list_wsl_containers':
    case 'read_wsl_logs':
    case 'open_wsl_terminal': {
      const {distro,containerId} = args as {distro:string; containerId?:string}
      if (!wslDistros.some(row=>row.name===distro)) throw Error('演示发行版不存在')
      if (name==='open_wsl_terminal') return
      if (distro==='Debian') throw Error('Docker 守护进程未启动，请在发行版内启动 Docker 后刷新。')
      if (distro==='Legacy') throw Error('未找到 Docker CLI，请在发行版内安装 Docker。')
      const rows = distro==='Ubuntu-24.04' ? wslContainers : []
      if (name==='list_wsl_containers') return rows
      const index = rows.findIndex(row=>row.id===containerId)
      if (index<0) throw Error('演示容器不存在')
      return wslLogs[index]
    }
    case 'get_settings': return {...settings}
    case 'save_settings': {
      const error = settingsError(a.settings)
      if (error) throw Error(error)
      settings = {...a.settings}
      return
    }
    case 'reset_settings': settings = appDefaults; return {...settings}
    case 'read_audit': return auditSnapshot()
    case 'audit_terminal_copy':
      record('terminal','copyTerminal','复制终端文本',servers.find(p=>p.id===a.profileId),a.success)
      return
    case 'export_terminal_text':
      record('terminal','exportTerminal','导出终端文本',servers.find(p=>p.id===a.profileId))
      return true
    case 'audit_broadcast': {
      const targets = a.outcomes.flatMap(([id])=>servers.filter(s=>s.id===id))
      const ok = a.outcomes.filter(([,success])=>success).length
      const failed = a.outcomes.length-ok
      record('terminal','broadcast',`终端命令广播 · 成功 ${ok} · 失败 ${failed}`,{
        name:targets.map(p=>p.name).join('、'), id:targets.map(p=>p.id).join('、'),
      },!failed)
      return
    }
    case 'clear_audit':
      journal.length = 0
      record('audit','clear','日志已清空')
      return
    case 'list_forwards': return [...rules.values()]
    case 'forward_statuses': return [...forwards.values()]
    case 'save_forward': {
      const rule = a.rule
      if (forwards.has(rule.id)) throw Error('请先停止该规则')
      if (!servers.some(p=>p.id===rule.profileId)) throw Error('所属连接不存在')
      if (rule.id && rules.get(rule.id)?.profileId!==rule.profileId) throw Error('转发规则不存在或所属连接不匹配')
      validateForward(rule,[...rules.values()])
      const saved = {...rule,id:rule.id || crypto.randomUUID()}
      rules.set(saved.id,saved)
      return saved
    }
    case 'delete_forward': {
      if (forwards.has(a.id)) throw Error('请先停止该规则')
      if (!rules.delete(a.id)) throw Error('转发规则不存在')
      return
    }
    case 'start_forward': {
      const rule = rules.get(a.rule.id)
      if (!rule) throw Error('转发规则不存在')
      if (forwards.has(rule.id)) throw Error('请先停止该规则')
      const status = {rule,phase:'starting'} as const
      forwards.set(rule.id,status)
      setTimeout(()=>{
        if (forwards.get(rule.id)===status) {
          forwards.set(rule.id,{rule,phase:'running',listenAddr:listenAddr(rule),activeConnections:0})
          auditForward(rule,true)
        }
      },600)
      return
    }
    case 'stop_forward': {
      const status = forwards.get(a.id)
      if (status) auditForward(status.rule,false)
      forwards.delete(a.id)
      return
    }
    case 'list_snippets': return [...snippets]
    case 'save_snippet': {
      const issue = snippetError(a.snippet)
      if (issue) throw new Error(issue)
      const { id } = a.snippet
      const index = id ? snippets.findIndex(s=>s.id===id) : snippets.length
      if (index < 0) throw new Error('片段不存在')
      const saved = { ...a.snippet, id:id || crypto.randomUUID(), updatedAt:Date.now() }
      snippets[index] = saved
      return saved
    }
    case 'delete_snippet': {
      const index = snippets.findIndex(s=>s.id===a.id)
      if (index < 0) throw new Error('片段不存在')
      snippets.splice(index,1)
      return
    }
    case 'list_servers': return [...servers]
    case 'set_favorite': {
      const i = servers.findIndex(p=>p.id===a.id)
      if (i < 0) throw Error('连接不存在')
      servers[i] = {...servers[i],favorite:a.favorite}
      return
    }
    case 'reset_fingerprint': return changeFingerprint(a.target,null)
    case 'import_fingerprint': return changeFingerprint(a.target,normalizeFingerprint(a.fingerprint))
    case 'audit_pin_rejection': {
      const p = servers.find(s=>s.id===a.id)
      const rule = a.forwardId && rules.get(a.forwardId)
      if (rule) auditForward(rule,true,false)
      else if (p) record('terminal','connect','建立终端连接',p,false)
      return
    }
    case 'check_reachability': {
      const index = new Map(servers.map(s=>[s.id,s]))
      const target = index.get(a.id)
      if (!target) throw Error('连接不存在')
      const [entry] = routeFor(target,index)
      const i = servers.indexOf(entry)
      await new Promise(resolve=>setTimeout(resolve,350 + (i % 4) * 220))
      const refused = entry.id === '4'
      return {
        checkedName:entry.name, isJump:entry !== target, reachable:!refused, latencyMs:12 + i * 7,
        error:refused ? 'refused' : null, message:refused ? '连接被拒绝' : 'TCP 可达',
      } satisfies Reachability
    }
    case 'choose_ssh_config':
      sshConfig = new PreviewSshConfig(servers)
      return sshConfig.plan()
    case 'select_ssh_config': return sshConfig.plan(a.token,a.selected,a.rename)
    case 'cancel_ssh_config': return sshConfig.cancel(a.token)
    case 'confirm_ssh_config': {
      const {names,summary} = sshConfig.confirm(a.token)
      record('config','importSshConfig',`OpenSSH 导入 ${summary.imported} 条连接，跳过 ${summary.skipped} 条` +
        names.map(n=>'「'+n+'」').join(''))
      return summary
    }
    case 'import_servers':
    case 'export_servers': throw new Error('演示模式不支持导入或导出配置，请使用桌面客户端。')
    case 'data_directory': return '演示数据仅保存在本页内存中'
    case 'save_server': {
      const p = { ...a.profile }
      ensureIdle(p.id)
      const index = new Map(servers.map(s=>[s.id,s]))
      routeFor(p,index)
      const before = index.get(p.id)
      p.favorite = before?.favorite ?? false
      p.lastUsedAt = before?.lastUsedAt ?? null
      p.fingerprint = before && before.host===p.host && before.port===p.port ? before.fingerprint : null
      if (!p.id) { p.id = crypto.randomUUID(); servers.push(p) }
      else if (!before) throw Error('连接不存在')
      else {
        if (loginChanged(before,p)) {
          p.mcp = false
          revoke(before,index)
        }
        servers[servers.findIndex(s=>s.id===p.id)] = p
      }
      record('connection',before?'update':'create',before?'修改连接':'新增连接',p)
      return p
    }
    case 'delete_server': {
      ensureIdle(a.id)
      const names = [...rules.values()].filter(r=>r.profileId===a.id).map(r=>'「'+r.name+'」')
      if (names.length) throw Error('请先删除引用此连接的转发规则：' + names.join('、'))
      const user = servers.find(p=>p.jumpProfileId === a.id)
      if (user) throw Error('「' + user.name + '」正在使用此跳板机，请先解除引用')
      const i = servers.findIndex(p=>p.id===a.id)
      if (i < 0) throw Error('连接不存在')
      histories.delete(a.id)
      record('connection','delete','删除连接',servers.splice(i,1)[0])
      return
    }
    case 'inspect_host': return 'SHA256:' + 'A'.repeat(43)
    case 'connect': {
      const i = servers.findIndex(r=>r.id===a.id)
      if (i < 0) throw Error('连接不存在')
      const route = routeFor(servers[i],new Map(servers.map(s=>[s.id,s])))
      if (route.length > 1 && !route.every(pinned)) throw Error('跳板路径缺少指纹')
      if (servers[i].fingerprint === null) {
        if (a.fingerprint !== 'SHA256:' + 'A'.repeat(43)) throw Error('请先核对主机指纹')
        servers[i] = {...servers[i],fingerprint:a.fingerprint}
      }
      const started = Date.now()
      const p = servers[i] = {...servers[i],lastUsedAt:started}
      sessions.set(a.sessionId,{ profile:p, line:'', started })
      record('terminal','connect','建立终端连接',p)
      write(a.sessionId, '\x1b[1;37mWelcome to Ubuntu 24.04.2 LTS\x1b[0m (GNU/Linux 6.8.0-52-generic x86_64)\r\n\r\n'
        + ' \x1b[36m*\x1b[0m Documentation:  https://help.ubuntu.com\r\n \x1b[36m*\x1b[0m Management:     https://landscape.canonical.com\r\n\r\n'
        + 'Last login: Tue Dec 29 14:31:08 2026 from 192.0.2.42\r\n' + prompt(p))
      input(a.sessionId,'uptime\rls\r')
      return p
    }
    case 'disconnect':
      record('terminal','disconnect','断开终端连接',sessions.get(a.sessionId)?.profile)
      transfers.disconnect(a.sessionId)
      high.delete(a.sessionId)
      sessions.delete(a.sessionId)
      return
    case 'terminal_input':
      if (a.broadcastEnter!==undefined) {
        const session = sessions.get(a.sessionId)
        if (!session) throw Error('终端连接已关闭')
        if (a.snippetName!==undefined || (a.broadcastEnter && !a.data.endsWith('\r')) ||
          broadcastError(a.broadcastEnter ? a.data.slice(0,-1) : a.data)) throw Error('广播输入无效')
        if (session.profile.id==='4') throw Error('输入队列已满或连接已断开')
      }
      if (a.snippetName) record('snippet','fill','填入命令片段',sessions.get(a.sessionId)?.profile,
        sessions.has(a.sessionId),{snippetName:a.snippetName})
      input(a.sessionId, a.data)
      return
    case 'terminal_resize': return
    case 'list_files': return listing(a.sessionId, a.path)
    case 'upload':
    case 'download': {
      const profile = sessions.get(a.sessionId)?.profile
      if (!profile) throw Error('连接已断开')
      if (name==='download' && !a.files?.length) throw Error('请选择要下载的文件')
      return transfers.enqueue(a.sessionId,profile.name,profile.id+'|'+a.path,name,name==='download'?a.files:undefined)
    }
    case 'transfer_status': return transfers.snapshot()
    case 'cancel_transfer': return transfers.cancel(a.id)
    case 'retry_transfer': return transfers.retry(a.id)
    case 'resolve_transfer': return transfers.resolve(a.id,a.policy,a.all)
    case 'clear_transfers': return transfers.clear(a.finished)
    case 'get_status': return collect(a.sessionId)
    case 'list_interfaces':
    case 'list_filesystems':
    case 'list_ports':
    case 'list_containers':
    case 'list_processes':
    case 'list_services': {
      const session = sessions.get(a.sessionId)
      await new Promise(resolve=>setTimeout(resolve,250))
      const connected = !!session && sessions.get(a.sessionId)===session
      if (name==='list_interfaces') {
        const id = session?.profile.id
        record('interfaces','listInterfaces','读取网络接口',session?.profile,connected && id!=='4')
        if (!connected) throw Error('连接已断开')
        if (id==='4') throw Error('远端找不到 ip 命令，请检查 iproute2 安装和命令路径')
        return id==='2' ? databaseInterfaces : id==='3' ? [] : webInterfaces
      }
      if (name==='list_filesystems') {
        const id = session?.profile.id
        record('filesystems','listFilesystems','读取文件系统容量',session?.profile,connected && id!=='4')
        if (!connected) throw Error('连接已断开')
        if (id==='4') throw Error('远端找不到 df 命令，请检查安装和命令路径')
        return id==='2' ? databaseDisks : id==='3' ? [{...rootDisk,source:'overlay'}] : webDisks
      }
      if (name==='list_ports') {
        const id = session?.profile.id
        record('ports','listPorts','读取监听端口',session?.profile,connected && id!=='4')
        if (!connected) throw Error('连接已断开')
        if (id==='4') throw Error('远端找不到 ss 命令，请检查 iproute2 安装和命令路径')
        return id==='2' ? databasePorts : id==='3' ? [] : webPorts
      }
      if (name==='list_containers') {
        const id = session?.profile.id
        record('containers','listContainers','读取 Docker 容器状态',session?.profile,connected && id!=='4')
        if (!connected) throw Error('连接已断开')
        if (id==='4') throw Error('没有权限读取 Docker 容器，请检查当前用户的套接字访问权限')
        return id==='2' ? databaseContainers : id==='3' ? [] : webContainers
      }
      if (name==='list_processes') record('processes','listProcesses','读取进程状态',session?.profile,connected)
      else record('services','listServices','读取 systemd 服务状态',session?.profile,connected)
      if (!connected) throw Error('连接已断开')
      if (name==='list_processes') return session.profile.id==='2' ? databaseProcesses : webProcesses
      return session.profile.id==='2' ? databaseServices : webServices
    }
    case 'metric_history': return trend(a.id,a.hours)
    case 'clear_metric_history': histories.delete(a.id); return
    case 'metric_thresholds': return thresholds
    case 'reset_metric_thresholds': thresholds = defaults(); return
    case 'save_metric_thresholds':
      for (const key of metrics) {
        const n = a.thresholds[key].percent
        if (!Number.isInteger(n) || n<1 || n>100) throw Error('告警阈值必须为 1 到 100 的整数')
      }
      thresholds = a.thresholds
      for (const [id,flags] of high) high.set(id,flags.map((v,i)=>v && thresholds[metrics[i]].enabled))
      return
    default: throw new Error('请在桌面客户端中使用该功能')
  }
}
export const preview: Backend = {
  preview: true, invoke: invoke as Backend['invoke'],
  async listen(id,handler) { listeners.set(id,handler); return () => listeners.delete(id) },
  async pickKey() { return '/demo/key' },
}
