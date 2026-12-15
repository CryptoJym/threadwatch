import { totals, group, projectKey } from './model.mjs'
import { race } from './levels.mjs'

export const METRIC_CATALOG = [
  { id: 'quality', label: 'Work quality', hint: 'Verification rigor, root-cause depth, low rework' },
  { id: 'focus', label: 'Focus alignment', hint: 'Share of effort in high-leverage buckets & priority projects' },
  { id: 'efficiency', label: 'Efficiency', hint: 'Verified output per unit of friction and context-switching' },
  { id: 'improvements', label: 'Daily improvements', hint: 'Proof-anchored improvements shipped across projects today' },
  { id: 'tasks', label: 'Task completion', hint: 'Share of listed tasks & subtasks finished today' },
  { id: 'velocity', label: 'GitHub velocity', hint: '7-day public GitHub league percentile score' },
  { id: 'streak', label: 'Streak consistency', hint: 'Multi-day shipping cadence and uninterrupted streak' },
]

export const METRIC_PRESETS = {
  balanced: {
    label: 'Balanced',
    weights: { quality: 30, focus: 30, efficiency: 25, improvements: 15, tasks: 0, velocity: 0, streak: 0 },
  },
  craft: {
    label: 'Deep craft',
    weights: { quality: 40, focus: 25, efficiency: 15, improvements: 20, tasks: 0, velocity: 0, streak: 0 },
  },
  leverage: {
    label: 'High leverage',
    weights: { quality: 20, focus: 45, efficiency: 20, improvements: 15, tasks: 0, velocity: 0, streak: 0 },
  },
  shipping: {
    label: 'Ship velocity',
    weights: { quality: 20, focus: 20, efficiency: 20, improvements: 15, tasks: 10, velocity: 10, streak: 5 },
  },
}

export const DEFAULT_WEIGHTS = METRIC_PRESETS.balanced.weights

export function loadSavedWeights(serverWeights) {
  try {
    const raw = localStorage.getItem('tw.selfMetrics')
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') return normalizeWeights(parsed)
    }
  } catch {}
  if (serverWeights && typeof serverWeights === 'object') return normalizeWeights(serverWeights)
  return { ...DEFAULT_WEIGHTS }
}

export function normalizeWeights(raw) {
  const out = {}
  for (const m of METRIC_CATALOG) {
    const v = Number(raw?.[m.id] ?? 0)
    out[m.id] = Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 0
  }
  const sum = Object.values(out).reduce((a, b) => a + b, 0)
  return sum > 0 ? out : { ...DEFAULT_WEIGHTS }
}

