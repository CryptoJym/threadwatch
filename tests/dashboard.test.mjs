import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import sync from '../deploy/sync.mjs'
import worker from '../deploy/worker.mjs'
import { threadwatch } from '../deploy/board-api.mjs'
import { totals, visible, reviews, series, resolveReviewNav } from '../web/model.mjs'

const sample = {
  id: 'thread',
  hosts: ['Laptop'],
  personal: true,
  title: 'Trip plan',
  company: 'Personal',
  project: 'Travel',
  agent: 'Codex',
  tasks: [
    { done: 1, name: 'Book motel', steps: [{ name: 'Confirm', done: 1 }] },
    { name: 'Drive', done: 0, steps: [] },
  ],
  replies: 6,
  asks: [1, 2],
  status: 'done',
  review: 'a',
}

function b64url(input) {
  const buf = typeof input === 'string' ? Buffer.from(input) : Buffer.from(input)
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function makeRsaAccessFixture() {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )
  const pubJwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'test-kid-1', use: 'sig', alg: 'RS256' }
  const signJwt = async (payload, header = { alg: 'RS256', kid: 'test-kid-1', typ: 'JWT' }) => {
    const body = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(body))
    return `${body}.${b64url(new Uint8Array(sig))}`
  }
  return { jwksJson: JSON.stringify({ keys: [pubJwk] }), signJwt }
}

test('Counts only input and confirmed work toward XP', () => {
  const s = totals([sample, { ...sample, id: 'two', tasks: [], asks: [] }])
  assert.deepEqual([s.threads, s.direct, s.asks, s.done, s.steps, s.xp, s.progress], [2, 1, 2, 1, 1, 15, 67])
  assert.equal(
    series(s.prompts, false).data.reduce((n, v) => n + v, 0),
    2,
  )
})

test('Search nested tasks and combine scope and host filters', () => {
  assert.equal(
    visible([sample], { scope: 'Personal', search: 'confirm', agent: 'Codex', host: 'Laptop' }).length,
    1,
  )
  assert.equal(visible([sample], { host: 'Workstation' }).length, 0)
  assert.equal(visible([sample], { scope: 'Company' }).length, 0)
})

test('A new outcome on a reviewed thread surfaces again', () => {
  assert.equal(reviews([sample], ['a'], false).length, 0)
  assert.equal(reviews([{ ...sample, review: 'b' }], ['a'], false).length, 1)
  assert.equal(reviews([{ ...sample, status: 'working' }], [], false).length, 0)
})

test('resolveReviewNav steps across review queue, wraps cleanly, and handles last/reviewed items', () => {
  const q = [
    { id: 't1', day: '2026-12-15', review: 'r1' },
    { id: 't2', day: '2026-12-15', review: 'r2' },
    { id: 't3', day: '2026-12-14', review: 'r3' },
  ]
  const first = resolveReviewNav(q, q[0], 0)
  assert.equal(first.inQueue, true)
  assert.equal(first.position, 1)
  assert.equal(first.total, 3)
  assert.equal(first.next.id, 't2')
  assert.equal(first.prev.id, 't3')
  assert.equal(first.afterApproveIndex, 0)

  const last = resolveReviewNav(q, q[2], 2)
  assert.equal(last.position, 3)
  assert.equal(last.next.id, 't1')
  assert.equal(last.prev.id, 't2')
  assert.equal(last.afterApproveIndex, 0)

  const only = resolveReviewNav([q[0]], q[0], 0)
  assert.equal(only.inQueue, true)
  assert.equal(only.next, null)
  assert.equal(only.prev, null)

  // Already reviewed item removed from queue still points Next to remaining item at fallbackIndex
  const afterRemove = resolveReviewNav([q[1], q[2]], q[0], 0)
  assert.equal(afterRemove.inQueue, false)
  assert.equal(afterRemove.total, 2)
  assert.equal(afterRemove.next.id, 't2')
})

