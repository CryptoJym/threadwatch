export const skins = [
  ['Signal Initiate', 1, 'LAYER 01', 'First link to the Wired'],
  ['Node Proxy', 5, 'LAYER 03', 'Multi-agent routing online'],
  ['Ghost Diver', 10, 'LAYER 06', 'Deep autonomous sprints'],
  ['Puppeteer', 18, 'LAYER 09', 'Fleet orchestration mastery'],
  ['Wired Architect', 25, 'LAYER 11', 'Self-running sovereign systems'],
  ['Section 9 Prime', 35, 'LAYER 13', 'Transcendent ghost autonomy'],
]

/** Scaling RPG XP required to advance from `level` to `level + 1`: 400 + (L - 1) * 140. */
export function xpStepForLevel(level) {
  const l = Math.max(1, Math.floor(Number(level) || 1))
  return 400 + (l - 1) * 140
}

/** Cumulative total XP threshold to reach `level` (Level 1 = 0, Level 2 = 400, Level 26 = 52,000). */
export function xpForLevel(level) {
  const l = Math.max(1, Math.floor(Number(level) || 1))
  return 400 * (l - 1) + 70 * (l - 1) * (l - 2)
}

/** Compute permanent scaling level from cumulative XP. */
export function levelForXp(xp) {
  const safeXp = Math.max(0, Math.floor(Number(xp) || 0))
  let l = 1
  while (safeXp >= xpForLevel(l + 1)) l += 1
  return l
}

export function avatar(player) {
  const xp = Math.max(0, Math.floor(Number(player?.xp) || 0))
  const scaledLevel = levelForXp(xp)
  const level = xp > 0 ? scaledLevel : Math.max(1, Math.floor(Number(player?.level) || 1))
  const stageIdx = skins.findLastIndex(([, unlock]) => level >= unlock)
  const stage = stageIdx >= 0 ? stageIdx : 0
  const currentFloor = xpForLevel(level)
  const stepSize = xpStepForLevel(level)
  const nextThreshold = currentFloor + stepSize
  const intoLevel = Math.max(0, xp - currentFloor)
  const remaining = Math.max(0, nextThreshold - xp)
  const progress = xp > 0 ? Math.max(0, Math.min(100, Math.round((intoLevel / stepSize) * 100))) : 0
  return {
    stage,
    level,
    title: skins[stage][0],
    layerTag: skins[stage][2],
    desc: skins[stage][3],
    currentFloor,
    nextThreshold,
    stepSize,
    intoLevel,
    remaining,
    progress,
  }
}
const total = (series) => (Array.isArray(series) ? series.reduce((a, b) => a + b, 0) : 0)
export function race(league, scope) {
  const board = league?.boards?.[scope] || league?.boards?.public || []
  const rows = board.map((entry) => {
    const stats = league?.rows?.[entry.key] || {}
    const merges = Array.isArray(stats.merges) ? stats.merges : [0, 0, 0, 0, 0, 0, 0]
    const commits = Array.isArray(stats.commits) ? stats.commits : [0, 0, 0, 0, 0, 0, 0]
    return {
      origins: [],
      ...stats,
      ...entry,
      merges,
      commits,
      me: Boolean(entry.me || stats.me || entry.key === scope || entry.key === 'public'),
      pr: total(merges),
      count: total(commits),
      days: merges.filter((m, i) => m || commits[i]).length,
    }
  })
  const me = rows.find((r) => r.me) || rows[0] || null
  const next = me ? rows.findLast((r) => r.rank < me.rank) : null
  return { rows, me, next }
}
export const perDay = (n) => (n / 7).toFixed(1)
// Recompute both sides of each comparison. Only a change in merge count is simulated.
export function nextTarget(data, scope) {
  const { rows, me } = race(data, scope)
  if (!me || me.rank === 1 || rows.length < 2) return null
  const changes = new Set(rows.flatMap((r) => [r.pr - me.pr, r.pr - me.pr + 1]))
  const weights = [data.judge.merges, data.judge.commits, data.judge.days]
  for (const count of [...changes].filter((n) => n > 0).sort((a, b) => a - b)) {
    const values = rows.map((r) => [r.pr + (r.me ? count : 0), r.count, r.days])
    const scores = values.map((vs, i) =>
      vs.some(Boolean)
        ? vs.reduce(
            (score, v, m) =>
              score +
              weights[m] *
                values.reduce((n, peer, j) => n + (i === j ? 0 : v > peer[m] ? 2 : Number(v === peer[m])), 0),
            0,
          )
        : 0,
    )
    const mine = scores[rows.indexOf(me)]
    const rank = 1 + scores.filter((s) => s > mine).length
    if (rank < me.rank) return { count, rank }
  }
  return null
}

