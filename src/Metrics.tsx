import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { bytes, metricNames, metrics, percentages, uptime, type Backend, type Hours, type Metric,
  type Profile, type Reading, type Series, type Thresholds, type Trend } from './api'
import { Modal } from './Dialogs'
import { Button, Icon } from './Icon'
import { historyStatsFileName, serializeHistoryStats, summarizeHistory,
  type HistoryStats } from './historyStats'
import { metricEpisodes, type MetricEpisode } from './metricEpisodes'
import { metricGaps, type MetricGaps } from './metricGaps'
import { jumpThreshold, metricTrend, slopeThreshold } from './metricTrend'
import { formatStatistic, metricReport, metricsCsv } from './metricsExport'
import { serializeThresholds, thresholdFileName, thresholdSummary, validThresholdPercent } from './thresholdSummary'

const ranges = [[1,'1 小时'], [24,'24 小时'], [168,'全部']] as const
const clock = new Intl.DateTimeFormat('zh-CN',{ hour:'2-digit',minute:'2-digit',hourCycle:'h23' })
const date = new Intl.DateTimeFormat('zh-CN',{ month:'2-digit',day:'2-digit' })
const fullTime = (t:number) => new Date(t).toLocaleString('zh-CN',{hour12:false})
const percent = (n:number) => n.toFixed(1)+'%'

type Notice = { text:string; warning:boolean }
type Report = (notice:Notice)=>void

// Keep concurrent alerts separate from transient terminal and file messages.
export function useMetricNotices() {
  const [messages,set] = useState<(Notice & {id:number})[]>([])
  const sequence = useRef(0)
  const dismiss = useCallback((id:number)=>set(list=>list.filter(m=>m.id!==id)),[])
  const report = useCallback((notice:Notice)=>{
    const id = ++sequence.current
    set(list=>[...list,{...notice,id}])
    window.setTimeout(()=>dismiss(id),8000)
  },[dismiss])
  const notices = <div className="metric-notices">
    {messages.map(m=><div key={m.id} role={m.warning?'alert':'status'} className={m.warning?'over':'recovered'}>
      <Icon name={m.warning?'bell':'check'}/><span>{m.text}</span>
      <Button icon="close" label="关闭指标提示" onClick={()=>dismiss(m.id)}/>
    </div>)}
  </div>
  return {notices,report}
}

type Props = { api:Backend; profile:Profile }

// One timer per live tab. Closing the panel only unmounts the history view.
export function Metrics({ api,profile,sessionId,visible,report }:Props & {
  sessionId:string; visible:boolean; report:Report
}) {
  const [reading,update] = useState<Reading>()
  const [error,warn] = useState('')
  const [busy,wait] = useState(true)
  const [tick,refresh] = useState(0)
  const lastIssue = useRef('')
  useEffect(()=>{
    let cancelled = false, timer = 0
    async function sample() {
      wait(true)
      try {
        const next = await api.invoke('get_status',{sessionId})
        if (cancelled) return
        update(next); warn('')
        const issue = [next.historyError,next.alertError].filter(Boolean).join(' · ')
        if (issue && lastIssue.current!==issue) report({warning:true,text:profile.name+' · '+issue})
        lastIssue.current = issue
        for (const change of next.changes) {
          const text = profile.name+' · '+metricNames[change.metric]+(change.high?' 超限':' 已恢复')+
            ' · 当前 '+change.value.toFixed(2)+'% · 阈值 '+change.threshold+'%'
          report({text,warning:change.high})
        }
      } catch (e) { if (!cancelled) warn(String(e)) }
      finally {
        if (!cancelled) {
          wait(false)
          timer = window.setTimeout(sample,5000)
        }
      }
    }
    void sample()
    return ()=>{ cancelled=true; clearTimeout(timer) }
  },[api,sessionId,profile.name,tick,report])
  if (!visible) return null
  return <div className="metric-body">
    <MetricPanel key={profile.id} api={api} profile={profile} reading={reading} error={error}
      busy={busy} refresh={()=>refresh(n=>n+1)}/>
  </div>
}

