import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import sync from '../deploy/sync.mjs'
import { threadwatch } from '../deploy/board-api.mjs'
import { totals, visible, reviews, series } from '../web/model.mjs'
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
test('Only valid recent signed uploads can change a daily snapshot', async () => {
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
            .update(at + '.' + raw)
            .digest('hex'),
        },
      }),
      env,
    )
  assert.equal((await sync.fetch(new Request(url), env)).status, 404)
  assert.equal((await put(now - 150)).status, 404)
  assert.equal((await put(now, raw + ' ')).status, 404)
  const received = await put(now)
  assert.equal(received.status, 204)
  assert.equal(received.headers.get('X-Threadwatch-SHA256'), createHash('sha256').update(raw).digest('hex'))
  stored = '{"newer":true}'
  assert.equal((await put(now - 1)).status, 409)
  assert.equal(writes, 1)
})
test('Review endpoint checks browser origin and handles undo', async () => {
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
  const request = (origin, seen) =>
    threadwatch(
      new Request(url, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ id, seen }),
      }),
      db,
      (r, s = 200) => s,
    )
  assert.equal(await request('https://other.example', true), 403)
  assert.equal(await request('https://board.example', true), 200)
  assert.equal(await request('https://board.example', false), 200)
  assert.equal(calls.length, 2)
  assert.match(calls[1][0], /^delete from seen/)
})
