import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compare, comparePeriod, group, searchHref } from '../web/impact.mjs'
import { threadwatch } from '../deploy/board-api.mjs'
test('Equal counts share a place, even-sized groups use midpoint, cutoff is nearest rank', () => {
  assert.deepEqual(compare(10, [5, 10, 10, 12]), {
    value: 10,
    n: 4,
    rank: 2,
    ahead: 1,
    tied: 2,
    below: 1,
    median: 10,
    best: 12,
    top: 10,
  })
  assert.equal(compare(0, [0, 0, 0, 1]).rank, 2)
  assert.equal(compare(17, [1, 2, 5, 7]).median, 3.5)
  assert.equal(compare(1, []), null)
})
test('The harder comparison uses the prior period, only the owner adds private data', () => {
  const p = (x, y) => ({ origins: [['a', x]], public: [{ pr: y }], all: [{ pr: 1234 }] })
  const data = { peers: [p(27, 200), p(28, 1)], owner: { public: [{ pr: 3 }], all: [{ pr: 300 }] } }
  assert.equal(group(data, true).length, 1)
  assert.equal(comparePeriod(data, 0, false, false, 'pr').rank, 2)
  assert.equal(comparePeriod(data, 0, true, false, 'pr').rank, 1)
  assert.equal(comparePeriod(data, 0, false, true, 'pr').ahead, 0)
  assert.equal(comparePeriod(data, 0, false, true, 'pr').best, 200)
})
test('Review searches exclude authored work and default to public', () => {
  const q = new URL(searchHref('person', { start: '2026-02-01', end: '2026-02-28' }, true)).searchParams.get(
    'q',
  )
  assert.equal(q, 'is:pr is:merged is:public reviewed-by:person -author:person merged:2026-02-01..2026-02-28')
})
test('A review snapshot is read separately from live work, unavailable and writes handled', async () => {
  const url = 'https://board.example/api/threads/impact'
  let row = { data: '{"schema":1}' }
  const db = {
    prepare(q) {
      assert.equal(q, 'select data from impact_reviews order by end_day desc limit 1')
      return {
        async first() {
          return row
        },
      }
    },
  }
  const reply = (doc, status = 200) => ({ doc, status })
  assert.deepEqual((await threadwatch(new Request(url), db, reply)).doc, { schema: 1 })
  row = null
  assert.equal((await threadwatch(new Request(url), db, reply)).status, 404)
  assert.equal((await threadwatch(new Request(url, { method: 'POST' }), db, reply)).status, 404)
})
