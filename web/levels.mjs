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
const total = (series) => series.reduce((a, b) => a + b, 0)
export function race(league, scope) {
  const rows = league.boards[scope].map((entry) => {
    const stats = league.rows[entry.key]
    return {
      ...stats,
      ...entry,
      me: entry.key === scope,
      pr: total(stats.merges),
      count: total(stats.commits),
      days: stats.merges.filter((m, i) => m || stats.commits[i]).length,
    }
  })
  const me = rows.find((r) => r.me)
  const next = rows.findLast((r) => r.rank < me.rank)
  return { rows, me, next }
}
export const perDay = (n) => (n / 7).toFixed(1)
// Recompute both sides of each comparison. Only a change in merge count is simulated.
export function nextTarget(data, scope) {
  const { rows, me } = race(data, scope)
  if (me.rank === 1) return null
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
