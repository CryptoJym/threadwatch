import test from 'node:test'
import assert from 'node:assert/strict'
import { PERIOD_OPTIONS, computeWindowComparison, shiftDayIso, resetCountdown } from '../web/windows.mjs'
import { setZone } from '../web/model.mjs'

test('computeWindowComparison handles Workday, rolling 24h, 3d, 7d, and 30d comparatives cleanly', () => {
  setZone('UTC')
  const anchorDay = '2026-12-14'
  // 14:00 UTC on 2026-12-14
  const nowSec = Math.floor(Date.parse('2026-12-14T14:00:00Z') / 1000)

  const mkThread = (id, agent, tsList, doneTasks = 1, personal = false) => ({
    id,
    agent,
    company: personal ? 'Personal' : 'Workspace',
    project: personal ? 'Errands' : 'Core Engine',
    personal,
    title: 'Thread ' + id,
    status: 'active',
    last: Math.max(...tsList),
    active: Math.max(...tsList),
    asks: tsList,
    replies: tsList.length,
    tasks: Array.from({ length: doneTasks }, (_, i) => ({
      name: 'Task ' + i,
      done: tsList[0],
      steps: [],
    })),
  })

  const todayDoc = {
    day: anchorDay,
    timezone: 'UTC',
    threads: [
      mkThread('t1', 'Codex', [nowSec - 7200, nowSec - 3600], 2),
      mkThread('t2', 'Antigravity', [nowSec - 1800], 1),
    ],
    history: {
      columns: ['Codex', 'Antigravity', 'Claude', 'asks', 'tasks', 'steps', 'xp', 'commits', 'merged', 'active'],
      rows: Array.from({ length: 60 }, (_, idx) => {
        const d = shiftDayIso(anchorDay, idx - 59)
        const boost = idx >= 30 ? 2 : 1
        return [d, 4 * boost, 3 * boost, 2 * boost, 9 * boost, 3 * boost, 2 * boost, 45 * boost, 4 * boost, boost, 1]
      }),
    },
    league: {
      judge: { merges: 50, commits: 30, days: 20 },
      rows: {
        public: { login: 'me-builder', merges: [1, 1, 0, 1, 1, 1, 1], commits: [3, 4, 2, 5, 4, 3, 4] },
        leader: { login: 'top-peer', merges: [2, 1, 2, 1, 1, 2, 1], commits: [5, 5, 6, 4, 5, 6, 5] },
      },
      boards: {
        public: [
          { key: 'leader', rank: 1, points: 100 },
          { key: 'public', rank: 2, points: 25, me: true },
        ],
      },
    },
  }

  const prevDay = shiftDayIso(anchorDay, -1)
  const prevDoc = {
    day: prevDay,
    threads: [
      // Yesterday at 10:00 UTC (before 14:00 cutoff -> counts for same-hour workday compare!)
      // and at 20:00 UTC (inside rolling 24h from 14:00 today!)
      mkThread('p1', 'Codex', [Math.floor(Date.parse('2026-12-13T10:00:00Z') / 1000)], 1),
      mkThread('p2', 'Claude', [Math.floor(Date.parse('2026-12-13T20:00:00Z') / 1000)], 1),
    ],
  }

  const windowDocs = { [anchorDay]: todayDoc, [prevDay]: prevDoc }

  assert.equal(PERIOD_OPTIONS.length, 5)
  assert.equal(resetCountdown(nowSec).hours, 10)

  // Workday compares today vs yesterday
  const wd = computeWindowComparison({ doc: todayDoc, windowId: 'workday', windowDocs, nowSec })
  assert.equal(wd.current.interactions, 3)
  assert.equal(wd.current.tasksDone, 3)
  assert.equal(wd.current.xp, 33)
  assert.equal(wd.chrono.current.reduce((a, b) => a + b, 0), 3)
  assert.equal(wd.workflows.length, 2)
  assert.equal(wd.peerBenchmark.rank, 2)
  assert.equal(wd.peerBenchmark.leaderLogin, 'top-peer')

  // Rolling 24h includes yesterday's 20:00 UTC thread + today's threads
  const r24 = computeWindowComparison({ doc: todayDoc, windowId: '24h', windowDocs, nowSec })
  assert.equal(r24.current.interactions, 4) // 3 today + 1 at 20:00 UTC yesterday
  assert.equal(r24.wave.labels.length, 24)
  assert.equal(r24.wave.labels[23], 'Now')

  // Rolling 3d, 7d, 30d compare current N days vs prior N days cleanly
  for (const wid of ['3d', '7d', '30d']) {
    const res = computeWindowComparison({ doc: todayDoc, windowId: wid, windowDocs, nowSec })
    assert.ok(res.current.xp > 0, `${wid} current XP should be positive`)
    assert.ok(res.previous.xp > 0, `${wid} previous XP should be positive`)
    assert.equal(res.wave.current.length, res.window.days)
    assert.equal(res.wave.previous.length, res.window.days)
  }

  // 30d should reflect upward delta since second 30 days had 2x boost over first 30 days
  const r30 = computeWindowComparison({ doc: todayDoc, windowId: '30d', windowDocs, nowSec })
  assert.equal(r30.deltas.xp.dir, 'up')
  assert.ok(r30.deltas.xp.pct > 50)
})

test('computeWindowComparison handles empty/null docs safely without throwing', () => {
  const empty = computeWindowComparison({ doc: null, windowId: '24h' })
  assert.equal(empty.current.xp, 0)
  assert.equal(empty.workflows.length, 0)
  assert.equal(empty.peerBenchmark, null)
})
