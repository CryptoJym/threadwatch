import { totals, minutes, zone, today } from './model.mjs'
import { race } from './levels.mjs'
import { analyzeThreadFriction } from './quality.mjs'

export const PERIOD_OPTIONS = [
  {
    id: 'workday',
    label: 'Workday',
    short: 'Today',
    days: 1,
    desc: 'Today since local midnight vs yesterday at the same hour',
    compareLabel: 'vs yesterday (same hour)',
  },
  {
    id: '24h',
    label: '24 Hours',
    short: '24h',
    days: 1,
    desc: 'Rolling last 24 hours vs the prior 24-hour window',
    compareLabel: 'vs prior 24h',
  },
  {
    id: '3d',
    label: '3 Days',
    short: '3d',
    days: 3,
    desc: 'Rolling 3-day sprint vs previous 3 days',
    compareLabel: 'vs prior 3 days',
  },
  {
    id: '7d',
    label: '7 Days',
    short: '7d',
    days: 7,
    desc: 'Rolling 7 days vs prior 7 days',
    compareLabel: 'vs prior 7 days',
  },
  {
    id: '30d',
    label: '30 Days',
    short: '30d',
    days: 30,
    desc: 'Rolling previous month (30d) vs prior 30 days',
    compareLabel: 'vs prior 30 days',
  },
]

export function shiftDayIso(dayStr, deltaDays) {
  const base = Date.parse(dayStr + 'T12:00:00Z')
  if (!Number.isFinite(base)) return dayStr
  return new Date(base + deltaDays * 86400000).toISOString().slice(0, 10)
}

export function resetCountdown(nowSec = Date.now() / 1000) {
  const curMin = minutes(nowSec)
  const left = Math.max(0, 1440 - curMin)
  const h = Math.floor(left / 60)
  const m = left % 60
  return { hours: h, minutes: m, label: `${h}h ${String(m).padStart(2, '0')}m to reset` }
}

