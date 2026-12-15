function isJsonContentType(request) {
  const ct = request.headers.get('Content-Type') || ''
  return ct.split(';')[0].trim().toLowerCase() === 'application/json'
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
    return reply(await readManagerChat(db))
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
    return reply({ stamps: await readQualityStamps(db) })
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
  if (path !== '/api/threads' || request.method !== 'GET') return reply({ error: 'Not found' }, 404)
  const [days, seen] = await db.batch([
    db.prepare('select day,updated from days order by day desc limit 366'),
    db.prepare('select id from seen where at>unixepoch()-86400*366'),
  ])
  const day = url.searchParams.get('day') || days.results[0]?.day
  if (!day || !days.results.some((x) => x.day === day)) return reply({ error: 'No activity for that day' }, 404)
  const record = await db.prepare('select data from days where day=?').bind(day).first()
  const snapshot = JSON.parse(record.data)
  return reply({ ...snapshot, days: days.results.map((r) => r.day), seen: seen.results.map((r) => r.id) })
}