export function HistoryDialog({api,profile,close}:Props & {close:()=>void}) {
  return <Modal title="指标历史" className="history-dialog" close={close}>
    <div className="history-name"><Icon name="server"/>{profile.name}</div>
    <MetricPanel key={profile.id} api={api} profile={profile}/>
  </Modal>
}

type History = { hours:Hours; trend:Trend; report:ReturnType<typeof metricReport> }

function MetricPanel({api,profile,reading:s,error,busy,refresh}:Props & {
  reading?:Reading; error?:string; busy?:boolean; refresh?:()=>void
}) {
  const id = profile.id
  const [hours,range] = useState<Hours>(1)
  const [loaded,setHistory] = useState<History>()
  const history = loaded?.hours===hours ? loaded : undefined
  const trend = history?.trend
  const rows = history?.report.rows
  const gaps = useMemo(()=>metricGaps(rows?.map(row=>row.timestamp) ?? []),[rows])
  const [issue,problem] = useState('')
  const [tick,reload] = useState(0)
  const [dialog,show] = useState<'clear'|'limits'>()
  const [clearing,wait] = useState(false)
  const [clearError,warn] = useState('')
  const [clearedAt,cleared] = useState<Reading>()
  useEffect(()=>{
    let cancelled = false
    api.invoke('metric_history',{id,hours}).then(data=>{
      if (cancelled) return
      setHistory(previous=>({hours,trend:data,report:metricReport(data,s,previous?.report.rows)}))
      problem('')
    }).catch(e=>{if (!cancelled) {setHistory(undefined); problem(String(e))}})
    return ()=>{cancelled=true}
  },[api,id,hours,s,tick])
  async function clear() {
    wait(true); warn('')
    try {
      await api.invoke('clear_metric_history',{id})
      show(undefined); setHistory(undefined); problem(''); cleared(s); reload(n=>n+1)
    } catch (e) { warn(String(e)) }
    finally { wait(false) }
  }
  const current = s && percentages(s)
  const historyIssue = issue || (clearedAt!==s && s?.historyError)
  return <>
    <div className="metric-heading">
      {refresh && <><Icon name="pulse" size={17}/><h2>资源监控</h2></>}
      {!refresh && <span>本地记录</span>}
      <span className="grow"/>
      {s && <div className="updated" title="上次更新">
        <i className={'dot'+(error?'':' on')}/>
        <time dateTime={new Date(s.timestamp).toISOString()}>{new Date(s.timestamp).toLocaleTimeString('zh-CN',{hour12:false})}</time>
      </div>}
      <Button label="告警阈值" icon="bell" onClick={()=>show('limits')}/>
      <Button label={refresh?'刷新状态':'刷新历史'} icon="refresh" disabled={busy}
        onClick={refresh ?? (()=>reload(n=>n+1))}/>
    </div>
    <div className="range" role="group" aria-label="历史时间范围">
      {ranges.map(([n,label])=><button key={n} aria-pressed={hours===n}
        title={n===168?'全部保留历史（最多 7 天）':undefined} onClick={()=>{
          if (hours!==n) {range(n); problem('')}
        }}>{label}</button>)}
    </div>
    <details className="history-details">
      <summary><Icon name="down" size={14}/>历史汇总与导出
        <span className="grow"/>{trend && <span>{trend.count.toLocaleString('zh-CN')} 条采样</span>}
      </summary>
      <HistoryExport history={history} loading={!history && !issue} gaps={gaps}/>
      {history && <HistoryTrend report={history.report} gaps={gaps}/>}
      {history && <HistoryEpisodes api={api} report={history.report} gaps={gaps} openLimits={()=>show('limits')}/>}
      <div className="history-tools">
        <span>本地历史</span>
        <button className="danger" onClick={()=>{warn('');show('clear')}}><Icon name="trash" size={13}/>清空重建</button>
      </div>
    </details>
    {error && <div className="warning">{error}</div>}
    {s?.alertError && <div className="warning">{s.alertError}</div>}
    {historyIssue && <div className="warning history-issue">{historyIssue}</div>}
    {!s && busy && <div className="hint">正在采样…</div>}
    {!issue && !trend && <div className="hint">正在读取历史…</div>}
    {history && !history.report.rows.length && <div className="hint empty-history">所选时段暂无指标历史，无法导出</div>}
    {metrics.map((key,i)=>{
      const series = trend?.series?.[i]
      const value = current?.[i] ?? series?.latest
      if (value===undefined) return null
      const over = s?.high[i]
      return <div key={key} className={'metric '+key+(over?' high':'')}>
        <h3><Icon name={key}/>{key==='disk'?'磁盘 /':key==='cpu'?'CPU 使用率':'内存'}
          {s && key!=='cpu' && <span className="capacity">
            {bytes(key==='memory'?s.memoryUsed:s.diskUsed,2)} / {bytes(key==='memory'?s.memoryTotal:s.diskTotal,2)}
          </span>}
          <strong title={over?'超过告警阈值':s?'当前值':'历史最新值'}>{over && <Icon name="bell" size={13}/>}{percent(value)}</strong>
        </h3>
        {trend && series?.points.length ? <Chart trend={trend} series={series} metric={key} hours={hours}/> : null}
      </div>
    })}
    {s && <>
      <div className="metric">
        <h3><Icon name="pulse"/>平均负载</h3>
        <div className="loads">{s.load.map((value,i)=><div key={i}>{value.toFixed(2)}<small>{[1,5,15][i]} 分钟</small></div>)}</div>
      </div>
      <div className="metric running-time"><h3><Icon name="time"/>运行时间</h3><div className="uptime">{uptime(s.uptime)}</div></div>
    </>}
    {dialog==='limits' && <LimitDialog api={api} close={()=>show(undefined)}/>}
    {dialog==='clear' && <Modal title="清空重建指标历史" close={()=>{if (!clearing) show(undefined)}}>
      <p>确定清空「{profile.name}」全部时段的指标历史？清空后无法撤销。告警设置和审计日志将保留，下次成功采样时重新记录。</p>
      {clearError && <div role="alert" className="warning">{clearError}</div>}
      <footer><button autoFocus disabled={clearing} onClick={()=>show(undefined)}>取消</button>
        <button className="remove" disabled={clearing} onClick={()=>void clear()}>确认清空</button></footer>
    </Modal>}
  </>
}

