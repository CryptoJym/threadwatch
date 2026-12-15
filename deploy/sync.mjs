// The collector can only publish derived daily records and exchange HMAC-signed manager dialogue here.
const MAX_PAYLOAD_BYTES = 1800000

async function verifyHmac(secret, at, mac, payload) {
  if (!/^\d{10}$/.test(at) || Math.abs(Date.now() / 1000 - Number(at)) > 120 || !/^[0-9a-f]{64}$/.test(mac)) {
    return false
  }
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  )
  return crypto.subtle.verify(
    'HMAC',
    key,
    Uint8Array.from(mac.match(/../g), (x) => parseInt(x, 16)),
    enc.encode(at + '.' + payload),
  )
}

async function readBoundedText(request, maxBytes) {
  const contentLengthHeader = request.headers.get('content-length')
  if (contentLengthHeader !== null && !(Number(contentLengthHeader) <= maxBytes)) {
    return null
  }
  let rawBytes
  if (request.body && typeof request.body.getReader === 'function') {
    const reader = request.body.getReader()
    const chunks = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
    rawBytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      rawBytes.set(chunk, offset)
      offset += chunk.byteLength
    }
  } else {
    rawBytes = new Uint8Array(await request.arrayBuffer())
    if (rawBytes.byteLength > maxBytes) return null
  }
  return new TextDecoder().decode(rawBytes)
}

export default {
  async fetch(request, env) {
    const missing = () => new Response(null, { status: 404 })
    if (!env.SYNC_KEY) return missing()
    const url = new URL(request.url)
    const path = url.pathname
    const at = request.headers.get('X-Time') || ''
    const mac = request.headers.get('X-Signature') || ''

    // Signed manager inbox poll for standing Neon xhigh daemon
    if (request.method === 'GET' && path === '/manager/inbox') {
      const valid = await verifyHmac(env.SYNC_KEY, at, mac, 'GET:/manager/inbox')
      if (!valid) return missing()
      const res = await env.THREADS.prepare(
        "select id, body, context_json, created_at from manager_messages where role='user' and status='pending' order by created_at asc limit 10",
      ).all()
      return new Response(JSON.stringify({ messages: res?.results || [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      })
    }

    // Signed manager reply write from standing Neon xhigh daemon
    if (request.method === 'POST' && path === '/manager/reply') {
      const raw = await readBoundedText(request, 262144)
      if (raw === null) return missing()
      if (!(await verifyHmac(env.SYNC_KEY, at, mac, raw))) return missing()
      let data
      try {
        data = JSON.parse(raw)
      } catch {
        return new Response(null, { status: 400 })
      }
      const replyTo = typeof data?.replyTo === 'string' ? data.replyTo.trim() : ''
      const body = typeof data?.body === 'string' ? data.body.trim() : ''
      const status = data?.status === 'error' ? 'error' : 'done'
      if (!replyTo || !body) return new Response(null, { status: 400 })
      const nowSec = Math.floor(Date.now() / 1000)
      const replyId = 'a_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20)
      const memJson = Array.isArray(data?.memoryRefs) ? JSON.stringify(data.memoryRefs.slice(0, 12)) : '[]'
      const model = typeof data?.model === 'string' ? data.model.slice(0, 64) : 'gemini-4-neon'
      const effort = typeof data?.effort === 'string' ? data.effort.slice(0, 32) : 'xhigh'
      await env.THREADS.batch([
        env.THREADS.prepare('update manager_messages set status=?, answered_at=? where id=?').bind(status, nowSec, replyTo),
        env.THREADS.prepare(
          'insert into manager_messages(id, role, body, status, reply_to, memory_refs_json, model, effort, created_at, answered_at) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ).bind(replyId, 'assistant', body.slice(0, 12000), status, replyTo, memJson, model, effort, nowSec, nowSec),
      ])
      return new Response(JSON.stringify({ ok: true, id: replyId }), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      })
    }

    if (request.method !== 'POST' || path !== '/publish') return missing()
    const raw = await readBoundedText(request, MAX_PAYLOAD_BYTES)
    if (raw === null) return missing()
    if (!(await verifyHmac(env.SYNC_KEY, at, mac, raw))) return missing()

    let data
    try {
      data = JSON.parse(raw)
    } catch {
      return new Response(null, { status: 400 })
    }
    if (!data || typeof data !== 'object' || !/^\d{4}-\d{2}-\d{2}$/.test(data.day) || !Array.isArray(data.threads)) {
      return new Response(null, { status: 400 })
    }

    const write = env.THREADS.prepare(
      'INSERT INTO days(day,updated,data) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET updated=excluded.updated,data=excluded.data WHERE excluded.updated>=days.updated',
    ).bind(data.day, Number(at), raw)
    // Read the same row served by the board. An older write can be a no-op.
    const read = env.THREADS.prepare('select data from days where day=?').bind(data.day)
    const [, stored] = await env.THREADS.batch([write, read])
    if (stored.results[0]?.data !== raw) return new Response(null, { status: 409 })
    const enc = new TextEncoder()
    const hash = await crypto.subtle.digest('SHA-256', enc.encode(stored.results[0].data))
    const hex = Array.from(new Uint8Array(hash), (x) => x.toString(16).padStart(2, '0')).join('')
    return new Response(null, { status: 204, headers: { 'X-Threadwatch-SHA256': hex } })
  },
}