test('Only valid recent signed uploads within byte limit can change a daily snapshot', async () => {
  const secret = 'test-key',
    raw = JSON.stringify({ day: '2026-12-13', threads: [] }),
    now = Math.floor(Date.now() / 1000)
  let writes = 0,
    storedAt = 0,
    stored = null
  const env = {
    SYNC_KEY: secret,
    THREADS: {
      prepare(sql) {
        return { bind: (...args) => ({ sql, args }) }
      },
      async batch([write, read]) {
        assert.match(write.sql, /^insert into days/i)
        assert.match(read.sql, /^select data from days/i)
        const [day, at, payload] = write.args
        assert.deepEqual(read.args, [day])
        if (at >= storedAt) {
          storedAt = at
          stored = payload
          writes++
        }
        return [{}, { results: [{ data: stored }] }]
      },
    },
  }
  const url = 'https://sync.example/publish'
  const put = (at, body = raw) =>
    sync.fetch(
      new Request(url, {
        method: 'POST',
        body,
        headers: {
          'X-Time': String(at),
          'X-Signature': createHmac('sha256', secret)
            .update(at + '.' + body)
            .digest('hex'),
        },
      }),
      env,
    )
  assert.equal((await sync.fetch(new Request(url), env)).status, 404)
  assert.equal((await put(now - 150)).status, 404)
  // Tampered body after signing fails HMAC
  assert.equal(
    (
      await sync.fetch(
        new Request(url, {
          method: 'POST',
          body: raw + ' ',
          headers: {
            'X-Time': String(now),
            'X-Signature': createHmac('sha256', secret)
              .update(now + '.' + raw)
              .digest('hex'),
          },
        }),
        env,
      )
    ).status,
    404,
  )
  // Chunked/omitted Content-Length oversize payload (>1.8MB) must be rejected
  const huge = JSON.stringify({ day: '2026-12-13', threads: [], pad: 'x'.repeat(1850000) })
  assert.equal((await put(now, huge)).status, 404)
  // Malformed JSON with valid HMAC returns 400 cleanly instead of uncaught SyntaxError
  assert.equal((await put(now, '{bad-json')).status, 400)

  const received = await put(now)
  assert.equal(received.status, 204)
  assert.equal(received.headers.get('X-Threadwatch-SHA256'), createHash('sha256').update(raw).digest('hex'))
  stored = '{"newer":true}'
  assert.equal((await put(now - 1)).status, 409)
  assert.equal(writes, 1)
})

test('Review endpoint checks browser origin, exact JSON media type, and handles undo', async () => {
  const url = 'https://board.example/api/threads/review',
    id = 'b'.repeat(24),
    calls = []
  const db = {
    prepare(sql) {
      return {
        bind(value) {
          return {
            run() {
              calls.push([sql, value])
            },
          }
        },
      }
    },
  }
  const request = (origin, seen, contentType = 'application/json') =>
    threadwatch(
      new Request(url, {
        method: 'POST',
        headers: { origin, 'content-type': contentType },
        body: JSON.stringify({ id, seen }),
      }),
      db,
      (r, s = 200) => s,
    )
  assert.equal(await request('https://other.example', true), 403)
  assert.equal(await request('https://board.example', true, 'application/json-evil'), 403)
  assert.equal(await request('https://board.example', true, 'application/json; charset=utf-8'), 200)
  assert.equal(await request('https://board.example', false), 200)
  assert.equal(calls.length, 2)
  assert.match(calls[1][0], /^delete from seen/)
})

