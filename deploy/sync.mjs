// The collector can only publish derived daily records here. No read route.
const MAX_PAYLOAD_BYTES = 1800000

export default {
  async fetch(request, env) {
    const missing = () => new Response(null, { status: 404 })
    if (request.method !== 'POST' || !env.SYNC_KEY || new URL(request.url).pathname !== '/publish') return missing()
    const at = request.headers.get('X-Time')
    const mac = request.headers.get('X-Signature') || ''
    if (!/^\d{10}$/.test(at) || Math.abs(Date.now() / 1000 - Number(at)) > 120 || !/^[0-9a-f]{64}$/.test(mac)) {
      return missing()
    }
    const contentLengthHeader = request.headers.get('content-length')
    if (contentLengthHeader !== null && !(Number(contentLengthHeader) <= MAX_PAYLOAD_BYTES)) {
      return missing()
    }
    // Stream-bound body reads so chunked uploads exceeding MAX_PAYLOAD_BYTES fail without unbounded buffering.
    let rawBytes
    if (request.body && typeof request.body.getReader === 'function') {
      const reader = request.body.getReader()
      const chunks = []
      let total = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > MAX_PAYLOAD_BYTES) {
          await reader.cancel().catch(() => {})
          return missing()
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
      if (rawBytes.byteLength > MAX_PAYLOAD_BYTES) return missing()
    }
    const enc = new TextEncoder()
    const raw = new TextDecoder().decode(rawBytes)

    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(env.SYNC_KEY),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify'],
    )
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      Uint8Array.from(mac.match(/../g), (x) => parseInt(x, 16)),
      enc.encode(at + '.' + raw),
    )
    if (!valid) return missing()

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
    const hash = await crypto.subtle.digest('SHA-256', enc.encode(stored.results[0].data))
    const hex = Array.from(new Uint8Array(hash), (x) => x.toString(16).padStart(2, '0')).join('')
    return new Response(null, { status: 204, headers: { 'X-Threadwatch-SHA256': hex } })
  },
}
