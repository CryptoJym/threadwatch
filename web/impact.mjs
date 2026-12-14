export const highCutoff = 28
export const measures = [
  [
    'pr',
    'Merged pull requests',
    'Changes authored by an account and merged during the period. One pull request can contain many commits.',
  ],
  ['days', 'Days with a merge', 'Each date counts once, even when multiple changes land.'],
  ['active', 'Active GitHub days', 'A profile commit or an authored merge. Dates are counted once.'],
  [
    'commits',
    'Commit contributions',
    'GitHub profile contributions, filtered by repository visibility. Overlaps with merges are possible.',
  ],
  [
    'outside',
    'Merges involving others',
    'Another eligible GitHub user merged the change or has a recorded approval submitted by merge time.',
  ],
  [
    'outsideDays',
    'Days with others involved',
    'One credit per date with at least one merge involving another eligible account.',
  ],
  [
    'help',
    'Reviews for others',
    'Pull requests by other authors that this account reviewed and that merged in the period. A review can be a comment.',
  ],
]
export function group(data, strict) {
  return strict ? data.peers.filter((p) => p.origins.some(([, n]) => n >= highCutoff)) : data.peers
}
export function compare(value, counts) {
  const asc = [...counts].sort((a, b) => a - b)
  const n = asc.length
  if (!n) return null
  const ahead = asc.filter((x) => x > value).length
  const tied = asc.filter((x) => x === value).length
  return {
    value,
    n,
    ahead,
    tied,
    below: n - ahead - tied,
    rank: ahead + 1,
    best: asc[n - 1],
    median: (asc[Math.floor((n - 1) / 2)] + asc[Math.floor(n / 2)]) / 2,
    top: asc[Math.ceil(n * 0.75) - 1],
  }
}
export function comparePeriod(data, i, strict, expanded, field) {
  const me = data.owner[expanded ? 'all' : 'public'][i]
  return compare(
    me[field],
    group(data, strict).map((p) => p.public[i][field]),
  )
}
export const n = (value) => value.toLocaleString('en-US', { maximumFractionDigits: 1 })
export const short = (d) =>
  new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
export const period = (s) => short(s.start) + ' – ' + short(s.end)
export function searchHref(login, s, help = false, privateIncluded = false) {
  const q =
    'is:pr is:merged ' +
    (privateIncluded ? '' : 'is:public ') +
    (help ? 'reviewed-by:' + login + ' -author:' : 'author:') +
    login +
    ' merged:' +
    s.start +
    '..' +
    s.end
  return 'https://github.com/search?type=pullrequests&q=' + encodeURIComponent(q)
}
export const periodKey = (s) => s.start + '..' + s.end
export function exportCsv(data) {
  const fields = [
    'pr',
    'days',
    'active',
    'commits',
    'outside',
    'outsideDays',
    'help',
    'self',
    'approvals',
    'peak',
    'repos',
    'repoDays',
  ]
  const body = [['account', 'selection_projects', 'scope', 'start', 'end', ...fields]]
  for (const a of [data.owner, ...data.peers]) {
    for (const scope of ['public', 'all']) {
      if (!a[scope]) continue
      for (const [i, r] of a[scope].entries()) {
        const s = data.spans[i]
        body.push([
          a.login,
          a.origins.map(([project, num]) => project + ' (' + num + ')').join(' / '),
          scope,
          s.start,
          s.end,
          ...fields.map((k) => r[k]),
        ])
      }
    }
  }
  return (
    body.map((row) => row.map((v) => '"' + String(v).replaceAll('"', '""') + '"').join(',')).join('\r\n') +
    '\r\n'
  )
}