test('Quality stamp endpoint enforces origin/JSON, persists ratings, and clears cleanly', async () => {
  const url = 'https://board.example/api/threads/quality'
  const store = new Map()
  const db = {
    prepare(sql) {
      return {
        async all() {
          return { results: [...store.entries()].map(([id, rating]) => ({ id, rating })) }
        },
        bind(...args) {
          return {
            async run() {
              if (/^insert or replace into quality_stamps/i.test(sql)) {
                store.set(args[0], args[1])
              } else if (/^delete from quality_stamps/i.test(sql)) {
                store.delete(args[0])
              }
            },
          }
        },
      }
    },
  }
  const reply = (body, status = 200) => ({ status, body })
  const post = (origin, body, contentType = 'application/json') =>
    threadwatch(
      new Request(url, {
        method: 'POST',
        headers: { origin, 'content-type': contentType },
        body: JSON.stringify(body),
      }),
      db,
      reply,
    )

  assert.equal((await threadwatch(new Request(url), db, reply)).body.stamps && Object.keys((await threadwatch(new Request(url), db, reply)).body.stamps).length, 0)
  assert.equal((await post('https://evil.example', { id: 't1', rating: 'craft' })).status, 403)
  assert.equal((await post('https://board.example', { id: 't1', rating: 'craft' }, 'text/plain')).status, 403)
  assert.equal((await post('https://board.example', { id: 't1', rating: 'bogus' })).status, 400)
  const saved = await post('https://board.example', { id: 't1', rating: 'craft' })
  assert.equal(saved.status, 200)
  assert.deepEqual(saved.body, { ok: true, stamps: { t1: 'craft' } })
  const fetched = await threadwatch(new Request(url), db, reply)
  assert.deepEqual(fetched.body, { stamps: { t1: 'craft' } })
  const cleared = await post('https://board.example', { id: 't1', rating: '' })
  assert.equal(cleared.status, 200)
  assert.deepEqual(cleared.body, { ok: true, stamps: {} })
})

test('Manager direct chat endpoints persist pending messages and HMAC sync delivers inbox & replies', async () => {
  const rows = []
  const db = {
    prepare(sql) {
      return {
        async all() {
          if (/where role='user' and status='pending'/i.test(sql)) {
            return { results: rows.filter((r) => r.role === 'user' && r.status === 'pending') }
          }
          return { results: [...rows].reverse() }
        },
        bind(...args) {
          return {
            sql,
            args,
            async run() {
              if (/^insert into manager_messages/i.test(sql)) {
                if (args.length === 6) {
                  rows.push({
                    id: args[0],
                    role: args[1],
                    body: args[2],
                    status: args[3],
                    context_json: args[4],
                    created_at: args[5],
                  })
                } else {
                  rows.push({
                    id: args[0],
                    role: args[1],
                    body: args[2],
                    status: args[3],
                    reply_to: args[4],
                    memory_refs_json: args[5],
                    model: args[6],
                    effort: args[7],
                    created_at: args[8],
                    answered_at: args[9],
                  })
                }
              } else if (/^update manager_messages/i.test(sql)) {
                const target = rows.find((r) => r.id === args[2])
                if (target) {
                  target.status = args[0]
                  target.answered_at = args[1]
                }
              }
            },
          }
        },
      }
    },
    async batch(stmts) {
      for (const s of stmts) await s.run()
      return stmts.map(() => ({}))
    },
  }
  const reply = (body, status = 200) => ({ status, body })
  const url = 'https://board.example/api/threads/manager/chat'
  const posted = await threadwatch(
    new Request(url, {
      method: 'POST',
      headers: { origin: 'https://board.example', 'content-type': 'application/json' },
      body: JSON.stringify({ body: 'How do I automate this friction?', context: { title: 'Test' } }),
    }),
    db,
    reply,
  )
  assert.equal(posted.status, 200)
  assert.equal(posted.body.pendingCount, 1)

  const secret = 'sync-secret'
  const now = Math.floor(Date.now() / 1000)
  const sign = (payload) => createHmac('sha256', secret).update(now + '.' + payload).digest('hex')
  const inboxRes = await sync.fetch(
    new Request('https://sync.example/manager/inbox', {
      method: 'GET',
      headers: { 'X-Time': String(now), 'X-Signature': sign('GET:/manager/inbox') },
    }),
    { SYNC_KEY: secret, THREADS: db },
  )
  assert.equal(inboxRes.status, 200)
  const inbox = await inboxRes.json()
  assert.equal(inbox.messages.length, 1)

  const replyBody = JSON.stringify({
    replyTo: inbox.messages[0].id,
    body: 'Turn the recurring check into a preflight hook.',
    memoryRefs: ['Prefers autonomous verification'],
    model: 'gemini-4-neon',
    effort: 'xhigh',
  })
  const replyRes = await sync.fetch(
    new Request('https://sync.example/manager/reply', {
      method: 'POST',
      body: replyBody,
      headers: { 'X-Time': String(now), 'X-Signature': sign(replyBody) },
    }),
    { SYNC_KEY: secret, THREADS: db },
  )
  assert.equal(replyRes.status, 200)

  const finalChat = await threadwatch(new Request(url), db, reply)
  assert.equal(finalChat.body.pendingCount, 0)
  assert.equal(finalChat.body.messages.length, 2)
  assert.equal(finalChat.body.messages[1].role, 'assistant')
})

