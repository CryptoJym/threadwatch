export let zone =
  typeof Intl !== 'undefined' && Intl.DateTimeFormat().resolvedOptions().timeZone
    ? Intl.DateTimeFormat().resolvedOptions().timeZone
    : 'UTC'

export function setZone(nextZone) {
  if (!nextZone) return
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: nextZone }).format(new Date())
    zone = nextZone
  } catch {}
}

export function zoneShort(ts = Date.now() / 1000) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      timeZoneName: 'short',
    }).formatToParts(new Date(ts * 1000))
    return parts.find((p) => p.type === 'timeZoneName')?.value || zone
  } catch {
    return zone
  }
}

export const dateLabel = (day, options = { weekday: 'long', month: 'short', day: 'numeric' }) =>
  new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { ...options, timeZone: zone })

export const timeLabel = (ts) =>
  new Date(ts * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone })

export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(new Date())

export function ago(ts) {
  if (!ts) return 'No signal'
  const m = Math.max(0, Math.floor((Date.now() / 1000 - ts) / 60))
  return m < 1
    ? 'Just now'
    : m < 60
      ? m + 'm ago'
      : m < 1440
        ? Math.floor(m / 60) + 'h ago'
        : Math.floor(m / 1440) + 'd ago'
}

export const group = (list, fn) =>
  Array.from(list.reduce((m, t) => m.set(fn(t), [...(m.get(fn(t)) || []), t]), new Map()))

export const projectKey = (t) => t.company + ' · ' + t.project
export const format = (n) => Number(n || 0).toLocaleString('en-US')

export function totals(rows) {
  const safeRows = Array.isArray(rows) ? rows : []
  const tasks = safeRows.flatMap((t) => (Array.isArray(t.tasks) ? t.tasks : [])),
    subs = tasks.flatMap((t) => (Array.isArray(t.steps) ? t.steps : []))
  const prompts = safeRows.flatMap((t) => (Array.isArray(t.asks) ? t.asks : [])),
    replies = safeRows.reduce((n, t) => n + Number(t.replies || 0), 0)
  const done = tasks.filter((t) => t.done).length,
    steps = subs.filter((s) => s.done).length
  const sets = [
    new Set(safeRows.filter((t) => Array.isArray(t.asks) && t.asks.length).map((t) => t.id)),
    new Set(safeRows.map((t) => t.id)),
  ]
  return {
    threads: sets[1].size,
    direct: sets[0].size,
    asks: prompts.length,
    prompts,
    replies,
    done,
    steps,
    tasks: tasks.length,
    subs: subs.length,
    xp: prompts.length + steps * 3 + done * 10,
    progress:
      tasks.length + subs.length ? Math.round((100 * (done + steps)) / (tasks.length + subs.length)) : null,
  }
}

export function minutes(ts) {
  const [h, m] = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: zone,
  })
    .format(ts * 1000)
    .split(':')
    .map(Number)
  return h * 60 + m
}

export function series(times, live) {
  const width = 15
  const end = live ? Math.min(24, Math.max(6, Math.ceil((minutes(Date.now() / 1000) + 1) / 120) * 2)) : 24
  const data = Array((end * 60) / width).fill(0)
  for (const t of times) {
    const i = Math.floor(minutes(t) / width)
    if (i < data.length) data[i]++
  }
  if (live) data.length = Math.floor(minutes(Date.now() / 1000) / width) + 1
  return { end, width, data }
}

export function visible(rows, filters) {
  const { scope, host, agent, search, status } = filters
  return (Array.isArray(rows) ? rows : []).filter(
    (t) =>
      (!scope ||
        (scope === 'Personal'
          ? t.personal
          : scope === 'Company'
            ? !t.personal && t.company !== 'Sorting'
            : t.company === scope)) &&
      (!host || (Array.isArray(t.hosts) && t.hosts.includes(host))) &&
      (!agent || t.agent === agent) &&
      (!status || status === t.status) &&
      (!search ||
        [
          t.title,
          t.project,
          t.company,
          t.agent,
          t.summary,
          ...(Array.isArray(t.tasks) ? t.tasks : []).flatMap((a) => [
            a.name,
            ...(Array.isArray(a.steps) ? a.steps : []).map((s) => s.name),
          ]),
        ]
          .join(' ')
          .toLowerCase()
          .includes(search.trim().toLowerCase())),
  )
}

export const states = { active: 'Active', working: 'In progress', stopped: 'Stopped', done: 'Completed' }

export function reviews(rows, seen, all) {
  return rows
    .filter((t) => ['stopped', 'done'].includes(t.status) && (all || !seen.includes(t.review)))
    .sort(
      (a, b) =>
        Number(seen.includes(a.review)) - Number(seen.includes(b.review)) ||
        Number(a.status === 'done') - Number(b.status === 'done') ||
        b.last - a.last,
    )
}

export function resolveReviewNav(queue, current, fallbackIndex = 0) {
  const list = Array.isArray(queue) ? queue : []
  const total = list.length
  if (!total || !current) {
    return { inQueue: false, index: -1, position: 0, total, prev: null, prevIndex: -1, next: null, nextIndex: -1 }
  }
  const idx = list.findIndex((item) => item.id === current.id && item.day === current.day)
  if (idx >= 0) {
    const nextIndex = total > 1 ? (idx + 1) % total : -1
    const prevIndex = total > 1 ? (idx - 1 + total) % total : -1
    return {
      inQueue: true,
      index: idx,
      position: idx + 1,
      total,
      prev: prevIndex >= 0 ? list[prevIndex] : null,
      prevIndex,
      next: nextIndex >= 0 ? list[nextIndex] : null,
      nextIndex,
      // Index of `next` after `current` is removed from `queue`
      afterApproveIndex: nextIndex >= 0 ? (nextIndex > idx ? nextIndex - 1 : nextIndex) : 0,
    }
  }
  const safe = ((fallbackIndex % total) + total) % total
  const prevIndex = (safe - 1 + total) % total
  return {
    inQueue: false,
    index: -1,
    position: 0,
    total,
    prev: list[prevIndex] || null,
    prevIndex,
    next: list[safe] || null,
    nextIndex: safe,
    afterApproveIndex: safe,
  }
}
