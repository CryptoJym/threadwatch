import { totals } from './model.mjs'

export const TRAJECTORY_METRICS = [
  { id: 'autonomy', label: 'Autonomy', unit: '×', invert: false, decimals: 2, hint: 'Verified units shipped per human ask (higher = more autonomous)' },
  { id: 'tasks', label: 'Tasks', unit: '', invert: false, decimals: 0, hint: 'Completed tasks per day' },
  { id: 'xp', label: 'XP', unit: '', invert: false, decimals: 0, hint: 'Daily earned XP' },
  { id: 'asks', label: 'Asks', unit: '', invert: true, decimals: 0, hint: 'Human interjections per day (lower = less babysitting)' },
  { id: 'ship', label: 'Ship', unit: '', invert: false, decimals: 0, hint: 'Commits + merged PRs per day' },
]

export const TRAJECTORY_SPANS = [
  { id: 7, label: '7D' },
  { id: 14, label: '14D' },
  { id: 30, label: '30D' },
  { id: 90, label: '90D' },
]

/** Build clean chronological series + 7d rolling trend + compounding slope + anomaly markers from doc.history. */
export function buildTrajectorySeries(doc, { metric = 'autonomy', span = 14 } = {}) {
  const history = doc?.history || doc?.archive
  const cols = Array.isArray(history?.columns) ? history.columns : []
  const rawRows = Array.isArray(history?.rows) ? history.rows : []
  const idx = (name) => cols.indexOf(name)
  const iAsks = idx('asks')
  const iTasks = idx('tasks')
  const iSteps = idx('steps')
  const iXp = idx('xp')
  const iCommits = idx('commits')
  const iMerged = idx('merged')

  // Keep rows that have actual AI/coding telemetry (skip sparse old calendar rows)
  const dayMap = new Map()
  for (const r of rawRows) {
    if (!Array.isArray(r) || !r[0]) continue
    const day = String(r[0])
    const asks = iAsks >= 0 ? Number(r[iAsks + 1] || 0) : 0
    const tasks = iTasks >= 0 ? Number(r[iTasks + 1] || 0) : 0
    const steps = iSteps >= 0 ? Number(r[iSteps + 1] || 0) : 0
    const xp = iXp >= 0 ? Number(r[iXp + 1] || 0) : 0
    const commits = iCommits >= 0 ? Number(r[iCommits + 1] || 0) : 0
    const merged = iMerged >= 0 ? Number(r[iMerged + 1] || 0) : 0
    if (asks + tasks + steps + xp + commits + merged <= 0) continue
    dayMap.set(day, { day, asks, tasks, steps, xp, commits, merged })
  }

  // Overlay live today's exact stats so rightmost point is live to the second
  if (doc?.day && Array.isArray(doc.threads) && doc.threads.length > 0) {
    const s = totals(doc.threads)
    const prev = dayMap.get(doc.day) || { day: doc.day, commits: 0, merged: 0 }
    dayMap.set(doc.day, {
      day: doc.day,
      asks: s.asks,
      tasks: s.done,
      steps: s.steps,
      xp: s.xp,
      commits: prev.commits || 0,
      merged: prev.merged || 0,
    })
  }

  const allSorted = [...dayMap.values()].sort((a, b) => a.day.localeCompare(b.day))
  // Focus each metric on days with real telemetry for that metric (avoid flat zero-tails before task-tracking started)
  const relevant = allSorted.filter((d) => {
    if (metric === 'autonomy' || metric === 'tasks') return d.tasks > 0 || d.steps > 0
    if (metric === 'xp') return d.xp > 0
    if (metric === 'asks') return d.asks > 0
    return d.commits > 0 || d.merged > 0
  })

  const slice = relevant.slice(-Math.max(4, Number(span) || 14))
  const meta = TRAJECTORY_METRICS.find((m) => m.id === metric) || TRAJECTORY_METRICS[0]

  const valueOf = (d) => {
    if (metric === 'autonomy') {
      const units = d.tasks + d.steps * 0.35
      return d.asks > 0 ? Math.round((units / d.asks) * 100) / 100 : 0
    }
    if (metric === 'tasks') return d.tasks
    if (metric === 'xp') return d.xp
    if (metric === 'asks') return d.asks
    return d.commits + d.merged * 3
  }

  const points = slice.map((d, i) => {
    const val = valueOf(d)
    const winStart = Math.max(0, i - 6)
    let sum = 0
    for (let k = winStart; k <= i; k++) sum += valueOf(slice[k])
    const ma7 = Math.round((sum / (i - winStart + 1)) * 100) / 100
    return { ...d, val, ma7 }
  })

  if (!points.length) {
    return {
      meta,
      points: [],
      latest: 0,
      priorAvg: 0,
      recentAvg: 0,
      peak: null,
      dips: [],
      deltaPct: 0,
      verdict: 'steady',
    }
  }

  // Compare recent half of window vs earlier half to compute genuine compounding momentum
  const mid = Math.max(1, Math.floor(points.length / 2))
  const earlier = points.slice(0, mid)
  const recent = points.slice(mid)
  const avg = (arr) => (arr.length ? arr.reduce((s, x) => s + x.val, 0) / arr.length : 0)
  const priorAvg = Math.round(avg(earlier) * 100) / 100
  const recentAvg = Math.round(avg(recent) * 100) / 100
  const rawPct = priorAvg > 0 ? Math.round(((recentAvg - priorAvg) / priorAvg) * 100) : recentAvg > 0 ? 100 : 0
  const improved = meta.invert ? rawPct <= -8 : rawPct >= 8
  const regressed = meta.invert ? rawPct >= 12 : rawPct <= -12
  const verdict = improved ? 'compounding' : regressed ? 'drift' : 'steady'

  // Peak & regression dip markers (catches sudden drops >28% below 7d rolling trendline)
  let peak = points[0]
  const dips = []
  for (let i = 0; i < points.length; i++) {
    const p = points[i]
    if (meta.invert ? p.val < peak.val : p.val > peak.val) peak = p
    if (i >= 2 && p.ma7 > 0) {
      const ratio = p.val / p.ma7
      const isDip = meta.invert ? ratio >= 1.35 : ratio <= 0.72
      if (isDip) dips.push(p)
    }
  }

  return {
    meta,
    points,
    latest: points[points.length - 1].val,
    priorAvg,
    recentAvg,
    peak,
    dips,
    deltaPct: rawPct,
    verdict,
  }
}
