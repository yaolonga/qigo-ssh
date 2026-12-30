export type MetricGaps = {
  pointCount: number
  expectedCount: number | null
  medianIntervalMs: number | null
  gapCount: number
  maxIntervalMs: number | null
  coverage: number | null
  longestRun: number
}

function validTimestamp(value: unknown): value is number {
  return typeof value==='number' && Number.isSafeInteger(value) && value>=0 && value<=8_640_000_000_000_000
}

// Only the loaded timestamps are observable. Multiple rows in the same
// millisecond count once here, without changing the report or its exports.
export function metricGaps(timestamps: readonly unknown[]): MetricGaps {
  const times = [...new Set(timestamps.filter(validTimestamp))].sort((a,b)=>a-b)
  const pointCount = times.length
  if (pointCount<2) return {
    pointCount,expectedCount:null,medianIntervalMs:null,gapCount:0,
    maxIntervalMs:null,coverage:null,longestRun:pointCount,
  }

  const intervals = times.slice(1).map((time,i)=>time-times[i])
  const sorted = [...intervals].sort((a,b)=>a-b)
  const middle = Math.floor(sorted.length/2)
  const medianIntervalMs = sorted.length%2 ? sorted[middle] : (sorted[middle-1]+sorted[middle])/2

  let gapCount = 0, run = 1, longestRun = 1
  for (const interval of intervals) {
    if (interval>2.5*medianIntervalMs) {
      gapCount++
      run = 1
    } else {
      run++
      longestRun = Math.max(longestRun,run)
    }
  }

  // Include both endpoints. Jitter can put more points in the observed
  // span than the median predicts, so cap coverage at one.
  const span = times[pointCount-1]-times[0]
  const expectedCount = Math.max(pointCount,Math.round(span/medianIntervalMs)+1)
  return {
    pointCount,expectedCount,medianIntervalMs,gapCount,
    maxIntervalMs:sorted[sorted.length-1],coverage:pointCount/expectedCount,longestRun,
  }
}