test('Worker enforces cryptographic Access JWT, fail-closed allowlist, single-tenant guard, and explicit local dev', async () => {
  const { jwksJson, signJwt } = await makeRsaAccessFixture()
  const nowSec = Math.floor(Date.now() / 1000)
  const dayJson = JSON.stringify({ day: '2026-12-13', threads: [{ title: 'DEVON_PRIVATE_CANARY_TASK_7308' }] })
  const db = {
    prepare() {
      return {
        bind() {
          return { async first() { return { data: dayJson } } }
        },
      }
    },
    async batch() {
      return [{ results: [{ day: '2026-12-13', updated: nowSec }] }, { results: [] }]
    },
  }
  const baseEnv = {
    THREADS: db,
    ALLOWED_EMAILS: 'devon@example.test',
    CF_ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
    CF_ACCESS_AUD: 'aud-test-123',
    CF_ACCESS_JWKS_JSON: jwksJson,
  }
  const validJwt = await signJwt({
    aud: ['aud-test-123'],
    iss: 'https://team.cloudflareaccess.com',
    email: 'devon@example.test',
    exp: nowSec + 300,
    nbf: nowSec - 10,
  })
  const expiredJwt = await signJwt({
    aud: ['aud-test-123'],
    iss: 'https://team.cloudflareaccess.com',
    email: 'devon@example.test',
    exp: nowSec - 60,
  })
  const noneJwt = `${b64url(JSON.stringify({ alg: 'none', kid: 'test-kid-1' }))}.${b64url(
    JSON.stringify({ aud: ['aud-test-123'], iss: 'https://team.cloudflareaccess.com', email: 'devon@example.test', exp: nowSec + 300 }),
  )}.sig`

  // A3.1: Empty ALLOWED_EMAILS fails closed even with valid JWT
  assert.equal(
    (
      await worker.fetch(
        new Request('https://board.example/api/threads', { headers: { 'Cf-Access-Jwt-Assertion': validJwt } }),
        { ...baseEnv, ALLOWED_EMAILS: '' },
      )
    ).status,
    403,
  )
  // A1/A2 single-tenant guardrail: >1 email refused unless explicitly opted in
  assert.equal(
    (
      await worker.fetch(
        new Request('https://board.example/api/threads', { headers: { 'Cf-Access-Jwt-Assertion': validJwt } }),
        { ...baseEnv, ALLOWED_EMAILS: 'devon@example.test,aria@example.test' },
      )
    ).status,
    403,
  )
  // A3.3: Forged / alg:none / expired / mismatched email header JWTs all rejected
  for (const [jwt, emailHeader] of [
    ['not-a-jwt', 'devon@example.test'],
    [noneJwt, 'devon@example.test'],
    [expiredJwt, 'devon@example.test'],
    [validJwt, 'aria@example.test'],
  ]) {
    assert.equal(
      (
        await worker.fetch(
          new Request('https://board.example/api/threads', {
            headers: {
              'Cf-Access-Jwt-Assertion': jwt,
              'Cf-Access-Authenticated-User-Email': emailHeader,
            },
          }),
          baseEnv,
        )
      ).status,
      403,
    )
  }
  // A3.4: localhost without ALLOW_LOCAL_DEV=1 fails closed; with ALLOW_LOCAL_DEV=1 succeeds
  assert.equal((await worker.fetch(new Request('http://127.0.0.1/api/threads'), baseEnv)).status, 403)
  assert.equal(
    (await worker.fetch(new Request('http://127.0.0.1/api/threads'), { ...baseEnv, ALLOW_LOCAL_DEV: '1' })).status,
    200,
  )
  // Valid RS256 JWT + allowlisted single email succeeds and `/` redirect has security headers
  const okRes = await worker.fetch(
    new Request('https://board.example/api/threads', {
      headers: { 'Cf-Access-Jwt-Assertion': validJwt, 'Cf-Access-Authenticated-User-Email': 'devon@example.test' },
    }),
    baseEnv,
  )
  assert.equal(okRes.status, 200)
  const redir = await worker.fetch(
    new Request('https://board.example/', { headers: { 'Cf-Access-Jwt-Assertion': validJwt } }),
    baseEnv,
  )
  assert.equal(redir.status, 302)
  assert.equal(redir.headers.get('X-Content-Type-Options'), 'nosniff')
  assert.equal(redir.headers.get('Cache-Control'), 'no-store')
})