function deltaOf(cur, prev) {
  const a = Number(cur || 0)
  const b = Number(prev || 0)
  const diff = Math.round((a - b) * 10) / 10
  if (b === 0) {
    if (a === 0) return { diff: 0, pct: 0, dir: 'flat' }
    return { diff, pct: 100, dir: 'up' }
  }
  const pct = Math.round(((a - b) / Math.abs(b)) * 100)
  return { diff, pct, dir: pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat' }
}

function unpackHistoryMap(history) {
  const map = new Map()
  if (!history || !Array.isArray(history.columns) || !Array.isArray(history.rows)) return map
  const cols = history.columns
  const idx = (name) => cols.indexOf(name)
  const iAsks = idx('asks')
  const iTasks = idx('tasks')
  const iSteps = idx('steps')
  const iXp = idx('xp')
  const iCommits = idx('commits')
  const iMerged = idx('merged')
  const iActive = idx('active')
  const agentCols = ['Codex', 'Antigravity', 'Claude', 'Cursor', 'T3', 'Grok']
    .map((name) => [name, idx(name)])
    .filter(([, i]) => i >= 0)

  for (const row of history.rows) {
    if (!Array.isArray(row) || !row[0]) continue
    const day = String(row[0])
    const agents = {}
    for (const [name, ci] of agentCols) {
      const v = Number(row[ci + 1] || 0)
      if (v > 0) agents[name] = v
    }
    map.set(day, {
      day,
      asks: iAsks >= 0 ? Number(row[iAsks + 1] || 0) : 0,
      tasks: iTasks >= 0 ? Number(row[iTasks + 1] || 0) : 0,
      steps: iSteps >= 0 ? Number(row[iSteps + 1] || 0) : 0,
      xp: iXp >= 0 ? Number(row[iXp + 1] || 0) : 0,
      commits: iCommits >= 0 ? Number(row[iCommits + 1] || 0) : 0,
      merged: iMerged >= 0 ? Number(row[iMerged + 1] || 0) : 0,
      active: iActive >= 0 ? Number(row[iActive + 1] || 0) : 0,
      agents,
    })
  }
  return map
}

function collectDayThreads(day, doc, windowDocs) {
  if (windowDocs && windowDocs[day]?.threads) return windowDocs[day].threads
  if (doc && doc.day === day && Array.isArray(doc.threads)) return doc.threads
  return null
}

function filterThreadsByTimestamp(threads, startSec, endSec) {
  const out = []
  for (const t of threads) {
    const asks = (Array.isArray(t.asks) ? t.asks : []).filter((ts) => ts >= startSec && ts <= endSec)
    const tasks = (Array.isArray(t.tasks) ? t.tasks : []).map((task) => {
      const doneIn = task.done && task.done >= startSec && task.done <= endSec ? task.done : 0
      const steps = (Array.isArray(task.steps) ? task.steps : []).map((st) => ({
        ...st,
        done: st.done && st.done >= startSec && st.done <= endSec ? st.done : 0,
      }))
      return { ...task, done: doneIn, steps }
    })
    const hasDone = tasks.some((x) => x.done || x.steps.some((s) => s.done))
    const activeIn = (t.last && t.last >= startSec && t.last <= endSec) || (t.active && t.active >= startSec && t.active <= endSec)
    if (asks.length || hasDone || activeIn) {
      out.push({ ...t, asks, tasks })
    }
  }
  return out
}

function filterThreadsUpToMinute(threads, cutoffMin) {
  const out = []
  for (const t of threads) {
    const asks = (Array.isArray(t.asks) ? t.asks : []).filter((ts) => minutes(ts) <= cutoffMin)
    const tasks = (Array.isArray(t.tasks) ? t.tasks : []).map((task) => {
      const doneIn = task.done && minutes(task.done) <= cutoffMin ? task.done : 0
      const steps = (Array.isArray(task.steps) ? task.steps : []).map((st) => ({
        ...st,
        done: st.done && minutes(st.done) <= cutoffMin ? st.done : 0,
      }))
      return { ...task, done: doneIn, steps }
    })
    const hasDone = tasks.some((x) => x.done || x.steps.some((s) => s.done))
    const lastOk = t.last && minutes(t.last) <= cutoffMin
    if (asks.length || hasDone || lastOk) {
      out.push({ ...t, asks, tasks })
    }
  }
  return out
}

function dedupeThreads(threadLists) {
  const byId = new Map()
  for (const t of threadLists) {
    const key = t.id || `${t.agent}:${t.title}:${t.last}`
    const prev = byId.get(key)
    if (!prev) {
      byId.set(key, {
        ...t,
        asks: Array.isArray(t.asks) ? [...t.asks] : [],
        tasks: Array.isArray(t.tasks) ? t.tasks.map((x) => ({ ...x, steps: Array.isArray(x.steps) ? [...x.steps] : [] })) : [],
      })
    } else {
      const askSet = new Set([...prev.asks, ...(Array.isArray(t.asks) ? t.asks : [])])
      prev.asks = [...askSet].sort((a, b) => a - b)
      prev.last = Math.max(prev.last || 0, t.last || 0)
      prev.replies = Math.max(prev.replies || 0, t.replies || 0)
      if ((t.tasks?.length || 0) > (prev.tasks?.length || 0)) prev.tasks = t.tasks
    }
  }
  return [...byId.values()].sort((a, b) => (b.last || 0) - (a.last || 0))
}

function summarizeThreads(threads) {
  const s = totals(threads)
  const workCount = threads.filter((t) => !t.personal).length
  const highLeveragePct = threads.length ? Math.round((100 * workCount) / threads.length) : 0
  const yieldPerAsk = s.asks > 0 ? Math.round((s.xp / s.asks) * 10) / 10 : 0
  return {
    xp: s.xp,
    threads: s.threads,
    direct: s.direct,
    interactions: s.asks,
    tasksDone: s.done,
    subtasksDone: s.steps,
    tasksTotal: s.tasks,
    replies: s.replies,
    completionPct: s.progress ?? 0,
    yieldPerAsk,
    highLeveragePct,
  }
}

function formatHourShort(h) {
  const hr = ((h % 24) + 24) % 24
  if (hr === 0) return '12a'
  if (hr === 12) return '12p'
  return hr < 12 ? `${hr}a` : `${hr - 12}p`
}

function formatDayShort(dayStr) {
  try {
    return new Date(dayStr + 'T12:00:00Z').toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: zone,
    })
  } catch {
    return dayStr.slice(5)
  }
}

