import test from 'node:test'
import assert from 'node:assert/strict'
import { avatar, nextTarget, race } from '../web/levels.mjs'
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
