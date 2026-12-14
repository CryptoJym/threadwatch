import test from 'node:test'
import assert from 'node:assert/strict'
import { avatar, nextTarget, race, simulateStandings } from '../web/levels.mjs'
test('Avatar tiers unlock at permanent levels with progress to the next', () => {
  assert.deepEqual(
    [1, 4, 5, 9, 10, 19, 20, 57].map((level) => avatar({ level, xp: (level - 1) * 1000 }).stage),
    [0, 0, 1, 1, 2, 2, 3, 3],
  )
  const a = avatar({ xp: 12403, level: 13 })
  assert.equal(a.remaining, 597)
  assert.equal(a.title, 'Captain')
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
})
