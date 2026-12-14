export const skins = [
  ['Founder', 1],
  ['Pilot', 5],
  ['Captain', 10],
  ['Commander', 20],
]
export function avatar(player) {
  const level = player?.level || 1
  const stage = skins.findLastIndex(([, unlock]) => level >= unlock)
  const remaining = Math.max(0, level * 1000 - (player?.xp || 0))
  return { stage, level, title: skins[stage][0], remaining, progress: Math.max(0, 100 - remaining / 10) }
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