function buildWorkflowMatrix(curThreads, prevThreads, curHistoryDays, prevHistoryDays) {
  const map = new Map()
  const ensure = (agent) => {
    if (!map.has(agent)) {
      map.set(agent, {
        agent,
        threads: 0,
        interactions: 0,
        tasksDone: 0,
        tasksTotal: 0,
        subtasksDone: 0,
        xp: 0,
        leverageXp: 0,
        units: 0,
        autonomousThreads: 0,
        handheldThreads: 0,
        stoppedErrors: 0,
        frictionCount: 0,
        frictionByCode: { error: 0, handholding: 0, stalled: 0, unclosed_churn: 0 },
        frictionThreads: [],
        prevXp: 0,
        prevInteractions: 0,
        spark: Array(8).fill(0),
      })
    }
    return map.get(agent)
  }

  for (const t of curThreads) {
    const a = ensure(t.agent || 'Agent')
    const s = totals([t])
    const diag = analyzeThreadFriction(t)
    a.threads += 1
    a.interactions += s.asks
    a.tasksDone += s.done
    a.tasksTotal += s.tasks
    a.subtasksDone += s.steps
    a.xp += s.xp
    a.leverageXp += diag.leverageXp
    a.units += diag.units
    if (diag.mode === 'autonomous') a.autonomousThreads += 1
    if (diag.mode === 'handheld') a.handheldThreads += 1
    if (t.status === 'stopped' || t.error) a.stoppedErrors += 1
    if (diag.hasFriction) {
      a.frictionCount += 1
      for (const r of diag.reasons) {
        if (r.code in a.frictionByCode) a.frictionByCode[r.code] += 1
      }
      a.frictionThreads.push({
        thread: t,
        reasons: diag.reasons,
        asks: diag.asks,
        tasksDone: diag.tasksDone,
        autonomyRatio: diag.autonomyRatio,
      })
    }
    for (const ts of s.prompts) {
      const slot = Math.min(7, Math.floor((minutes(ts) / 1440) * 8))
      a.spark[slot] += 1
    }
  }

  // Enrich multi-day windows using history archive agent counts when detailed snapshots aren't present for all days
  if (curHistoryDays.length > 1) {
    curHistoryDays.forEach((h, idx) => {
      const slot = Math.min(7, Math.floor((idx / Math.max(1, curHistoryDays.length)) * 8))
      for (const [agent, count] of Object.entries(h.agents || {})) {
        const a = ensure(agent)
        if (!curThreads.some((t) => t.agent === agent && t.day === h.day)) {
          a.interactions += count
          a.xp += count * 4
          a.threads += Math.max(1, Math.round(count / 3))
        }
        a.spark[slot] += count
      }
    })
  }

  for (const t of prevThreads) {
    const a = ensure(t.agent || 'Agent')
    const s = totals([t])
    a.prevXp += s.xp
    a.prevInteractions += s.asks
  }

  if (prevHistoryDays.length > 0 && prevThreads.length === 0) {
    for (const h of prevHistoryDays) {
      for (const [agent, count] of Object.entries(h.agents || {})) {
        const a = ensure(agent)
        a.prevInteractions += count
        a.prevXp += count * 4
      }
    }
  }

  return [...map.values()]
    .filter((a) => a.interactions > 0 || a.threads > 0)
    .map((a) => {
      a.frictionThreads.sort((x, y) => y.reasons.length - x.reasons.length || y.asks - x.asks)
      return {
        ...a,
        yieldPerAsk: a.interactions > 0 ? Math.round((a.xp / a.interactions) * 10) / 10 : 0,
        autonomyRatio: Math.round((a.units / Math.max(1, a.interactions)) * 100) / 100,
        avgAsksPerThread: a.threads > 0 ? Math.round((a.interactions / a.threads) * 10) / 10 : 0,
        autonomousPct: a.threads > 0 ? Math.round((100 * a.autonomousThreads) / a.threads) : 0,
        completionPct: a.tasksTotal > 0 ? Math.round((100 * a.tasksDone) / a.tasksTotal) : a.threads > 0 ? 100 : 0,
        frictionPct: a.threads > 0 ? Math.round((100 * a.frictionCount) / a.threads) : 0,
        xpDelta: deltaOf(a.xp, a.prevXp),
        askDelta: deltaOf(a.interactions, a.prevInteractions),
      }
    })
    .sort((a, b) => b.xp - a.xp || b.interactions - a.interactions)
}

