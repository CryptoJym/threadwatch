import test from 'node:test'
import assert from 'node:assert/strict'
import { buildTrajectorySeries } from '../web/trajectory-model.mjs'

const COLS = ['asks', 'tasks', 'steps', 'xp', 'commits', 'merged']

function makeDoc(rows, liveThreads = null, day = '2026-06-14') {
  return {
    day,
    threads: liveThreads || [],
    history: {
      columns: COLS,
      rows,
    },
  }
}

test('buildTrajectorySeries computes compounding autonomy trend and 7d rolling average', () => {
  const rows = [
    ['2026-06-01', 100, 30, 20, 400, 4, 1],
    ['2026-06-02', 90, 35, 30, 460, 5, 1],
    ['2026-06-03', 80, 40, 20, 510, 6, 2],
    ['2026-06-04', 75, 48, 30, 620, 7, 2],
    ['2026-06-05', 60, 55, 40, 750, 9, 2],
    ['2026-06-06', 50, 65, 50, 880, 12, 3],
    ['2026-06-07', 45, 70, 50, 940, 14, 3],
  ]
  const res = buildTrajectorySeries(makeDoc(rows, null, '2026-06-08'), { metric: 'autonomy', span: 14 })
  assert.equal(res.points.length, 7)
  assert.equal(res.verdict, 'compounding')
  assert.ok(res.deltaPct > 50, `expected >50% autonomy compounding, got ${res.deltaPct}`)
  assert.equal(res.peak.day, '2026-06-07')
  assert.ok(res.latest > res.priorAvg)
  assert.ok(res.points[6].ma7 > res.points[0].ma7)
})

test('buildTrajectorySeries flags sudden regression dips below 7d rolling trendline', () => {
  const rows = [
    ['2026-06-01', 40, 40, 20, 500, 5, 1],
    ['2026-06-02', 40, 42, 20, 520, 5, 1],
    ['2026-06-03', 40, 45, 20, 550, 5, 1],
    ['2026-06-04', 40, 44, 20, 540, 5, 1],
    ['2026-06-05', 40, 12, 0, 160, 1, 0], // sharp regression dip!
    ['2026-06-06', 40, 46, 20, 560, 6, 1],
  ]
  const res = buildTrajectorySeries(makeDoc(rows, null, '2026-06-07'), { metric: 'tasks', span: 14 })
  assert.ok(res.dips.some((d) => d.day === '2026-06-05'), 'expected 2026-06-05 dip to be flagged')
})

test('buildTrajectorySeries inverts asks metric so fewer interjections = compounding', () => {
  const rows = [
    ['2026-06-01', 120, 30, 10, 400, 3, 0],
    ['2026-06-02', 110, 32, 10, 420, 3, 0],
    ['2026-06-03', 95, 35, 10, 450, 4, 1],
    ['2026-06-04', 60, 38, 10, 480, 5, 1],
    ['2026-06-05', 45, 42, 10, 510, 6, 1],
    ['2026-06-06', 40, 45, 10, 540, 7, 1],
  ]
  const res = buildTrajectorySeries(makeDoc(rows, null, '2026-06-07'), { metric: 'asks', span: 14 })
  assert.equal(res.verdict, 'compounding')
  assert.ok(res.deltaPct < -30)
  assert.equal(res.peak.day, '2026-06-06') // lowest asks = best peak
})

test('buildTrajectorySeries overlays live today threads and skips empty docs safely', () => {
  const empty = buildTrajectorySeries(null)
  assert.equal(empty.points.length, 0)
  assert.equal(empty.verdict, 'steady')

  const liveThreads = [
    {
      id: 't1',
      asks: [100, 200],
      tasks: [
        { name: 'Ship feature', done: 300, steps: [{ name: 'Test', done: 250 }] },
        { name: 'Deploy live', done: 400, steps: [] },
      ],
    },
  ]
  const doc = makeDoc(
    [
      ['2026-06-12', 20, 10, 5, 125, 2, 0],
      ['2026-06-13', 20, 12, 6, 150, 3, 1],
    ],
    liveThreads,
    '2026-06-14',
  )
  const res = buildTrajectorySeries(doc, { metric: 'tasks', span: 7 })
  assert.equal(res.points[res.points.length - 1].day, '2026-06-14')
  assert.equal(res.points[res.points.length - 1].tasks, 2)
  assert.equal(res.points[res.points.length - 1].asks, 2)
})
