import { metrics, type Metric, type Thresholds } from './api'
import type { HistoryStatsInput } from './historyStats'
import { metricGaps } from './metricGaps'
import { validThresholdPercent } from './thresholdSummary'

export type MetricEpisode = {
  start: number
  end: number
  peak: number
  peakAt: number
  sampleCount: number
  durationMs: number
}

export type MetricEpisodeSummary = {
  metric: Metric
  percent: number
  validCount: number
  episodes: MetricEpisode[]
  totalDurationMs: number
  longest: MetricEpisode | null
}

// metricReport supplies chronological rows. Preserve duplicate milliseconds and
// missing cells in place so a break in one series cannot join two of its runs.
export function metricEpisodes(
  rows: HistoryStatsInput['rows'],
  thresholds: Thresholds,
  gaps = metricGaps(rows.map(row=>row?.timestamp)),
): MetricEpisodeSummary[] {
  const maxStep = gaps.medianIntervalMs===null ? Infinity : gaps.medianIntervalMs*2.5
  const summaries: MetricEpisodeSummary[] = []
  for (const metric of metrics) {
    const limit = thresholds[metric]
    if (limit?.enabled!==true || !validThresholdPercent(limit.percent)) continue
    const {percent} = limit
    const episodes: MetricEpisode[] = []
    let current: MetricEpisode | undefined
    let validCount = 0
    for (const row of rows) {
      const time = row?.timestamp
      const value = row?.[metric]
      if (typeof time!=='number' || !Number.isSafeInteger(time) || time<0 || time>8_640_000_000_000_000 ||
          typeof value!=='number' || !Number.isFinite(value) || value<0 || value>100) {
        current = undefined
        continue
      }
      validCount++
      if (value<=percent) {
        current = undefined
      } else if (!current || time<current.end || time-current.end>maxStep) {
        current = {start:time,end:time,peak:value,peakAt:time,sampleCount:1,durationMs:0}
        episodes.push(current)
      } else {
        current.end = time
        current.durationMs = time-current.start
        current.sampleCount++
        if (value>current.peak) {
          current.peak = value
          current.peakAt = time
        }
      }
    }
    let totalDurationMs = 0
    let longest: MetricEpisode | null = null
    for (const episode of episodes) {
      totalDurationMs += episode.durationMs
      if (!longest || episode.durationMs>longest.durationMs) longest = episode
    }
    summaries.push({metric,percent,validCount,episodes,totalDurationMs,longest})
  }
  return summaries
}