/** Deterministic client-side fallback when doc.manager hasn't been generated yet. */
export function deriveManager(doc) {
  if (doc?.manager?.scorecard) return doc.manager
  const threads = doc?.threads || []
  const s = totals(threads)
  const grouped = group(
    threads.filter((t) => t.company !== 'Sorting'),
    projectKey,
  )
  const completedTasks = threads.flatMap((t) =>
    (t.tasks || [])
      .filter((task) => task.done)
      .map((task, idx) => ({
        id: `${t.id}-${idx}`,
        company: t.company || 'Workspace',
        project: t.project || 'General',
        bucketId: t.personal ? 'personal' : 'core_shipping',
        title: task.name,
        detail: t.summary || 'Completed tracked task.',
        category: 'feature',
        impact: task.proof >= 2 ? 'high' : 'medium',
        proofUid: t.id,
        proofTs: task.done || t.last,
      })),
  )
  const workThreads = threads.filter((t) => !t.personal).length
  const focus = threads.length ? Math.round((100 * workThreads) / threads.length) : 0
  const quality = s.tasks ? Math.min(100, Math.round(50 + (s.done / Math.max(1, s.tasks)) * 45)) : threads.length ? 68 : 0
  const stoppedErrors = threads.filter((t) => t.error).length
  const efficiency = threads.length
    ? Math.max(25, Math.min(100, Math.round(62 + (s.done + s.steps) * 4 - stoppedErrors * 12)))
    : 0
  const composite = Math.round(quality * 0.3 + focus * 0.3 + efficiency * 0.25 + Math.min(100, completedTasks.length * 22) * 0.15)
  const totalThreads = Math.max(1, threads.length)
  const buckets = [
    {
      id: 'core_shipping',
      name: 'Core Shipping',
      highLeverage: true,
      targetShare: 0.55,
      actualShare: workThreads / totalThreads,
      threads: workThreads,
      tasksDone: threads.filter((t) => !t.personal).reduce((n, t) => n + t.tasks.filter((x) => x.done).length, 0),
      improvements: completedTasks.filter((i) => i.bucketId === 'core_shipping').length,
    },
    {
      id: 'personal',
      name: 'Personal',
      highLeverage: false,
      targetShare: 0.15,
      actualShare: (threads.length - workThreads) / totalThreads,
      threads: threads.length - workThreads,
      tasksDone: threads.filter((t) => t.personal).reduce((n, t) => n + t.tasks.filter((x) => x.done).length, 0),
      improvements: completedTasks.filter((i) => i.bucketId === 'personal').length,
    },
  ].filter((b) => b.threads > 0 || b.id === 'core_shipping')

  const projects = grouped.map(([key, items]) => {
    const ps = totals(items)
    const hasError = items.some((t) => t.error)
    const allDone = items.every((t) => t.status === 'done')
    return {
      key,
      company: items[0].company,
      project: items[0].project,
      bucketId: items[0].personal ? 'personal' : 'core_shipping',
      status: hasError ? 'blocked' : allDone ? 'shipped' : 'advancing',
      momentum: ps.progress ?? 60,
      summary: items[0].summary || `${items.length} active thread(s) tracked today.`,
      blockers: hasError ? ['Agent reported an error on one or more threads.'] : [],
      trajectory: allDone ? 'Completed tracked tasks today.' : 'In active progress.',
      improvementsToday: completedTasks.filter((i) => `${i.company} · ${i.project}` === key).length,
    }
  })

  return {
    scorecard: {
      efficiency,
      quality,
      focus,
      composite,
      weights: DEFAULT_WEIGHTS,
      rationale:
        threads.length > 0
          ? 'Live local heuristic preview. Start `python3 manager.py` for persistent Gemini 4 Neon Extra High reviews across days.'
          : 'No threads recorded yet for this day.',
      whatMovedNeedle: completedTasks.slice(0, 3).map((i) => `${i.project}: ${i.title}`),
      frictionNotes: stoppedErrors ? [`${stoppedErrors} thread(s) hit an agent error and need a check-in.`] : [],
      nextFocus: projects.filter((p) => p.status === 'blocked').map((p) => `Unblock ${p.project}`),
      source: 'fallback',
      model: 'gemini-4-neon',
      effort: 'xhigh',
      evaluatedAt: doc?.published || Math.floor(Date.now() / 1000),
    },
    buckets,
    projects,
    improvements: completedTasks,
    agent: {
      model: 'gemini-4-neon',
      effort: 'xhigh',
      cycleCount: 0,
      lastRunAt: doc?.published || 0,
      standingSession: false,
    },
  }
}

export function computeCustomScore(manager, doc, weights) {
  const sc = manager?.scorecard || {}
  const threads = doc?.threads || []
  const s = totals(threads)
  const improvements = manager?.improvements || []
  const impScore = Math.min(
    100,
    improvements.reduce((sum, item) => sum + (item.impact === 'high' ? 30 : item.impact === 'medium' ? 18 : 10), 0),
  )
  const tasksScore = s.progress !== null ? s.progress : s.done > 0 ? Math.min(100, s.done * 25) : 0
  let velocityScore = 0
  if (doc?.league) {
    try {
      const r = race(doc.league, 'public')
      velocityScore = Math.round(r.me?.points || 0)
    } catch {}
  }
  const streak = doc?.player?.streak || 0
  const streakScore = streak > 0 ? Math.min(100, 25 + streak * 8) : 0

  const values = {
    quality: Math.max(0, Math.min(100, Number(sc.quality || 0))),
    focus: Math.max(0, Math.min(100, Number(sc.focus || 0))),
    efficiency: Math.max(0, Math.min(100, Number(sc.efficiency || 0))),
    improvements: impScore,
    tasks: tasksScore,
    velocity: velocityScore,
    streak: streakScore,
  }
  const norm = normalizeWeights(weights)
  const totalWeight = Object.values(norm).reduce((a, b) => a + b, 0) || 1
  const weighted = Object.entries(norm).reduce((acc, [k, w]) => acc + (values[k] || 0) * w, 0)
  return {
    composite: Math.round(weighted / totalWeight),
    values,
    weights: norm,
    totalWeight,
  }
}