/**
 * Pure interactive what-if standings simulator using the exact daily judge pairwise integer-unit rules
 * (matching deploy/league-engine.mjs and league.py). Never mutates the official league snapshot.
 */
export function simulateStandings(data, scope, { addPr = 0, addCommits = 0, addDays = 0 } = {}) {
  const { rows, me } = race(data, scope)
  if (!rows.length || !me) return { rows: [], me: null, overtaken: [], bonusBefore: 0, bonusAfter: 0 }
  const judge = data?.judge || { merges: 50, commits: 30, days: 20 }
  const weights = [Number(judge.merges || 0), Number(judge.commits || 0), Number(judge.days || 0)]
  const weightSum = weights.reduce((a, b) => a + b, 0) || 100
  const peers = Math.max(1, rows.length - 1)

  const scoreGroup = (entries, getVals) => {
    return entries.map((r, i) => {
      const vals = getVals(r)
      if (!vals.some(Boolean)) return { units: 0, points: 0 }
      if (entries.length === 1) return { units: weightSum * 2, points: 100 }
      let units = 0
      for (let m = 0; m < 3; m++) {
        let doubleWins = 0
        for (let j = 0; j < entries.length; j++) {
          if (i === j) continue
          const pv = getVals(entries[j])[m]
          if (vals[m] > pv) doubleWins += 2
          else if (vals[m] === pv) doubleWins += 1
        }
        units += weights[m] * doubleWins
      }
      const points = Math.round(((units / (2 * peers * weightSum)) * 100) * 10) / 10
      return { units, points }
    })
  }

  const baseScores = scoreGroup(rows, (r) => [r.pr, r.count, r.days])
  const adjusted = rows.map((r, idx) => {
    const baseUnits = baseScores[idx].units
    if (!r.me) {
      return { ...r, baseUnits, simPr: r.pr, simCount: r.count, simDays: r.days }
    }
    const nextPr = Math.max(0, r.pr + addPr)
    const nextCount = Math.max(0, r.count + addCommits)
    const minActiveDay = addPr > 0 || addCommits > 0 ? Math.max(1, r.days) : r.days
    const nextDays = Math.min(7, Math.max(minActiveDay, r.days + addDays))
    return {
      ...r,
      baseUnits,
      simPr: nextPr,
      simCount: nextCount,
      simDays: nextDays,
    }
  })

  const simScores = scoreGroup(adjusted, (r) => [r.simPr, r.simCount, r.simDays])
  const scored = adjusted.map((r, i) => ({
    ...r,
    simUnits: simScores[i].units,
    simPoints: simScores[i].points,
  }))
  const ranked = scored
    .map((r) => ({
      ...r,
      baseRank: 1 + scored.filter((other) => other.baseUnits > r.baseUnits).length,
      simRank: 1 + scored.filter((other) => other.simUnits > r.simUnits).length,
    }))
    .sort(
      (a, b) =>
        b.simUnits - a.simUnits ||
        String(a.login || a.key || '').localeCompare(String(b.login || b.key || '')),
    )
  const simMe = ranked.find((r) => r.me) || null
  const overtaken = simMe
    ? ranked.filter((r) => !r.me && r.baseRank < simMe.baseRank && r.simRank > simMe.simRank)
    : []
  const outrankedBefore = simMe ? ranked.filter((r) => !r.me && r.baseUnits < simMe.baseUnits).length : 0
  const outrankedAfter = simMe ? ranked.filter((r) => !r.me && r.simUnits < simMe.simUnits).length : 0
  return {
    rows: ranked,
    me: simMe,
    overtaken,
    bonusBefore: outrankedBefore * 10,
    bonusAfter: outrankedAfter * 10,
  }
}
