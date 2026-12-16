function isJsonContentType(request) {
  const ct = request.headers.get('Content-Type') || ''
  return ct.split(';')[0].trim().toLowerCase() === 'application/json'
}

function fnv1aHex(str) {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

function etagMatches(request, etag) {
  const inm = request.headers.get('If-None-Match')
  if (!inm || !etag) return false
  return inm
    .split(',')
    .map((s) => s.trim())
    .some((tag) => tag === '*' || tag === etag || tag.replace(/^W\//, '') === etag.replace(/^W\//, ''))
}

const VALID_QUALITY_RATINGS = new Set(['', 'craft', 'solid', 'rework'])

async function readQualityStamps(db) {
  try {
    const res = await db.prepare('select id, rating from quality_stamps order by at desc limit 2000').all()
    const stamps = {}
    for (const row of res?.results || []) {
      if (row && typeof row.id === 'string' && VALID_QUALITY_RATINGS.has(row.rating) && row.rating) {
        stamps[row.id] = row.rating
      }
    }
    return stamps
  } catch {
    return {}
  }
}

async function readManagerChat(db) {
  try {
    const res = await db
      .prepare(
        'select id, role, body, status, reply_to, context_json, memory_refs_json, model, effort, created_at, answered_at from manager_messages order by created_at desc limit 50',
      )
      .all()
    const messages = (res?.results || [])
      .map((r) => ({
        id: r.id,
        role: r.role,
        body: r.body,
        status: r.status,
        replyTo: r.reply_to || null,
        context: r.context_json ? (() => { try { return JSON.parse(r.context_json) } catch { return null } })() : null,
        memoryRefs: r.memory_refs_json ? (() => { try { return JSON.parse(r.memory_refs_json) } catch { return [] } })() : [],
        model: r.model || null,
        effort: r.effort || null,
        createdAt: r.created_at,
        answeredAt: r.answered_at || null,
      }))
      .reverse()
    const pendingCount = messages.filter((m) => m.role === 'user' && (m.status === 'pending' || m.status === 'processing')).length
    return { messages, pendingCount }
  } catch {
    return { messages: [], pendingCount: 0 }
  }
}

export async function threadwatch(request, db, reply) {
  const url = new URL(request.url)
  const path = url.pathname
  if (path === '/api/threads/impact' && request.method === 'GET') {
    const result = await db.prepare('select data from impact_reviews order by end_day desc limit 1').first()
    return result ? reply(JSON.parse(result.data)) : reply({ error: 'No completed review' }, 404)
  }
  if (path === '/api/threads/manager/chat' && request.method === 'GET') {
    const chat = await readManagerChat(db)
    const etag = `W/"mc-${fnv1aHex(JSON.stringify(chat.messages.map((m) => [m.id, m.status, m.answeredAt])))}"`
    if (etagMatches(request, etag)) {
      return reply(null, 304, { ETag: etag, 'Cache-Control': 'private, no-cache' })
    }
    return reply(chat, 200, { ETag: etag, 'Cache-Control': 'private, no-cache' })
  }
  if (path === '/api/threads/manager/chat' && request.method === 'POST') {
    if (request.headers.get('Origin') !== url.origin || !isJsonContentType(request)) {
      return reply({ error: 'Invalid origin' }, 403)
    }
    const data = await request.json().catch(() => null)
    const body = typeof data?.body === 'string' ? data.body.trim() : ''
    if (!body || body.length > 4000) {
      return reply({ error: 'Message must be 1 to 4000 characters' }, 400)
    }
    const id = 'm_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20)
    const now = Math.floor(Date.now() / 1000)
    const contextJson = data?.context && typeof data.context === 'object' ? JSON.stringify(data.context).slice(0, 4000) : null
    await db
      .prepare(
        'insert into manager_messages(id, role, body, status, context_json, created_at) values(?, ?, ?, ?, ?, ?)',
      )
      .bind(id, 'user', body, 'pending', contextJson, now)
      .run()
    const chat = await readManagerChat(db)
    return reply({ ok: true, id, ...chat })
  }
  if (path === '/api/threads/quality' && request.method === 'GET') {
    const stamps = await readQualityStamps(db)
    const etag = `W/"q-${fnv1aHex(JSON.stringify(Object.entries(stamps).sort()))}"`
    if (etagMatches(request, etag)) {
      return reply(null, 304, { ETag: etag, 'Cache-Control': 'private, no-cache' })
    }
    return reply({ stamps }, 200, { ETag: etag, 'Cache-Control': 'private, no-cache' })
  }
  if (path === '/api/threads/quality' && request.method === 'POST') {
    if (request.headers.get('Origin') !== url.origin || !isJsonContentType(request)) {
      return reply({ error: 'Invalid origin' }, 403)
    }
    const data = await request.json().catch(() => null)
    const id = typeof data?.id === 'string' ? data.id.trim() : ''
    const rating = typeof data?.rating === 'string' ? data.rating.trim() : null
    if (!id || id.length > 128 || rating === null || !VALID_QUALITY_RATINGS.has(rating)) {
      return reply({ error: 'Invalid quality rating' }, 400)
    }
    if (rating) {
      await db
        .prepare('insert or replace into quality_stamps(id, rating, at) values(?, ?, unixepoch())')
        .bind(id, rating)
        .run()
    } else {
      await db.prepare('delete from quality_stamps where id=?').bind(id).run()
    }
    return reply({ ok: true, stamps: await readQualityStamps(db) })
  }
  if (path === '/api/threads/review/batch' && request.method === 'POST') {
    if (request.headers.get('Origin') !== url.origin || !isJsonContentType(request)) {
      return reply({ error: 'Invalid origin' }, 403)
    }
    const data = await request.json().catch(() => null)
    const rawIds = Array.isArray(data?.ids) ? data.ids : []
    const seen = typeof data?.seen === 'boolean' ? data.seen : true
    const ids = [...new Set(rawIds.filter((id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)))].slice(0, 200)
    if (!ids.length) {
      return reply({ error: 'No valid review ids' }, 400)
    }
    const stmt = seen
      ? 'insert or replace into seen(id,at) values(?,unixepoch())'
      : 'delete from seen where id=?'
    await db.batch(ids.map((id) => db.prepare(stmt).bind(id)))
    return reply({ ok: true, count: ids.length, ids, seen })
  }
  if (path === '/api/threads/review' && request.method === 'POST') {
    if (request.headers.get('Origin') !== url.origin || !isJsonContentType(request)) {
      return reply({ error: 'Invalid origin' }, 403)
    }
    const data = await request.json().catch(() => null)
    if (!data || !/^[a-f0-9]{24}$/.test(data.id) || typeof data.seen !== 'boolean') {
      return reply({ error: 'Invalid review' }, 400)
    }
    await db
      .prepare(data.seen ? 'insert or replace into seen(id,at) values(?,unixepoch())' : 'delete from seen where id=?')
      .bind(data.id)
      .run()
    return reply({ ok: true })
  }
  if (path === '/api/threads/batch' && request.method === 'GET') {
    const rawDays = (url.searchParams.get('days') || '')
      .split(',')
      .map((s) => s.trim())
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    const uniqueDays = [...new Set(rawDays)].slice(0, 14)
    if (!uniqueDays.length) return reply({ docs: {} }, 200, { 'Cache-Control': 'private, no-cache' })
    const placeholders = uniqueDays.map(() => '?').join(',')
    const meta = await db
      .prepare(`select day, updated from days where day in (${placeholders})`)
      .bind(...uniqueDays)
      .all()
    const metaSig = (meta?.results || [])
      .map((r) => `${r.day}:${r.updated || 0}`)
      .sort()
      .join('|')
    const etag = `W/"b-${fnv1aHex(metaSig)}"`
    if (etagMatches(request, etag)) {
      return reply(null, 304, { ETag: etag, 'Cache-Control': 'private, no-cache' })
    }
    const rows = await db
      .prepare(`select day, updated, data from days where day in (${placeholders})`)
      .bind(...uniqueDays)
      .all()
    const docs = {}
    for (const r of rows?.results || []) {
      if (r?.day && r?.data) {
        try {
          docs[r.day] = { ...JSON.parse(r.data), updated: r.updated }
        } catch {}
      }
    }
    return reply({ docs }, 200, { ETag: etag, 'Cache-Control': 'private, no-cache' })
  }
  if (path !== '/api/threads' || request.method !== 'GET') return reply({ error: 'Not found' }, 404)
  const [days, seen] = await db.batch([
    db.prepare('select day,updated from days order by day desc limit 366'),
    db.prepare('select id from seen where at>unixepoch()-86400*366'),
  ])
  const dayList = days.results || []
  const day = url.searchParams.get('day') || dayList[0]?.day
  const dayRow = day ? dayList.find((x) => x.day === day) : null
  if (!day || !dayRow) return reply({ error: 'No activity for that day' }, 404)
  const seenIds = (seen.results || []).map((r) => r.id)
  const seenSig = fnv1aHex(seenIds.slice().sort().join(','))
  const topRow = dayList[0]
  const etag = `W/"t-${day}-${dayRow.updated || 0}-${dayList.length}-${topRow?.day || ''}:${topRow?.updated || 0}-${seenIds.length}-${seenSig}"`
  if (etagMatches(request, etag)) {
    return reply(null, 304, { ETag: etag, 'Cache-Control': 'private, no-cache' })
  }
  const record = await db.prepare('select data from days where day=?').bind(day).first()
  const snapshot = JSON.parse(record.data)
  const dayUpdated = Object.fromEntries(dayList.map((r) => [r.day, r.updated || 0]))
  return reply(
    { ...snapshot, updated: dayRow.updated || snapshot.updated || 0, days: dayList.map((r) => r.day), dayUpdated, seen: seenIds },
    200,
    { ETag: etag, 'Cache-Control': 'private, no-cache' },
  )
}