function downloadBlob(blob:Blob,filename:string) {
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)
  try {
    link.download = filename
    link.href = url
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    window.setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
}

function HistoryExport({history,loading,gaps}:{history?:History;loading:boolean;gaps:MetricGaps}) {
  const [expanded,toggle] = useState(false)
  const [failed,fail] = useState<Hours>()
  const [summaryFailed,failSummary] = useState<Hours>()
  const report = history?.report
  const available = !!report?.rows.length
  const summary = history && summarizeHistory({
    rows:history.report.rows,
    sampleCount:history.trend.count,
    reduced:history.report.reduced,
  })
  const summaryAvailable = !!summary?.hasData
  const unavailableText = loading ? '正在读取历史，汇总与导出暂不可用' :
    '所选时段没有有效使用率趋势点，无法导出汇总 JSON'
  function download() {
    if (!history || !report || report.end===undefined) return
    fail(undefined)
    try {
      const blob = new Blob([metricsCsv(report.rows)],{type:'text/csv;charset=utf-8'})
      downloadBlob(blob,'metrics-'+history.hours+'h-'+new Date(report.end).toISOString().replace(/[:.]/g,'-')+'.csv')
    } catch { fail(history.hours) }
  }
  function downloadSummary() {
    if (!history || !summary || !summaryAvailable) return
    failSummary(undefined)
    try {
      const now = new Date()
      const blob = new Blob([serializeHistoryStats(summary,history.hours,now)],{type:'application/json;charset=utf-8'})
      downloadBlob(blob,historyStatsFileName(history.hours,now))
    } catch { failSummary(history.hours) }
  }
  return <>
    {summary && <HistorySummary summary={summary} gaps={gaps}/>}
    {!history && <div className="hint history-summary-status">{unavailableText}</div>}
    <div className="process-tools">
      <button type="button" disabled={!available} aria-expanded={expanded && available}
        aria-pressed={expanded && available} onClick={()=>toggle(!expanded)}>区间统计</button>
      <button type="button" disabled={!available} onClick={download}><Icon name="download" size={13}/>导出 CSV</button>
      <button type="button" disabled={!summaryAvailable} title={!summaryAvailable?unavailableText:undefined}
        onClick={downloadSummary}><Icon name="download" size={13}/>导出汇总 JSON</button>
    </div>
    {failed===history?.hours && available && <div role="alert" className="warning">无法发起 CSV 下载，请检查浏览器下载设置。</div>}
    {summaryFailed===history?.hours && summaryAvailable && <div role="alert" className="warning">无法发起汇总 JSON 下载，请检查浏览器下载设置。</div>}
    {history && report && report.start!==undefined && report.end!==undefined && <>
      <div className="disk-summary">
        <span>{history.hours===168?'最多 7 天 · ':''}{history.trend.count.toLocaleString('zh-CN')} 条采样</span>
        <span>CSV {report.rows.length.toLocaleString('zh-CN')} 行</span>
        {report.reduced && <span>CSV 仅含缩减后的趋势点，使用率按全部采样统计。</span>}
        <span>负载、运行时间和容量仅含匹配的实时读数，缺失值留空。</span>
      </div>
      {expanded && <section className="metric" aria-label="区间统计">
        <div className="chart-labels"><span>开始</span><time dateTime={new Date(report.start).toISOString()}>{fullTime(report.start)}</time></div>
        <div className="chart-labels"><span>结束</span><time dateTime={new Date(report.end).toISOString()}>{fullTime(report.end)}</time></div>
        {report.stats.map(stat=><div key={stat.header}>
          <div className="used">{stat.label}<span>{stat.count.toLocaleString('zh-CN')} 点</span></div>
          <div className="trend-stats used">
            <span>最小<b>{formatStatistic(stat.min)}</b></span>
            <span>平均<b>{formatStatistic(stat.avg)}</b></span>
            <span>最大<b>{formatStatistic(stat.max)}</b></span>
          </div>
        </div>)}
      </section>}
    </>}
  </>
}

