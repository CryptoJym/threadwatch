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

export async function threadwatch(request, db, reply) {
  const url = new URL(request.url)
  const path = url.pathname
  if (path === '/api/threads/impact' && request.method === 'GET') {
    const result = await db.prepare('select data from impact_reviews order by end_day desc limit 1').first()
    return result ? reply(JSON.parse(result.data)) : reply({ error: 'No completed review' }, 404)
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
