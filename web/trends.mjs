export const iso = (n) => new Date(n).toISOString().slice(0, 10)
export const move = (day, n) => iso(Date.parse(day) + 86400000 * n)
export const shift = (month, n) => {
  const [y, m] = month.split('-').map(Number)
  return iso(Date.UTC(y, m - 1 + n, 1)).slice(0, 7)
}
export const labels = {
  github: 'GitHub contributions',
  merged: 'Merged pull requests',
  commits: 'GitHub commits',
  asks: 'Agent inputs',
  active: 'Workdays',
  direct: 'Direct activity days',
  noCommit: 'Workdays without commits',
  communication: 'Work correspondence',
  meet: 'Meetings',
  xp: 'Work XP',
  steps: 'Completed steps',
  tasks: 'Completed tasks',
}
export function unpack(archive) {
  return archive.rows.map(([day, ...values]) => {
    const row = Object.fromEntries(archive.columns.map((name, i) => [name, values[i]]))
    return {
      ...row,
      day,
      noCommit: Number(row.active && !row.commits && !row.local),
      communication: row.texts + row.sent,
    }
  })
}
export const sum = (rows, key) => rows.reduce((n, r) => n + r[key], 0)
export function trend(rows, today, metric, period) {
  const all = period === 'all'
  const end =
    period === 'recent' || all
      ? today.slice(0, 7)
      : period === today.slice(0, 4)
        ? today.slice(0, 7)
        : period + '-12'
  const start = all ? rows[0].day.slice(0, 4) + '-01' : period === 'recent' ? shift(end, -23) : period + '-01'
  const series = []
  for (let m = start; m <= end; m = shift(m, all ? 12 : 1)) {
    const key = all ? m.slice(0, 4) : m
    const values = rows.filter((r) => r.day.startsWith(key))
    const high = values.reduce((top, r) => (!top || r[metric] > top[metric] ? r : top), null)
    series.push({
      key,
      amount: sum(values, metric),
      high: high?.[metric] ? high.day : m + '-01',
      partial: today.startsWith(key),
      daily: high?.[metric] || 0,
    })
  }
  const peak = series.reduce((a, b) => (b.amount > a.amount ? b : a))
  const top = series.reduce((a, b) => (b.daily > a.daily ? b : a))
  const rise = series
    .slice(1)
    .map((b, i) => ({ ...b, delta: b.amount - series[i].amount, previous: series[i] }))
    .filter((b) => !b.partial && b.delta > 0)
    .sort((a, b) => b.delta - a.delta)[0]
  return { series, peak, rise, top, all }
}
export function csv(archive) {
  return [['date', ...archive.columns], ...archive.rows].map((r) => r.join(',')).join('\r\n') + '\r\n'
}