function intervalLabel(ms:number) {
  if (ms<1000) return ms+'毫秒'
  if (ms<60_000) return ms/1000+'秒'
  if (ms<3_600_000) return Number((ms/60_000).toFixed(1))+'分钟'
  return Number((ms/3_600_000).toFixed(1))+'小时'
}

function HistoryQuality({gaps}:{gaps:MetricGaps}) {
  const {pointCount,expectedCount,medianIntervalMs,gapCount,maxIntervalMs,coverage,longestRun} = gaps
  if (coverage===null || maxIntervalMs===null) {
    return <div className="used">数据质量 · {pointCount?'仅 1 个时间点，无法估算':'暂无有效时间点'}</div>
  }
  const rate = coverage<0.001 ? '<0.1%' : coverage>0.999 && coverage<1 ? '>99.9%' :
    Number((coverage*100).toFixed(1))+'%'
  const detail = `相邻时间点间隔超过中位数（${medianIntervalMs} 毫秒）的 2.5 倍记为缺口。最大间隔 ${maxIntervalMs} 毫秒。`+
    `首末点间实际 ${pointCount} 个不同时间点，预计 ${expectedCount} 个，最长连续 ${longestRun} 个。`
  return <div className="trend-stats" role="group" aria-label="趋势点数据质量" title={detail}>
    <span>数据质量<b>{gapCount ? '缺口 '+gapCount : '无缺口'}</b></span>
    <span>最大间隔<b>{intervalLabel(maxIntervalMs)}</b></span>
    <span>覆盖率<b>{rate}</b></span>
  </div>
}

