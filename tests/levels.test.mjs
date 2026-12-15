import test from 'node:test'
import assert from 'node:assert/strict'
import { avatar, xpForLevel, xpStepForLevel, levelForXp, nextTarget, race, simulateStandings } from '../web/levels.mjs'
test('Avatar tiers unlock on scaling RPG XP curve with monotonic progress to the next level', () => {
  assert.equal(xpForLevel(1), 0)
  assert.equal(xpStepForLevel(1), 400)
  assert.equal(xpForLevel(2), 400)
  assert.equal(xpStepForLevel(2), 540)
  assert.equal(xpForLevel(3), 940)
  assert.ok(xpStepForLevel(25) > xpStepForLevel(10))
  assert.equal(levelForXp(0), 1)
  assert.equal(levelForXp(399), 1)
  assert.equal(levelForXp(400), 2)
  assert.equal(levelForXp(52700), 26)

  assert.deepEqual(
    [1, 4, 5, 9, 10, 17, 18, 24, 25, 34, 35].map((lvl) => avatar({ xp: xpForLevel(lvl) }).stage),
    [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5],
  )
  const a = avatar({ xp: 52700 })
  assert.equal(a.level, 26)
  assert.equal(a.title, 'Wired Architect')
  assert.equal(a.layerTag, 'LAYER 11')
  assert.equal(a.stepSize, 3900)
  assert.equal(a.remaining, 3200)
  assert.equal(avatar({ xp: 0, level: 5 }).progress, 0)
})
test('An extra merged pull request awards a share of first place and preserves the underlying snapshot', () => {
  const row = (n) => ({ merges: [0, 0, 0, 0, 0, 0, n], commits: [0, 0, 0, 0, 0, 1, 0] })
  const data = {
    judge: { merges: 60, commits: 25, days: 15 },
    rows: { public: row(2), a: row(3) },
    boards: {
      public: [
        { key: 'a', rank: 1 },
        { key: 'public', rank: 2 },
      ],
    },
  }
  assert.equal(race(data, 'public').me.days, 2)
  assert.deepEqual(nextTarget(data, 'public'), { count: 1, rank: 1 })
  assert.equal(race(data, 'public').me.pr, 2)
  data.boards.public[1].rank = 1
  assert.equal(nextTarget(data, 'public'), null)
})
test('simulateStandings computes live rank climbs, overtaken rivals, and XP bonus without mutating official board', () => {
  const mk = (login, prs, commits, days) => ({
    login,
    merges: Array.from({ length: 7 }, (_, i) => (i === 0 ? prs : 0)),
    commits: Array.from({ length: 7 }, (_, i) => (i < days ? Math.max(1, Math.floor(commits / Math.max(1, days))) : 0)),
  })
  const data = {
    judge: { merges: 50, commits: 30, days: 20 },
    rows: {
      public: mk('aria-lin', 2, 10, 4),
      rival1: mk('devon-park', 4, 20, 6),
      rival2: mk('maya-chen', 3, 14, 5),
    },
    boards: {
      public: [
        { key: 'rival1', rank: 1, points: 100 },
        { key: 'rival2', rank: 2, points: 50 },
        { key: 'public', rank: 3, points: 0, me: true },
      ],
    },
  }
  const sim = simulateStandings(data, 'public', { addPr: 3, addCommits: 15, addDays: 3 })
  assert.equal(sim.me.simRank, 1)
  assert.equal(sim.me.simDays, 7)
  assert.equal(sim.overtaken.length, 2)
  assert.equal(sim.bonusBefore, 0)
  assert.equal(sim.bonusAfter, 20)
  // Original snapshot must remain untouched
  assert.equal(race(data, 'public').me.pr, 2)
  assert.equal(race(data, 'public').me.rank, 3)

  // Missing login tie-break safety & zero-activity +1 PR implies >= 1 active day
  const minimal = {
    judge: { merges: 52, commits: 31, days: 17 },
    rows: {
      public: { merges: [0, 0, 0, 0, 0, 0, 0], commits: [0, 0, 0, 0, 0, 0, 0] },
      peer: { merges: [0, 0, 0, 0, 0, 0, 0], commits: [0, 0, 0, 0, 0, 0, 0] },
    },
    boards: {
      public: [
        { key: 'public', rank: 1, points: 0, me: true },
        { key: 'peer', rank: 1, points: 0 },
      ],
    },
  }
  const zeroSim = simulateStandings(minimal, 'public', { addPr: 1 })
  assert.equal(zeroSim.me.simPr, 1)
  assert.equal(zeroSim.me.simDays, 1)
  assert.equal(zeroSim.me.simRank, 1)

  // Exact integer units ranking (no false 1-decimal tie at 46.7 pts)
  const twelveRows = {}
  const twelveBoard = []
  const specs = [
    ['p0', 10, 40, 7], ['p1', 9, 35, 7], ['p2', 8, 30, 6], ['p3', 7, 25, 6],
    ['p4', 6, 20, 5], ['public', 5, 19, 4], ['p6', 5, 18, 5], ['p7', 4, 15, 4],
    ['p8', 3, 12, 3], ['p9', 2, 8, 2], ['p10', 1, 4, 1], ['p11', 0, 1, 1],
  ]
  for (const [k, pr, c, d] of specs) {
    twelveRows[k] = mk(k, pr, c, d)
    twelveBoard.push({ key: k, rank: 1, points: 0, me: k === 'public' })
  }
  const exactSim = simulateStandings(
    { judge: { merges: 52, commits: 31, days: 17 }, rows: twelveRows, boards: { public: twelveBoard } },
    'public',
    { addPr: 0, addCommits: 0, addDays: 0 },
  )
  const meRow = exactSim.rows.find((r) => r.key === 'public')
  const p6Row = exactSim.rows.find((r) => r.key === 'p6')
  assert.notEqual(meRow.simUnits, p6Row.simUnits)
  assert.notEqual(meRow.simRank, p6Row.simRank)
})
