import { totals } from './model.mjs'

export const QUALITY_STAMPS = {
  craft: { id: 'craft', label: 'Craft', score: 100, hint: 'Clean root-cause win, proud to ship' },
  solid: { id: 'solid', label: 'Solid', score: 76, hint: 'Done and working cleanly' },
  rework: { id: 'rework', label: 'Rework', score: 35, hint: 'Noisy retries, patchy, or needs redo' },
}

export const FRICTION_DEFINITIONS = {
  error: {
    code: 'error',
    label: 'Agent Error',
    short: 'Errors',
    summary: 'The agent hit a runtime crash, blocked command, or error exit.',
    automationHint: 'Add a preflight check, retry guard, or self-healing script so it recovers without stopping.',
  },
  handholding: {
    code: 'handholding',
    label: 'High Interjections',
    short: 'Hand-held',
    summary: 'You had to prompt repeatedly (5+ interjections with low autonomous closure).',
    automationHint: 'Turn the repeated steering into a reusable skill, checklist, or hook so the agent runs end-to-end.',
  },
  stalled: {
    code: 'stalled',
    label: 'Stalled / Quiet',
    short: 'Stalled',
    summary: 'Thread paused or went quiet (>45m) without finishing open work.',
    automationHint: 'Give the agent an explicit completion proof and verification loop so it closes cleanly.',
  },
  unclosed_churn: {
    code: 'unclosed_churn',
    label: 'Unclosed WIP',
    short: 'Open churn',
    summary: 'Multiple prompts spent on listed tasks with zero verified closures yet.',
    automationHint: 'Split into one concrete verifiable deliverable with automated pass/fail criteria.',
  },
}

/**
 * Diagnose exact friction signals & autonomy leverage for a single thread.
 * Rewards autonomous task closure with low human interjections; caps raw prompt XP past 3 interjections.
 */
export function analyzeThreadFriction(t) {
  const asks = Array.isArray(t?.asks) ? t.asks.length : 0
  const tasks = Array.isArray(t?.tasks) ? t.tasks : []
  const tasksTotal = tasks.length
  const tasksDone = tasks.filter((x) => x.done).length
  const stepsDone = tasks.reduce(
    (sum, x) => sum + (Array.isArray(x.steps) ? x.steps.filter((st) => st.done).length : 0),
    0,
  )
  const units = Math.round((tasksDone + stepsDone * 0.35 + (t?.status === 'done' && tasksDone === 0 ? 0.5 : 0)) * 100) / 100
  const autonomyRatio = Math.round((units / Math.max(1, asks)) * 100) / 100

  const reasons = []
  if (t?.error) {
    reasons.push({
      code: 'error',
      label: FRICTION_DEFINITIONS.error.label,
      severity: 'high',
      detail: 'Agent reported an error or blocked run.',
      automationHint: FRICTION_DEFINITIONS.error.automationHint,
    })
  }
  const isHandholding = (asks >= 6 && autonomyRatio < 0.45) || (asks >= 5 && tasksDone === 0 && stepsDone < 3)
  if (isHandholding) {
    reasons.push({
      code: 'handholding',
      label: FRICTION_DEFINITIONS.handholding.label,
      severity: asks >= 10 ? 'high' : 'medium',
      detail: `${asks} human interjections for ${tasksDone} closed ${tasksDone === 1 ? 'task' : 'tasks'} (${autonomyRatio} units/ask).`,
      automationHint: FRICTION_DEFINITIONS.handholding.automationHint,
    })
  }
  if (t?.status === 'stopped' && !t?.error) {
    reasons.push({
      code: 'stalled',
      label: FRICTION_DEFINITIONS.stalled.label,
      severity: 'medium',
      detail: 'Stopped or quiet >45m waiting for review or manual nudge.',
      automationHint: FRICTION_DEFINITIONS.stalled.automationHint,
    })
  }
  if (!isHandholding && asks >= 4 && tasksTotal > 0 && tasksDone === 0 && t?.status !== 'done') {
    reasons.push({
      code: 'unclosed_churn',
      label: FRICTION_DEFINITIONS.unclosed_churn.label,
      severity: 'low',
      detail: `${asks} prompts across ${tasksTotal} open ${tasksTotal === 1 ? 'task' : 'tasks'} with 0 closed yet.`,
      automationHint: FRICTION_DEFINITIONS.unclosed_churn.automationHint,
    })
  }

  const isAutonomous = !t?.error && ((units >= 1.5 && asks <= 3) || (units >= 2.5 && autonomyRatio >= 0.85))
  const mode = t?.error
    ? 'blocked'
    : isHandholding
      ? 'handheld'
      : isAutonomous
        ? 'autonomous'
        : units > 0
          ? 'guided'
          : 'active'

  // Autonomy-first Leverage XP: cap raw prompt XP at 3 per thread so hand-holding never farms XP;
  // award 1.35x Ghost Autonomy multiplier when the agent ships cleanly with minimal interjections.
  const baseWorkXp = Math.min(asks, 3) + tasksDone * 10 + stepsDone * 3
  const multiplier = mode === 'autonomous' ? 1.35 : mode === 'handheld' ? 0.85 : 1.0
  const leverageXp = Math.round(baseWorkXp * multiplier)

  return {
    asks,
    tasksDone,
    tasksTotal,
    stepsDone,
    units,
    autonomyRatio,
    mode,
    reasons,
    hasFriction: reasons.length > 0,
    leverageXp,
  }
}