function HistorySummary({summary,gaps}:{summary:HistoryStats;gaps:MetricGaps}) {
  const source = summary.reduced
    ? `汇总基于已加载的 ${summary.pointCount.toLocaleString('zh-CN')} 个缩减后趋势点，原始采样数 ${summary.sampleCount.toLocaleString('zh-CN')} 条。缩减也可能造成趋势点缺口。`
    : `汇总基于已加载的 ${summary.pointCount.toLocaleString('zh-CN')} 个趋势点（全量采样）。`
  return <section className="metric history-summary" aria-label="指标历史汇总">
    <div className="used"><span>指标历史汇总</span><span>{source}</span></div>
    <HistoryQuality gaps={gaps}/>
    {summary.hasData ? <>
      {(['cpu','memory','disk'] as const).map(metric=>{
        const stat = summary.metrics[metric]
        return <div key={metric} className={'metric '+metric}>
          <h3><Icon name={metric}/>{metric==='cpu'?'CPU 使用率':metric==='memory'?'内存使用率':'磁盘使用率'}</h3>
          <div className="trend-stats">
            <span>最小<b>{stat ? formatStatistic(stat.min)+'%' : '—'}</b></span>
            <span>平均<b>{stat ? formatStatistic(stat.avg)+'%' : '—'}</b></span>
            <span>最大<b>{stat ? formatStatistic(stat.max)+'%' : '—'}</b></span>
            <span>峰值时间<b className="history-name" title={stat ? fullTime(stat.peakAt) : undefined}>{stat ? fullTime(stat.peakAt) : '—'}</b></span>
          </div>
        </div>
      })}
      <div className="disk-summary"><span>汇总 JSON 不含连接名、主机地址或逐点数据。</span></div>
    </> : <div className="hint">所选时段暂无有效使用率趋势点，无法导出汇总 JSON</div>}
  </section>
}

const directionLabels = {up:'上升',down:'下降',flat:'平稳',insufficient:'段内时间点不足'}
const signedChange = (value:number) => (value>0?'+':'')+formatStatistic(value)

function slopeLabel(value:number,flat:boolean) {
  const rounded = signedChange(value)
  if (value!==0 && Number(rounded)===0) return '≈0.00'
  if (flat && Math.abs(Number(rounded))===slopeThreshold) return (value<0?'>':'<')+rounded
  return rounded
}

function HistoryTrend({report,gaps}:{report:History['report']; gaps:MetricGaps}) {
  const {rows,reduced} = report
  const trends = useMemo(()=>metricTrend(rows,gaps),[rows,gaps])
  return <section className="metric history-summary" aria-label="趋势分析">
    <h3>趋势分析</h3>
    {!trends.some(item=>item.count) ? <div className="used">所选时段暂无有效趋势点</div> : <>
      <div className="used">
        {reduced && <span>趋势点已缩减，可能出现缺项或缺口。</span>}
        {!!gaps.gapCount && <span>已加载的趋势点有 {gaps.gapCount} 处缺口，均值和分位数可能有偏差。</span>}
        <span>只统计有效点，不补值。缺口或缺项断段，斜率与突变只比较段内数据。</span>
      </div>
      {trends.map(({metric,count,segments,direction,slopePerHour,stats,jumps})=>{
        const latest = jumps.at(-1)
        return <div key={metric} className={'metric '+metric}>
          <div className="used">
            <b>{metricNames[metric]} · {stats?directionLabels[direction]:'暂无有效点'}</b>
            {stats && <span>{count} 点 · {segments} 段</span>}
          </div>
          {stats && <>
            {slopePerHour!==null && <div className="used">
              斜率 <b title={String(slopePerHour)}>{slopeLabel(slopePerHour,direction==='flat')}</b> 百分点/小时
            </div>}
            <div className="trend-stats">
              <span>P50<b>{formatStatistic(stats.p50)}%</b></span>
              <span>P95<b>{formatStatistic(stats.p95)}%</b></span>
              <span>突变<b>{slopePerHour===null?'—':jumps.length+' 次'}</b></span>
            </div>
            {latest && <div className="used">
              <b>最近突变 {signedChange(latest.delta)} 个百分点</b>
              <time dateTime={new Date(latest.timestamp).toISOString()}>{fullTime(latest.timestamp)}</time>
              <span>{formatStatistic(latest.from)}% → {formatStatistic(latest.to)}%</span>
            </div>}
          </>}
        </div>
      })}
      <details className="history-details">
        <summary><Icon name="down" size={14}/>趋势判定规则</summary>
        <div className="used">P50 是中位数，P95 是第 95 百分位数。各段按实际时间拟合共同斜率，每小时升降不足 {slopeThreshold} 个百分点视为平稳。</div>
        <div className="used">同段相邻点时间递增且相差至少 {jumpThreshold} 个百分点记一次突变。段内没有两个不同时间点时，无法判断方向或突变。</div>
      </details>
    </>}
  </section>
}