function percentile(sorted, p) {
  if (!sorted.length) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)))
  return sorted[idx]
}

/**
 * Derive legitimate autonomy-first daily goals from rolling 14-30d trend history.
 * Rewards autonomous output per human interjection and low friction rather than raw chat volume.
 */
export function computeTrendGoals({ doc, curThreads = [], current = null }) {
  const historyMap = unpackHistoryMap(doc?.history || doc?.archive)
  const anchorDay = doc?.day || today()
  const priorRows = []
  for (let offset = 1; offset <= 30; offset++) {
    const d = shiftDayIso(anchorDay, -offset)
    const row = historyMap.get(d)
    if (row && (row.xp > 0 || row.asks > 0 || row.tasks > 0)) {
      priorRows.push(row)
    }
  }
  const recent = priorRows.slice(0, 14)
  const sampleDays = recent.length

  const curAnalyzed = curThreads.map((t) => analyzeThreadFriction(t))
  const curAsks = curAnalyzed.reduce((n, d) => n + d.asks, 0)
  const curUnits = curAnalyzed.reduce((n, d) => n + d.units, 0)
  const curAutonomy = Math.round((curUnits / Math.max(1, curAsks)) * 100) / 100
  const curAsksPerThread = curThreads.length ? Math.round((curAsks / curThreads.length) * 10) / 10 : 0
  const curFrictionPct = curThreads.length
    ? Math.round((100 * curAnalyzed.filter((d) => d.hasFriction).length) / curThreads.length)
    : 0
  const curLeverageXp = curAnalyzed.reduce((n, d) => n + d.leverageXp, 0)
  const curXp = current?.xp ?? curLeverageXp

  const histAutonomy = recent
    .filter((r) => r.asks > 0 && (r.tasks > 0 || r.steps > 0))
    .map((r) => Math.round(((r.tasks + r.steps * 0.35) / Math.max(1, r.asks)) * 100) / 100)
    .sort((a, b) => a - b)
  const histXp = recent
    .map((r) => r.xp)
    .filter((x) => x > 0)
    .sort((a, b) => a - b)

  const baseAutonomy = histAutonomy.length ? percentile(histAutonomy, 0.5) : 0.65
  const p75Autonomy = histAutonomy.length ? percentile(histAutonomy, 0.75) : 0.95
  const targetAutonomy = Math.max(0.85, Math.round(Math.max(p75Autonomy, baseAutonomy * 1.15) * 20) / 20)

  const baseXp = histXp.length ? percentile(histXp, 0.5) : 1000
  const p70Xp = histXp.length ? percentile(histXp, 0.7) : 1400
  const targetXp = Math.max(400, Math.round(p70Xp / 50) * 50)

  const targetAsksPerThread = 3.0
  const targetFrictionPct = 15

  const goals = [
    {
      id: 'autonomy',
      label: 'Autonomy Ratio',
      current: curAutonomy,
      baseline: baseAutonomy,
      target: targetAutonomy,
      unit: 'units/ask',
      direction: 'up',
      pct: Math.min(100, Math.round((100 * curAutonomy) / Math.max(0.1, targetAutonomy))),
      met: curAutonomy >= targetAutonomy,
      hint: `Ship more verified work per interjection (${sampleDays || 14}d median: ${baseAutonomy}).`,
    },
    {
      id: 'handsOff',
      label: 'Hands-Off Steering',
      current: curAsksPerThread,
      baseline: 3.5,
      target: targetAsksPerThread,
      unit: 'asks/thread',
      direction: 'down',
      pct:
        curAsksPerThread === 0
          ? 0
          : Math.min(100, Math.round((100 * targetAsksPerThread) / Math.max(targetAsksPerThread, curAsksPerThread))),
      met: curThreads.length > 0 && curAsksPerThread <= targetAsksPerThread,
      hint: `Stay at or below ${targetAsksPerThread} interjections per thread so agents run solo.`,
    },
    {
      id: 'friction',
      label: 'Friction Ceiling',
      current: curFrictionPct,
      baseline: 25,
      target: targetFrictionPct,
      unit: '% threads',
      direction: 'down',
      pct:
        curThreads.length === 0
          ? 0
          : curFrictionPct <= targetFrictionPct
            ? 100
            : Math.max(10, Math.round((100 * targetFrictionPct) / Math.max(1, curFrictionPct))),
      met: curThreads.length > 0 && curFrictionPct <= targetFrictionPct,
      hint: `Keep errors, stalls, and hand-held threads at or under ${targetFrictionPct}%.`,
    },
    {
      id: 'leverageXp',
      label: 'Trend-Calibrated XP',
      current: curXp,
      baseline: baseXp,
      target: targetXp,
      unit: 'XP',
      direction: 'up',
      pct: Math.min(100, Math.round((100 * curXp) / Math.max(1, targetXp))),
      met: curXp >= targetXp,
      hint: `Calibrated to your ${sampleDays || 14}d P70 pace (${baseXp.toLocaleString()} median → ${targetXp.toLocaleString()} target).`,
    },
  ]

  return {
    sampleDays,
    baselineXp: baseXp,
    targetXp,
    baselineAutonomy: baseAutonomy,
    targetAutonomy,
    leverageXp: curLeverageXp,
    goals,
  }
}

