import { test } from 'node:test'
import assert from 'node:assert/strict'
import { unpack, trend, move, shift, csv } from '../web/trends.mjs'
test('Month rollover, leap day, gaps and an incomplete period', () => {
  assert.equal(move('2024-03-01', -1), '2024-02-29')
  assert.equal(shift('2025-01', -1), '2024-12')
  const rows = [
    { day: '2026-01-02', github: 23 },
    { day: '2026-02-01', github: 29 },
    { day: '2026-02-28', github: 12 },
    { day: '2026-04-01', github: 99 },
  ]
  const { peak, top, series, rise } = trend(rows, '2026-04-02', 'github', '2026')
  assert.equal(peak.amount, 99)
  assert.equal(top.high, '2026-04-01')
  assert.equal(rise.delta, 18)
  assert.equal(series[2].amount, 0)
  assert.equal(series[1].high, '2026-02-01')
  assert.equal(peak.partial, true)
})
test('One date can have multiple sources, a missing commit and zero XP', () => {
  const archive = {
    columns: ['active', 'sent', 'texts', 'commits', 'local', 'xp'],
    rows: [['2025-05-02', 1, 1, 3, 0, 0, 0]],
  }
  const [r] = unpack(archive)
  assert.equal(r.noCommit, 1)
  assert.equal(r.communication, 4)
  assert.equal(csv(archive), 'date,active,sent,texts,commits,local,xp\r\n2025-05-02,1,1,3,0,0,0\r\n')
})