// Thresholds are global to a backend. Share only confirmed dialog reads and
// writes across live and offline panels, without polling or publishing drafts.
const thresholdSnapshots = new WeakMap<Backend,Thresholds>()
const thresholdListeners = new Set<()=>void>()
function subscribeThresholds(notify:()=>void) {
  thresholdListeners.add(notify)
  return ()=>{thresholdListeners.delete(notify)}
}
function publishThresholds(api:Backend,settings?:Thresholds) {
  if (settings) thresholdSnapshots.set(api,settings)
  else thresholdSnapshots.delete(api)
  for (const notify of thresholdListeners) notify()
}

function LongestEpisode({metric,percent,episode}:{metric:Metric;percent:number;episode:MetricEpisode}) {
  const {start,end,peak,peakAt,sampleCount} = episode
  const rounded = formatStatistic(peak)
  // A small excess can otherwise appear equal to the threshold.
  const displayed = Number(rounded)===percent ? peak : rounded
  const time = (ms:number)=><time dateTime={new Date(ms).toISOString()}>{fullTime(ms)}</time>
  return <details className="history-details">
    <summary aria-label={metricNames[metric]+' 最长时段 · '+sampleCount+' 点'}>
      <Icon name="down" size={14}/>最长时段 · {sampleCount} 点
    </summary>
    <div className="used">开始{time(start)}</div>
    <div className="used">结束{time(end)}</div>
    <div className="used">段内峰值 <b title={peak+'%'}>{displayed}%</b>{time(peakAt)}</div>
  </details>
}

function HistoryEpisodes({api,report,gaps,openLimits}:{
  api:Backend; report:History['report']; gaps:MetricGaps; openLimits:()=>void
}) {
  const snapshot = ()=>thresholdSnapshots.get(api)
  const limits = useSyncExternalStore(subscribeThresholds,snapshot,snapshot)
  const {rows,reduced} = report
  const summaries = useMemo(()=>limits && metricEpisodes(rows,limits,gaps),[rows,limits,gaps])
  return <section className="metric history-summary" aria-label="超限时段">
    <div className="process-tools">
      <h3>超限时段</h3>
      <button type="button" onClick={openLimits}>查看阈值</button>
    </div>
    {!rows.length ? <div className="used">暂无趋势点，无法分析超限时段</div> :
      !summaries ? <div className="used">请先打开告警阈值，读取后即可关闭，无需保存。</div> :
      !summaries.length ? <div className="used">暂无启用的指标</div> : <>
        <div className="used">按最近读取或保存的阈值和{reduced?'缩减后':''}趋势点估算。缺项或缺口断段，单点计 0 秒。</div>
        {summaries.map(({metric,percent,validCount,episodes,totalDurationMs,longest})=>
          <div key={metric} className={'metric '+metric}>
            <div className="used"><b>{metricNames[metric]} &gt; {percent}%</b>
              <span>{!validCount?'暂无有效趋势点':!longest?'无超限':episodes.length+' 段超限'}</span>
            </div>
            {longest && <>
              <div className="trend-stats">
                <span>总时长<b title={totalDurationMs+' 毫秒'}>{intervalLabel(totalDurationMs)}</b></span>
                <span>最长时段<b title={longest.durationMs+' 毫秒'}>{intervalLabel(longest.durationMs)}</b></span>
              </div>
              <LongestEpisode metric={metric} percent={percent} episode={longest}/>
            </>}
          </div>)}
      </>}
  </section>
}