test('Board API supports ETag 304 Not Modified without reading heavy day JSON and batches prior days', async () => {
  let dataReads = 0
  const rows = new Map([
    ['2026-12-15', { day: '2026-12-15', updated: 1700001000, data: JSON.stringify({ day: '2026-12-15', threads: [] }) }],
    ['2026-12-14', { day: '2026-12-14', updated: 1700000500, data: JSON.stringify({ day: '2026-12-14', threads: [] }) }],
    ['2026-12-13', { day: '2026-12-13', updated: 1700000100, data: JSON.stringify({ day: '2026-12-13', threads: [] }) }],
  ])
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              dataReads += 1
              const row = rows.get(args[0])
              return row ? { data: row.data } : null
            },
            async all() {
              if (/select day, updated, data/i.test(sql)) {
                return { results: args.map((d) => rows.get(d)).filter(Boolean) }
              }
              return { results: args.map((d) => rows.get(d)).filter(Boolean).map(({ day, updated }) => ({ day, updated })) }
            },
          }
        },
      }
    },
    async batch() {
      return [
        { results: [...rows.values()].map(({ day, updated }) => ({ day, updated })) },
        { results: [{ id: 'aaaaaaaaaaaaaaaaaaaaaaaa' }] },
      ]
    },
  }
  const reply = (body, status = 200, extra = {}) => ({ status, body, headers: extra })

  const first = await threadwatch(new Request('https://board.example/api/threads'), db, reply)
  assert.equal(first.status, 200)
  assert.ok(first.headers.ETag)
  assert.equal(first.body.dayUpdated['2026-12-14'], 1700000500)
  assert.equal(dataReads, 1)

  const cached = await threadwatch(
    new Request('https://board.example/api/threads', { headers: { 'If-None-Match': first.headers.ETag } }),
    db,
    reply,
  )
  assert.equal(cached.status, 304)
  assert.equal(cached.body, null)
  assert.equal(dataReads, 1, '304 must skip reading the heavy days.data column')

  const batch1 = await threadwatch(new Request('https://board.example/api/threads/batch?days=2026-12-14,2026-12-13'), db, reply)
  assert.equal(batch1.status, 200)
  assert.deepEqual(Object.keys(batch1.body.docs).sort(), ['2026-12-13', '2026-12-14'])
  assert.ok(batch1.headers.ETag)

  const batch304 = await threadwatch(
    new Request('https://board.example/api/threads/batch?days=2026-12-14,2026-12-13', {
      headers: { 'If-None-Match': batch1.headers.ETag },
    }),
    db,
    reply,
  )
  assert.equal(batch304.status, 304)
})

test('Batch review endpoint enforces origin/JSON, validates 24-hex ids, and sweeps cleanly in one batch', async () => {
  const url = 'https://board.example/api/threads/review/batch'
  const ops = []
  const db = {
    prepare(sql) {
      return {
        bind(id) {
          return { sql, id }
        },
      }
    },
    async batch(stmts) {
      ops.push(...stmts)
      return stmts.map(() => ({}))
    },
  }
  const reply = (body, status = 200) => ({ status, body })
  const post = (origin, body) =>
    threadwatch(
      new Request(url, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      db,
      reply,
    )
  assert.equal((await post('https://evil.example', { ids: ['a'.repeat(24)], seen: true })).status, 403)
  assert.equal((await post('https://board.example', { ids: ['bad-id'], seen: true })).status, 400)
  const ok = await post('https://board.example', { ids: ['a'.repeat(24), 'b'.repeat(24), 'a'.repeat(24)], seen: true })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.count, 2)
  assert.equal(ops.length, 2)
})