/**
 * Pure rolling & comparative period engine across Workday, 24h, 3d, 7d, and 30d.
 * Always computes current vs previous matching window, 24-hour chrono clock ring,
 * dual-layer comparative waveform, workflow efficiency matrix, and peer pace benchmark.
 */
export function computeWindowComparison({
  doc,
  windowId = 'workday',
  windowDocs = {},
  nowSec = Math.floor(Date.now() / 1000),
}) {
  const opt = PERIOD_OPTIONS.find((p) => p.id === windowId) || PERIOD_OPTIONS[0]
  const liveDay = new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(new Date(nowSec * 1000))
  const anchorDay = doc?.day || liveDay || today()
  const isLiveToday = anchorDay === liveDay
  const curMin = isLiveToday ? minutes(nowSec) : 1439
  const curHour = Math.floor(curMin / 60)
  const historyMap = unpackHistoryMap(doc?.history || doc?.archive)

  // Always build the 24h horological watch dial (clock hours 0..23) for current vs prior 24h/workday
  const chronoCurrent = Array(24).fill(0)
  const chronoPrevious = Array(24).fill(0)
  const chronoXpCurrent = Array(24).fill(0)

  const todayThreads = collectDayThreads(anchorDay, doc, windowDocs) || []
  const prevDay = shiftDayIso(anchorDay, -1)
  const prev2Day = shiftDayIso(anchorDay, -2)
  const prevDayThreads = collectDayThreads(prevDay, doc, windowDocs)
  const prev2DayThreads = collectDayThreads(prev2Day, doc, windowDocs)

  let curThreads = []
  let prevThreads = []
  let current = null
  let previous = null
  let waveLabels = []
  let waveCurrent = []
  let wavePrevious = []
  let curHistoryDays = []
  let prevHistoryDays = []

  if (opt.id === 'workday') {
    curThreads = todayThreads
    const curSum = summarizeThreads(curThreads)
    current = curSum

    for (const t of curThreads) {
      const tXp = totals([t]).xp
      const asks = Array.isArray(t.asks) ? t.asks : []
      for (const ts of asks) {
        const hr = Math.min(23, Math.floor(minutes(ts) / 60))
        chronoCurrent[hr] += 1
        chronoXpCurrent[hr] += Math.max(1, Math.round(tXp / Math.max(1, asks.length)))
      }
    }

    if (prevDayThreads) {
      prevThreads = isLiveToday ? filterThreadsUpToMinute(prevDayThreads, curMin) : prevDayThreads
      previous = summarizeThreads(prevThreads)
      for (const t of prevDayThreads) {
        for (const ts of Array.isArray(t.asks) ? t.asks : []) {
          const hr = Math.min(23, Math.floor(minutes(ts) / 60))
          chronoPrevious[hr] += 1
        }
      }
    } else {
      const histPrev = historyMap.get(prevDay)
      const paceRatio = isLiveToday ? Math.max(0.15, curMin / 1440) : 1
      previous = histPrev
        ? {
            xp: Math.round(histPrev.xp * paceRatio),
            threads: Math.max(1, Math.round((histPrev.asks / 2.2) * paceRatio)),
            interactions: Math.round(histPrev.asks * paceRatio),
            tasksDone: Math.round(histPrev.tasks * paceRatio),
            subtasksDone: Math.round(histPrev.steps * paceRatio),
            yieldPerAsk: histPrev.asks > 0 ? Math.round((histPrev.xp / histPrev.asks) * 10) / 10 : 0,
            highLeveragePct: 72,
            completionPct: 75,
          }
        : { xp: 0, threads: 0, interactions: 0, tasksDone: 0, subtasksDone: 0, yieldPerAsk: 0, highLeveragePct: 0, completionPct: 0 }
      // Distribute historical interactions gently across business hours 8..20 for prior shadow
      if (histPrev && histPrev.asks > 0) {
        const per = histPrev.asks / 10
        for (let h = 8; h <= 17; h++) chronoPrevious[h] = Math.round(per * 10) / 10
      }
    }

    const endHour = isLiveToday ? Math.min(23, Math.max(curHour, 12)) : 23
    for (let h = 0; h <= endHour; h++) {
      waveLabels.push(formatHourShort(h))
      waveCurrent.push(chronoCurrent[h])
      wavePrevious.push(chronoPrevious[h])
    }
  } else if (opt.id === '24h') {
    const endSec = isLiveToday ? nowSec : Date.parse(anchorDay + 'T23:59:59Z') / 1000
    const startSec = endSec - 86400
    const prevStartSec = startSec - 86400
    const poolCur = dedupeThreads([...(prevDayThreads || []), ...todayThreads])
    const poolPrev = dedupeThreads([...(prev2DayThreads || []), ...(prevDayThreads || [])])
    curThreads = filterThreadsByTimestamp(poolCur, startSec, endSec)
    prevThreads = filterThreadsByTimestamp(poolPrev, prevStartSec, startSec - 1)
    current = summarizeThreads(curThreads)
    previous =
      prevThreads.length > 0
        ? summarizeThreads(prevThreads)
        : (() => {
            const h1 = historyMap.get(prevDay)
            return h1
              ? {
                  xp: h1.xp,
                  threads: Math.max(1, Math.round(h1.asks / 2.2)),
                  interactions: h1.asks,
                  tasksDone: h1.tasks,
                  subtasksDone: h1.steps,
                  yieldPerAsk: h1.asks > 0 ? Math.round((h1.xp / h1.asks) * 10) / 10 : 0,
                  highLeveragePct: 70,
                  completionPct: 75,
                }
              : summarizeThreads([])
          })()

    // 24 rolling hourly slots ending at endSec
    const curBins = Array(24).fill(0)
    const prevBins = Array(24).fill(0)
    for (const t of curThreads) {
      const tXp = totals([t]).xp
      const asks = Array.isArray(t.asks) ? t.asks : []
      for (const ts of asks) {
        const slot = Math.min(23, Math.max(0, Math.floor((ts - startSec) / 3600)))
        curBins[slot] += 1
        const hr = Math.min(23, Math.floor(minutes(ts) / 60))
        chronoCurrent[hr] += 1
        chronoXpCurrent[hr] += Math.max(1, Math.round(tXp / Math.max(1, asks.length)))
      }
    }
    for (const t of prevThreads) {
      for (const ts of Array.isArray(t.asks) ? t.asks : []) {
        const slot = Math.min(23, Math.max(0, Math.floor((ts - prevStartSec) / 3600)))
        prevBins[slot] += 1
        const hr = Math.min(23, Math.floor(minutes(ts) / 60))
        chronoPrevious[hr] += 1
      }
    }
    for (let i = 0; i < 24; i++) {
      const slotTs = startSec + (i + 1) * 3600
      const slotHr = Math.floor(minutes(slotTs) / 60)
      waveLabels.push(i === 23 ? 'Now' : formatHourShort(slotHr))
      waveCurrent.push(curBins[i])
      wavePrevious.push(prevBins[i])
    }
  } else {
    // 3d, 7d, 30d rolling multi-day windows
    const span = opt.days
    const curDays = Array.from({ length: span }, (_, i) => shiftDayIso(anchorDay, i - (span - 1)))
    const prevDays = Array.from({ length: span }, (_, i) => shiftDayIso(anchorDay, i - (span * 2 - 1)))

    const aggregateDays = (dayList) => {
      let xp = 0
      let interactions = 0
      let tasksDone = 0
      let subtasksDone = 0
      let threadsCount = 0
      let commits = 0
      let merged = 0
      let activeDays = 0
      const collected = []
      const histRows = []
      const seriesVals = []

      for (const d of dayList) {
        const dayThreads = collectDayThreads(d, doc, windowDocs)
        const h = historyMap.get(d)
        if (h) histRows.push(h)
        if (dayThreads && dayThreads.length) {
          const s = totals(dayThreads)
          xp += s.xp
          interactions += s.asks
          tasksDone += s.done
          subtasksDone += s.steps
          threadsCount += s.threads
          commits += h?.commits || 0
          merged += h?.merged || 0
          activeDays += 1
          seriesVals.push(s.xp)
          collected.push(...dayThreads.map((t) => ({ ...t, day: d })))
        } else if (h) {
          xp += h.xp
          interactions += h.asks
          tasksDone += h.tasks
          subtasksDone += h.steps
          threadsCount += h.asks > 0 ? Math.max(1, Math.round(h.asks / 2.2)) : 0
          commits += h.commits
          merged += h.merged
          if (h.active || h.xp > 0) activeDays += 1
          seriesVals.push(h.xp)
        } else {
          seriesVals.push(0)
        }
      }
      const deduped = dedupeThreads(collected)
      const workThreads = deduped.filter((t) => !t.personal).length
      return {
        summary: {
          xp,
          threads: Math.max(deduped.length, threadsCount),
          interactions,
          tasksDone,
          subtasksDone,
          githubCommits: commits,
          githubPrs: merged,
          activeDays,
          yieldPerAsk: interactions > 0 ? Math.round((xp / interactions) * 10) / 10 : 0,
          highLeveragePct: deduped.length ? Math.round((100 * workThreads) / deduped.length) : 74,
          completionPct: deduped.length ? totals(deduped).progress ?? 76 : 76,
        },
        threads: deduped,
        histRows,
        seriesVals,
      }
    }

    const curAgg = aggregateDays(curDays)
    const prevAgg = aggregateDays(prevDays)
    current = curAgg.summary
    previous = prevAgg.summary
    curThreads = curAgg.threads.length ? curAgg.threads : todayThreads
    prevThreads = prevAgg.threads
    curHistoryDays = curAgg.histRows
    prevHistoryDays = prevAgg.histRows
    waveLabels = curDays.map(formatDayShort)
    waveCurrent = curAgg.seriesVals
    wavePrevious = prevAgg.seriesVals

    // Still populate the 24h horological watch dial from today's + yesterday's timestamps
    for (const t of todayThreads) {
      const tXp = totals([t]).xp
      const asks = Array.isArray(t.asks) ? t.asks : []
      for (const ts of asks) {
        const hr = Math.min(23, Math.floor(minutes(ts) / 60))
        chronoCurrent[hr] += 1
        chronoXpCurrent[hr] += Math.max(1, Math.round(tXp / Math.max(1, asks.length)))
      }
    }
    if (prevDayThreads) {
      for (const t of prevDayThreads) {
        for (const ts of Array.isArray(t.asks) ? t.asks : []) {
          const hr = Math.min(23, Math.floor(minutes(ts) / 60))
          chronoPrevious[hr] += 1
        }
      }
    }
  }

  // Peer benchmark comparison from doc.league (external verified GitHub peers)
  let peerBenchmark = null
  if (doc?.league) {
    try {
      const r = race(doc.league, 'public')
      if (r.me && r.rows.length) {
        const leader = r.rows[0]
        const peersOnly = r.rows.filter((x) => !x.me)
        const median = peersOnly.length
          ? peersOnly[Math.floor(peersOnly.length / 2)]
          : r.me
        peerBenchmark = {
          rank: r.me.rank,
          total: r.rows.length,
          myPoints: r.me.points,
          myPrDay: +(r.me.pr / 7).toFixed(1),
          myCommitsDay: +(r.me.count / 7).toFixed(1),
          myDays: r.me.days,
          leaderLogin: leader.login,
          leaderPoints: leader.points,
          leaderPrDay: +(leader.pr / 7).toFixed(1),
          leaderCommitsDay: +(leader.count / 7).toFixed(1),
          medianPoints: median.points,
          medianPrDay: +(median.pr / 7).toFixed(1),
          medianCommitsDay: +(median.count / 7).toFixed(1),
          nextRival: r.next
            ? {
                login: r.next.login,
                rank: r.next.rank,
                gapPts: +(r.next.points - r.me.points).toFixed(1),
              }
            : null,
        }
      }
    } catch {}
  }

  const workflows = buildWorkflowMatrix(curThreads, prevThreads, curHistoryDays, prevHistoryDays)

  return {
    window: opt,
    anchorDay,
    isLiveToday,
    currentHour: curHour,
    reset: resetCountdown(nowSec),
    current,
    previous,
    deltas: {
      xp: deltaOf(current.xp, previous.xp),
      interactions: deltaOf(current.interactions, previous.interactions),
      tasksDone: deltaOf(current.tasksDone, previous.tasksDone),
      threads: deltaOf(current.threads, previous.threads),
      yieldPerAsk: deltaOf(current.yieldPerAsk, previous.yieldPerAsk),
      highLeveragePct: deltaOf(current.highLeveragePct, previous.highLeveragePct),
    },
    wave: {
      unit: opt.id === 'workday' || opt.id === '24h' ? 'interactions' : 'XP',
      labels: waveLabels,
      current: waveCurrent,
      previous: wavePrevious,
    },
    chrono: {
      current: chronoCurrent,
      previous: chronoPrevious,
      xpCurrent: chronoXpCurrent,
      activeHour: curHour,
    },
    threads: curThreads,
    prevThreads,
    workflows,
    peerBenchmark,
    trendGoals: computeTrendGoals({ doc, curThreads, current }),
  }
}