function Chart({trend,series,metric,hours}:{trend:Trend;series:Series;metric:Metric;hours:Hours}) {
  const fillId = useId()
  const {start,end} = trend
  const {points} = series
  const [cursor,move] = useState<number>()
  const times = (t:number)=>(hours===1?'':date.format(t)+' ')+clock.format(t)
  const span = Math.max(1,end-start)
  const x = (t:number)=>240*(t-start)/span
  const y = (value:number)=>58-value*.56
  const selected = cursor==null ? points[points.length-1] : points.reduce((a,b)=>
    Math.abs(x(a[0])-cursor)<Math.abs(x(b[0])-cursor)?a:b)
  const maxGap = Math.max(60000,span/100)
  const isolated:number[] = []
  let area = ''
  const line = points.map(([t,v],i)=>{
    const gap = !i || t-points[i-1][0]>maxGap
    // A move without a subsequent line leaves an isolated sample invisible.
    if (gap && (i===points.length-1 || points[i+1][0]-t>maxGap)) isolated.push(i)
    const left = x(t).toFixed(2)
    const point = left+' '+y(v).toFixed(2)
    // Close each sampled interval separately so gaps stay empty.
    area += (gap?'M'+left+' 60':'')+'L'+point
    if (i===points.length-1 || points[i+1][0]-t>maxGap) area += 'V60Z'
    return (gap?'M':'L')+point
  }).join(' ')
  return <>
    <svg className="chart" viewBox="0 0 240 60" preserveAspectRatio="none" role="img"
      aria-label={metricNames[metric]+'使用率趋势，纵轴 0 到 100%'} onPointerLeave={()=>move(undefined)}
      onPointerMove={e=>{
        const rect=e.currentTarget.getBoundingClientRect()
        move(240*(e.clientX-rect.left)/rect.width)
      }}>
      {[2,30,58].map(y=><path key={y} d={'M0 '+y+' h240'} stroke="var(--line)" strokeDasharray="3 4"/>)}
      <defs>
        <linearGradient id={fillId} x1="0" x2="0" y1="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".28"/>
          <stop offset="1" stopColor="currentColor" stopOpacity=".025"/>
        </linearGradient>
      </defs>
      <path d={area} fill={'url(#'+fillId+')'}/>
      <path className="trend-line" d={line} fill="none" stroke="currentColor" strokeWidth="1.6"
        strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>
      {isolated.map(i=><circle key={i} cx={x(points[i][0])} cy={y(points[i][1])} r="1.9" fill="currentColor"/>)}
      {cursor!=null && <path d={'M'+x(selected[0])+' 0v60'} stroke="currentColor" opacity=".6" strokeDasharray="2 2"/>}
      <circle cx={x(selected[0])} cy={y(selected[1])} r="2.6" fill="currentColor"/>
    </svg>
    <div className="chart-labels">
      {cursor==null ? <><time title={fullTime(start)}>{times(start)}</time><time title={fullTime(end)}>{times(end)}</time></> :
        <><time>{fullTime(selected[0])}</time><b>{percent(selected[1])}</b></>}
    </div>
    <div className="trend-stats">
      <span>峰值<b>{percent(series.peak)}</b></span>
      <span>均值<b>{percent(series.mean)}</b></span>
      <span title={fullTime(points[points.length-1][0])}>最新<b>{percent(series.latest)}</b></span>
    </div>
  </>
}

const metricList = (keys:Metric[]) => keys.map(key=>metricNames[key]).join('、')

function LimitSummary({summary}:{summary:ReturnType<typeof thresholdSummary>}) {
  const {total,enabled,disabled,min,max} = summary
  return <div role="status">
    <div className="disk-summary">
      <span>共 {total} 项指标</span><span>已启用 {enabled} 项</span><span>已禁用 {disabled} 项</span>
    </div>
    {!enabled && <div className="disk-summary">暂无启用的指标</div>}
    {min && max && <div className="disk-summary">
      {min.percent===max.percent ? <span>已启用指标的最低和最高均为 {min.percent}%（{metricList(min.metrics)}）</span> : <>
        <span>已启用项最低 {min.percent}%（{metricList(min.metrics)}）</span>
        <span>已启用项最高 {max.percent}%（{metricList(max.metrics)}）</span>
      </>}
    </div>}
  </div>
}

