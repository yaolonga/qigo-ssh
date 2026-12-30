// Virtual files and a deterministic first-attempt failure for the browser demo.
// No native commands, File APIs, fetch, or persistent storage.
import type { DownloadFile, Progress, Transfer, TransferPolicy, TransferSnapshot } from './api'

type Job = {
  row:Transfer
  batch:string
  directory:string
  policy?:TransferPolicy
  fail:boolean
  timer?:number
}
type Direction = Transfer['direction']
const active = (row:Transfer) => row.phase==='running' || row.phase==='waiting'
const progress = (bytes:number,total:number,speed=0,done=false):Progress => ({
  bytes,total,speed,percent:done?100:total?Math.min(99,Math.floor(100*bytes/total)):0,
})
const uploads = [
  {name:'sample.csv',size:3145728}, {name:'README.md',size:4096}, {name:'retry.zip',size:2097152},
]

export class PreviewTransfers {
  private jobs:Job[] = []
  private local = new Map([['README.md',100],['deploy.sh',200]])
  private remote = new Map<string,Map<string,number>>()

  constructor(private audit:(row:Transfer)=>void) {}

  directory(key:string) {
    if (!this.remote.has(key)) this.remote.set(key,new Map())
    return this.remote.get(key)!
  }

  enqueue(sessionId:string,serverName:string,directory:string,direction:Direction,files:DownloadFile[]=uploads) {
    const batch = crypto.randomUUID()
    for (const {name,size} of files) {
      this.jobs.push({batch,directory,fail:direction==='upload' && name==='retry.zip',row:{
        id:crypto.randomUUID(), sessionId,serverName,direction,name,destination:name,
        phase:'waiting',reason:'',conflict:false,cancellable:true,retryable:false,progress:progress(0,size),
      }})
    }
    this.start(sessionId)
    return files.length
  }

  private finish(job:Job,phase:'completed'|'cancelled'|'failed',reason='') {
    const r = job.row
    window.clearInterval(job.timer)
    r.phase=phase
    r.reason=reason
    r.conflict=false
    r.cancellable=false
    r.retryable=phase==='failed'
    r.progress.speed=0
    this.audit(r)
  }

  private start(sessionId:string) {
    for (const job of this.jobs) {
      const r = job.row
      if (r.sessionId!==sessionId || !active(r)) continue
      if (r.phase==='running' || r.conflict) return
      const target = r.direction==='download' ? this.local : this.directory(job.directory)
      if (target.has(r.name)) {
        if (!job.policy) { r.conflict=true; return }
        if (job.policy==='skip') { this.finish(job,'cancelled','已跳过同名文件'); continue }
        if (job.policy==='rename') {
          const dot = r.name.lastIndexOf('.')
          const i = dot>0 ? dot : r.name.length
          let n = 1
          while (target.has(r.destination)) r.destination=r.name.slice(0,i)+' ('+(n++)+')'+r.name.slice(i)
        }
      }
      r.phase='running'
      const start = performance.now()
      const total = r.progress.total ?? 0
      const duration = total>1024*1024 ? 3000 : 1450
      job.timer=window.setInterval(()=>{
        const elapsed = performance.now()-start
        const count = Math.min(total,Math.floor(total*elapsed/duration))
        const done = elapsed>=duration
        r.progress=progress(count,total,Math.round(count*1000/elapsed),done)
        if (job.fail && elapsed>=duration/2) {
          this.finish(job,'failed','模拟写入中断，请重试')
        } else if (done) {
          target.set(r.destination,total)
          this.finish(job,'completed')
        } else return
        this.start(sessionId)
      },100)
      return
    }
  }

  private get(id:string) {
    const job = this.jobs.find(j=>j.row.id===id)
    if (!job) throw Error('传输任务已移除')
    return job
  }

  cancel(id:string) {
    const job = this.get(id)
    if (!job.row.cancellable) throw Error('任务已结束')
    this.finish(job,'cancelled','用户取消')
    this.start(job.row.sessionId)
  }

  retry(id:string) {
    const job = this.get(id)
    if (!job.row.retryable) throw Error('此任务无法重试')
    this.jobs.splice(this.jobs.indexOf(job),1)
    const row = {...job.row,id:crypto.randomUUID(),phase:'waiting' as const,destination:job.row.name,
      reason:'',retryable:false,cancellable:true,progress:progress(0,job.row.progress.total ?? 0)}
    this.jobs.push({row,batch:crypto.randomUUID(),directory:job.directory,fail:false})
    this.start(row.sessionId)
  }

  resolve(id:string,policy:TransferPolicy,all:boolean) {
    const job = this.get(id)
    if (!['skip','rename','overwrite'].includes(policy)) throw Error('请选择冲突处理方式')
    if (!job.row.conflict) throw Error('冲突已处理或任务已结束')
    for (const j of this.jobs) if (j===job || (all && j.batch===job.batch)) j.policy=policy
    job.row.conflict=false
    this.start(job.row.sessionId)
  }

  disconnect(sessionId:string) {
    for (const job of this.jobs) {
      if (job.row.sessionId!==sessionId) continue
      if (active(job.row)) this.finish(job,'cancelled','连接已断开')
      job.row.retryable=false
    }
  }

  clear(finished:boolean) {
    this.jobs=this.jobs.filter(j=>finished ? active(j.row) : j.row.phase!=='completed')
  }

  snapshot():TransferSnapshot {
    const rows=this.jobs.map(j=>structuredClone(j.row))
    const counted=rows.filter(r=>active(r) || r.phase==='completed')
    let bytes=0,total=0,speed=0
    for (const r of counted) {
      bytes+=r.progress.bytes
      total+=r.progress.total ?? 0
      speed+=r.progress.speed
    }
    return {rows,progress:progress(bytes,total,speed,!!counted.length && !counted.some(active))}
  }
}
