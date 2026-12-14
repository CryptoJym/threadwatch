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