function LimitDialog({api,close}:{api:Backend;close:()=>void}) {
  const [settings,set] = useState<Thresholds>()
  const [error,warn] = useState('')
  const [busy,wait] = useState(false)
  const [reset,ask] = useState(false)
  const [downloadFailed,failDownload] = useState(false)
  const summary = settings && thresholdSummary(settings)
  const blocked = !summary || summary.invalid.length>0 || busy
  useEffect(()=>{
    let cancelled = false
    api.invoke('metric_thresholds',undefined).then(value=>{
      if (!cancelled) {set(value); publishThresholds(api,value)}
    }).catch(e=>{
      if (!cancelled) {warn(String(e)); publishThresholds(api)}
    })
    return ()=>{cancelled=true}
  },[api])
  function download() {
    if (!settings || blocked) return
    try {
      const now = new Date()
      const blob = new Blob([serializeThresholds(settings,now)],{type:'application/json;charset=utf-8'})
      downloadBlob(blob,thresholdFileName(now))
      failDownload(false)
    } catch { failDownload(true) }
  }
  async function save() {
    if (!settings || blocked) return
    wait(true)
    try {
      await api.invoke('save_metric_thresholds',{thresholds:settings})
      publishThresholds(api,settings)
      close()
    } catch (e) {warn(String(e));wait(false)}
  }
  async function restore() {
    wait(true)
    try {
      await api.invoke('reset_metric_thresholds',undefined)
      const value = await api.invoke('metric_thresholds',undefined)
      set(value); publishThresholds(api,value); warn(''); ask(false)
    } catch (e) {warn(String(e))}
    finally {wait(false)}
  }
  return <Modal title="告警阈值" className="limits" close={()=>{if (!busy) close()}}>
    <p>使用率高于阈值时在客户端内告警，回落到阈值或以下时提示已恢复。保存后从下次采样起对所有连接生效。</p>
    {settings && <form id="limit-form" noValidate onSubmit={e=>{e.preventDefault();void save()}}>
      {metrics.map(key=>{
        const limit=settings[key]
        const patch=(v:Partial<typeof limit>)=>set({...settings,[key]:{...limit,...v}})
        return <div key={key} className="limit-row">
          <label className="check"><input type="checkbox" checked={limit.enabled} aria-label={metricNames[key]+' 告警'}
            onChange={e=>patch({enabled:e.target.checked,percent:!e.target.checked &&
              !validThresholdPercent(limit.percent)?90:limit.percent})}/>
            <Icon name={key}/>{metricNames[key]}</label>
          <input type="number" aria-label={metricNames[key]+' 阈值'} required min="1" max="100" step="1"
            aria-invalid={summary?.invalid.includes(key)}
            value={limit.percent || ''} disabled={!limit.enabled} onChange={e=>patch({percent:Number(e.target.value)})}/><span>%</span>
        </div>
      })}
    </form>}
    {error && <div className="warning" role="alert">{error}</div>}
    {!settings && !error && <div className="hint">正在读取设置…</div>}
    <div className="process-tools">
      <span>汇总和导出均使用当前草稿</span>
      <button type="button" disabled={blocked} onClick={download}><Icon name="download" size={13}/>导出 JSON</button>
    </div>
    {summary && <LimitSummary summary={summary}/>}
    {summary && summary.invalid.length>0 && <div className="warning" role="alert">
      {metricList(summary.invalid)}的告警阈值必须为 1 到 100 的整数，修正后才能保存或导出。
    </div>}
    {downloadFailed && <div className="warning" role="alert">无法发起 JSON 下载，请检查浏览器下载设置。</div>}
    {reset && <p>重置会覆盖原设置，三个指标将全部开启并设为 90%。</p>}
    <footer>
      <button disabled={busy} onClick={close}>取消</button>
      {settings ? <button key="save" className="primary" type="submit" form="limit-form" disabled={busy}>保存设置</button> :
        error && <button key="reset" className="remove" type="button" disabled={busy} onClick={()=>reset?void restore():ask(true)}>{reset?'确认重置':'重置设置'}</button>}
    </footer>
  </Modal>
}
