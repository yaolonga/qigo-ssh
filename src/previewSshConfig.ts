// Browser-only simulation for this fixed text. The desktop parser and the
// selected file stay in Rust. No user input or paths enter this fixture.
import { blank, type Profile, type SshConfigPreview, type SshConfigRow } from './api'

const sample = `# OpenSSH demo
Include other.conf
Host harbor-gate gateway
  HostName = 192.0.2.40
  User ops
  Port 2222
  IdentityFile "~/demo key"
Host reports
  HostName reports.invalid
  User analyst
  ProxyJump gateway
Host Staging
  HostName staging.invalid
  User demo
Host web-copy
  HostName 192.0.2.10
  User deploy
Host draft
Host isolated
  ProxyJump absent
Host wrong-port
  Port 70000
Host *
Host !private`

function fixture() {
  const warnings:string[] = []
  const hosts:{profile:Profile; line:number; aliases:string[]; proxy?:string; invalid?:string}[] = []
  let total = 0
  for (const [i,text] of sample.split('\n').entries()) {
    const line = i+1
    const [key,...args] = text.trim().split(/\s*=\s*|\s+/)
    const value = args.join(' ').replace(/^"|"$/g,'')
    if (key==='Include') warnings.push(`第 ${line} 行：已跳过 Include，未读取引用文件`)
    if (key==='Host') {
      total++
      if (/[*?!]/.test(value)) warnings.push(`第 ${line} 行：已跳过 Host ${value.startsWith('!')?'否定':'通配'}模式`)
      else hosts.push({line,aliases:args.slice(1),profile:{...blank,id:crypto.randomUUID(),name:args[0],host:args[0]}})
    }
    const host = hosts.at(-1)
    if (!host) continue
    switch (key) {
      case 'HostName': host.profile.host = value; break
      case 'User': host.profile.username = value; break
      case 'Port':
        if (Number(value)>65535) host.invalid = `第 ${line} 行：端口无效，Port 须为 1–65535 的整数`
        else host.profile.port = Number(value)
        break
      case 'IdentityFile':
        host.profile.auth = 'key'
        host.profile.keyPath = value.replace('~/','/demo/')
        break
      case 'ProxyJump': host.proxy = value
    }
  }
  return {hosts,warnings,total}
}

const sameTarget = (a:Profile,b:Profile) =>
  a.host.toLowerCase()===b.host.toLowerCase() && a.port===b.port && a.username===b.username

export class PreviewSshConfig {
  private readonly sample = fixture()
  private token = ''
  private additions:Profile[] = []
  constructor(private servers:Profile[]) {}

  private check(token:string) {
    if (!token || this.token!==token) throw Error('预览已失效，请重新选择文件')
  }
  cancel(token:string) {
    this.check(token)
    this.token = ''
    this.additions = []
  }
  confirm(token:string) {
    this.check(token)
    const names = this.additions.map(p=>p.name)
    this.servers.push(...this.additions)
    this.cancel(token)
    return {names,summary:{imported:names.length,skipped:this.sample.total-names.length}}
  }

  plan(token?:string,selected?:number[],rename=false):SshConfigPreview {
    if (token!==undefined) this.check(token)
    const {hosts,warnings,total} = this.sample
    const names = new Set(this.servers.map(p=>p.name.toLowerCase()))
    this.additions = []
    const rows = hosts.map(({profile:p,line,aliases,invalid,proxy},i)=>{
      const row:SshConfigRow = {
        line,name:p.name,host:p.host,port:p.port,username:p.username,key:p.auth==='key',aliases,
        requested:selected?.includes(i) ?? true,jump:null,blocked:invalid ?? null,
        warnings:p.username ? [] : ['用户名留空，使用前请编辑补填'],
      }
      let jumpProfileId:string | null = null
      if (proxy) {
        const parent = hosts.find(h=>h.aliases.includes(proxy) || h.profile.name===proxy)
        const hop = this.additions.find(h=>h.id===parent?.profile.id)
        const saved = this.servers.filter(h=>parent ? sameTarget(h,parent.profile) : h.name===proxy)
        const fallback = saved.length===1 && !saved[0].jumpProfileId &&
          (!parent || !selected || selected.includes(hosts.indexOf(parent))) ? saved[0] : undefined
        if (hop || fallback) {
          row.jump = hop ? hop.name+'（本批）' : fallback!.name+'（已有）'
          jumpProfileId = (hop ?? fallback!).id
        } else {
          row.jump = parent ? parent.profile.name+'（本批）' : '未解析'
          row.blocked = parent ? '所需跳板机未勾选或不可导入，已跳过以免直连' : 'ProxyJump 引用的跳板机不存在，已跳过以免直连'
        }
      }
      if (row.requested && !row.blocked) {
        const conflict = names.has(p.name.toLowerCase()) ? '连接名称重复' :
          this.servers.some(s=>sameTarget(p,s)) ? '地址、端口和用户名重复' : ''
        if (conflict && rename) {
          let n = 0
          do { row.name = p.name+' ('+(++n)+')' } while (names.has(row.name.toLowerCase()))
          row.warnings.push(conflict+'，已从「'+p.name+'」自动重命名')
        } else if (conflict) row.blocked = conflict
        if (!row.blocked) {
          names.add(row.name.toLowerCase())
          this.additions.push({...p,name:row.name,jumpProfileId})
        }
      }
      return row
    })
    this.token = crypto.randomUUID()
    return {rows,warnings,total,rename,token:this.token}
  }
}