export function loadQualityStamps() {
  try {
    const raw = localStorage.getItem('tw.qualityStamps.v1')
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') return parsed
    }
  } catch {}
  return {}
}

export function saveQualityStamps(stamps) {
  try {
    localStorage.setItem('tw.qualityStamps.v1', JSON.stringify(stamps))
  } catch {}
}

export function gradeFor(score) {
  const n = Number(score || 0)
  if (n >= 93) return 'A+'
  if (n >= 86) return 'A'
  if (n >= 80) return 'A-'
  if (n >= 74) return 'B+'
  if (n >= 67) return 'B'
  if (n >= 58) return 'C+'
  if (n >= 48) return 'C'
  return 'D'
}

function clamp(v, lo = 0, hi = 100) {
  return Math.max(lo, Math.min(hi, Math.round(v)))
}

function scoreThreadSet(threads, { stamps = {}, manager = null, days = 1 } = {}) {
  const list = Array.isArray(threads) ? threads : []
  if (!list.length) {
    return {
      score: 0,
      autoScore: 0,
      grade: '—',
      stampedCount: 0,
      craftCount: 0,
      reworkCount: 0,
      churnRatio: 0,
      pillars: {
        closure: { score: 0, detail: 'No threads in window' },
        cleanliness: { score: 0, detail: 'No threads in window' },
        focus: { score: 0, detail: 'No threads in window' },
        delivery: { score: 0, detail: 'No threads in window' },
      },
      diagnostics: [],
      byAgent: [],
      autonomy: { avgRatio: 0, avgAsksPerThread: 0, autonomousPct: 0, handheldPct: 0, autonomousCount: 0, handheldCount: 0, leverageXp: 0 },
      frictionSummary: { totalFlagged: 0, byCode: { error: 0, handholding: 0, stalled: 0, unclosed_churn: 0 }, hotspots: [] },
    }
  }

  const s = totals(list)
  const allTasks = list.flatMap((t) => (Array.isArray(t.tasks) ? t.tasks : []))
  const doneTasks = allTasks.filter((t) => t.done)
  const provedTasks = doneTasks.filter((t) => Number(t.proof || 0) >= 2 || (Array.isArray(t.steps) && t.steps.some((st) => st.done)))
  const doneThreads = list.filter((t) => t.status === 'done').length
  const errorThreads = list.filter((t) => Boolean(t.error)).length
  const stoppedThreads = list.filter((t) => t.status === 'stopped').length
  const workThreads = list.filter((t) => !t.personal).length

  // Pillar 1: Closure & Proof Integrity (30%)
  const taskCompletionRatio = allTasks.length ? doneTasks.length / allTasks.length : doneThreads / list.length
  const proofRatio = doneTasks.length ? provedTasks.length / doneTasks.length : doneThreads > 0 ? 0.7 : 0.4
  const closureScore = clamp(25 + taskCompletionRatio * 50 + proofRatio * 25)
  const closureDetail = allTasks.length
    ? `${doneTasks.length}/${allTasks.length} tasks closed · ${provedTasks.length} with verified proof`
    : `${doneThreads}/${list.length} threads completed`

  // Pillar 2: Clean Execution & Low Churn (25%)
  const errorRate = errorThreads / list.length
  const stopRate = stoppedThreads / list.length
  const unitsClosed = Math.max(1, doneTasks.length + s.steps * 0.4 + doneThreads * 0.5)
  const churnRatio = Math.round((s.asks / unitsClosed) * 10) / 10
  const churnPenalty = Math.max(0, (churnRatio - 3.0) * 6.5)
  const cleanlinessScore = clamp(100 - errorRate * 48 - stopRate * 24 - churnPenalty)
  const cleanlinessDetail = `${Math.round(errorRate * 100)}% errors · ${churnRatio} msgs/unit`

  // Pillar 3: Focus & Depth Alignment (25%)
  const highLevRatio = workThreads / list.length
  const uniqueProjects = new Set(list.filter((t) => t.company !== 'Sorting').map((t) => `${t.company}:${t.project}`)).size
  const depthRatio = Math.min(1, s.asks / Math.max(1, uniqueProjects * 2.5))
  const focusScore = clamp(highLevRatio * 68 + depthRatio * 32)
  const focusDetail = `${Math.round(highLevRatio * 100)}% work focus · ${uniqueProjects} active ${uniqueProjects === 1 ? 'project' : 'projects'}`

  // Pillar 4: Verified Delivery Velocity (20%)
  const impList = Array.isArray(manager?.improvements) ? manager.improvements : []
  const highImpactImps = impList.filter((i) => i.impact === 'high').length
  const dailyUnits = (doneTasks.length * 1.5 + s.steps * 0.5 + highImpactImps * 2) / Math.max(1, days)
  const deliveryScore = clamp(28 + Math.min(72, dailyUnits * 14))
  const deliveryDetail = `${doneTasks.length} tasks + ${s.steps} steps${impList.length ? ` · ${impList.length} improvements` : ''}`

  const autoScore = clamp(
    closureScore * 0.3 + cleanlinessScore * 0.25 + focusScore * 0.25 + deliveryScore * 0.2,
  )

  // Human-in-the-loop 1-tap quality stamps
  const stampedValues = []
  let craftCount = 0
  let reworkCount = 0
  for (const t of list) {
    const key = t.id || t.review
    const st = stamps[key]
    if (st && QUALITY_STAMPS[st]) {
      stampedValues.push(QUALITY_STAMPS[st].score)
      if (st === 'craft') craftCount++
      if (st === 'rework') reworkCount++
    }
  }
  const stampedCount = stampedValues.length
  let finalScore = autoScore
  if (stampedCount > 0) {
    const humanAvg = stampedValues.reduce((a, b) => a + b, 0) / stampedCount
    const humanWeight = Math.min(0.35, stampedCount * 0.12)
    finalScore = clamp(autoScore * (1 - humanWeight) + humanAvg * humanWeight)
  }

  // Thread-level Friction X-Ray & Autonomy Ledger
  const analyzed = list.map((t) => ({ thread: t, diag: analyzeThreadFriction(t) }))
  const byCode = { error: 0, handholding: 0, stalled: 0, unclosed_churn: 0 }
  const hotspots = []
  let autonomousCount = 0
  let handheldCount = 0
  let totalLeverageXp = 0
  let totalUnits = 0
  for (const { thread, diag } of analyzed) {
    totalLeverageXp += diag.leverageXp
    totalUnits += diag.units
    if (diag.mode === 'autonomous') autonomousCount++
    if (diag.mode === 'handheld') handheldCount++
    if (diag.hasFriction) {
      for (const r of diag.reasons) {
        if (r.code in byCode) byCode[r.code]++
      }
      hotspots.push({
        thread,
        reasons: diag.reasons,
        asks: diag.asks,
        tasksDone: diag.tasksDone,
        autonomyRatio: diag.autonomyRatio,
      })
    }
  }
  hotspots.sort((a, b) => b.reasons.length - a.reasons.length || b.asks - a.asks)
  const autonomy = {
    avgRatio: Math.round((totalUnits / Math.max(1, s.asks)) * 100) / 100,
    avgAsksPerThread: Math.round((s.asks / Math.max(1, list.length)) * 10) / 10,
    autonomousPct: Math.round((100 * autonomousCount) / Math.max(1, list.length)),
    handheldPct: Math.round((100 * handheldCount) / Math.max(1, list.length)),
    autonomousCount,
    handheldCount,
    leverageXp: totalLeverageXp,
  }
  const frictionSummary = {
    totalFlagged: hotspots.length,
    byCode,
    hotspots: hotspots.slice(0, 12),
  }

  // Per-agent quality + Friction X-Ray breakdown
  const agentBuckets = new Map()
  for (const item of analyzed) {
    const a = item.thread.agent || 'Agent'
    if (!agentBuckets.has(a)) agentBuckets.set(a, [])
    agentBuckets.get(a).push(item)
  }
  const byAgent = [...agentBuckets.entries()]
    .map(([agent, items]) => {
      const rows = items.map((x) => x.thread)
      const as = totals(rows)
      const aTasks = rows.flatMap((t) => (Array.isArray(t.tasks) ? t.tasks : []))
      const aDone = aTasks.filter((t) => t.done).length
      const aErr = rows.filter((t) => t.error).length
      const aStop = rows.filter((t) => t.status === 'stopped').length
      const aUnits = Math.max(1, aDone + as.steps * 0.4 + rows.filter((t) => t.status === 'done').length * 0.5)
      const aChurn = Math.round((as.asks / aUnits) * 10) / 10
      const aComp = aTasks.length ? aDone / aTasks.length : rows.filter((t) => t.status === 'done').length / rows.length
      let aScore = clamp(45 + aComp * 35 + Math.max(0, 20 - Math.max(0, aChurn - 2.5) * 5) - (aErr / rows.length) * 35 - (aStop / rows.length) * 15)
      const aStamps = rows.map((t) => QUALITY_STAMPS[stamps[t.id || t.review]]?.score).filter((v) => typeof v === 'number')
      if (aStamps.length) {
        const avg = aStamps.reduce((x, y) => x + y, 0) / aStamps.length
        aScore = clamp(aScore * 0.65 + avg * 0.35)
      }
      const aFrictionByCode = { error: 0, handholding: 0, stalled: 0, unclosed_churn: 0 }
      const aFrictionThreads = []
      let aAutoUnits = 0
      for (const { thread, diag } of items) {
        aAutoUnits += diag.units
        if (diag.hasFriction) {
          for (const r of diag.reasons) {
            if (r.code in aFrictionByCode) aFrictionByCode[r.code]++
          }
          aFrictionThreads.push({
            thread,
            reasons: diag.reasons,
            asks: diag.asks,
            tasksDone: diag.tasksDone,
            autonomyRatio: diag.autonomyRatio,
          })
        }
      }
      aFrictionThreads.sort((a, b) => b.reasons.length - a.reasons.length || b.asks - a.asks)
      return {
        agent,
        score: aScore,
        grade: gradeFor(aScore),
        churnRatio: aChurn,
        errorRate: Math.round((100 * aErr) / rows.length),
        threads: rows.length,
        stamped: aStamps.length,
        autonomyRatio: Math.round((aAutoUnits / Math.max(1, as.asks)) * 100) / 100,
        avgAsks: Math.round((as.asks / Math.max(1, rows.length)) * 10) / 10,
        frictionCount: aFrictionThreads.length,
        frictionPct: Math.round((100 * aFrictionThreads.length) / Math.max(1, rows.length)),
        frictionByCode: aFrictionByCode,
        frictionThreads: aFrictionThreads,
      }
    })
    .sort((a, b) => b.score - a.score)

  // Sharp, evidence-backed diagnostics
  const diagnostics = []
  const topAgent = byAgent[0]
  if (topAgent && topAgent.score >= 82) {
    diagnostics.push({
      tone: 'good',
      text: `${topAgent.agent} leads workflow quality at ${topAgent.score}/100 (${topAgent.grade}, ${topAgent.churnRatio} msgs/unit, ${topAgent.errorRate}% errors).`,
    })
  }
  const highChurnThread = list
    .map((t) => ({ t, asks: (t.asks || []).length, done: (t.tasks || []).filter((x) => x.done).length }))
    .filter((x) => x.asks >= 6 && x.done === 0)
    .sort((a, b) => b.asks - a.asks)[0]
  if (highChurnThread) {
    diagnostics.push({
      tone: 'warn',
      text: `Churn hotspot: "${highChurnThread.t.title}" took ${highChurnThread.asks} prompts with 0 completed tasks — consider tightening scope or splitting it.`,
    })
  } else if (errorThreads > 0) {
    diagnostics.push({
      tone: 'warn',
      text: `${errorThreads} ${errorThreads === 1 ? 'thread hit' : 'threads hit'} an agent error in this window; review root cause to protect cleanliness.`,
    })
  }
  if (stampedCount === 0) {
    diagnostics.push({
      tone: 'info',
      text: 'Stamp 1–3 finished threads (Craft / Solid / Rework) to blend your personal taste directly into the quality model.',
    })
  } else if (reworkCount > 0) {
    diagnostics.push({
      tone: 'warn',
      text: `You flagged ${reworkCount} ${reworkCount === 1 ? 'thread' : 'threads'} as Rework (${craftCount} Craft) — calibrated into your live score.`,
    })
  } else {
    diagnostics.push({
      tone: 'good',
      text: `${stampedCount} ${stampedCount === 1 ? 'thread' : 'threads'} manually calibrated (${craftCount} Craft, 0 Rework).`,
    })
  }

  return {
    score: finalScore,
    autoScore,
    grade: gradeFor(finalScore),
    stampedCount,
    craftCount,
    reworkCount,
    churnRatio,
    pillars: {
      closure: { score: closureScore, detail: closureDetail },
      cleanliness: { score: cleanlinessScore, detail: cleanlinessDetail },
      focus: { score: focusScore, detail: focusDetail },
      delivery: { score: deliveryScore, detail: deliveryDetail },
    },
    diagnostics: diagnostics.slice(0, 3),
    byAgent,
    autonomy,
    frictionSummary,
  }
}

/**
 * Computes live 4-pillar Work Quality + 1-tap human calibration for the active window
 * and compares against the prior window (when prior threads are available).
 */
export function computeWorkQuality({ curThreads, prevThreads = [], stamps = {}, manager = null, days = 1 }) {
  const current = scoreThreadSet(curThreads, { stamps, manager, days })
  const previous = prevThreads.length ? scoreThreadSet(prevThreads, { stamps, days }) : null
  const deltaPts = previous && previous.score > 0 ? current.score - previous.score : 0
  return {
    ...current,
    prevScore: previous?.score ?? null,
    delta: {
      diff: deltaPts,
      pct: deltaPts,
      dir: deltaPts > 0 ? 'up' : deltaPts < 0 ? 'down' : 'flat',
    },
  }
}
