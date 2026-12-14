import test from 'node:test'
import assert from 'node:assert/strict'
import { computeWorkQuality, gradeFor } from '../web/quality.mjs'

test('computeWorkQuality scores 4 automated pillars, detects churn hotspots, and blends 1-tap human stamps', () => {
  const cleanThread = {
    id: 't-clean',
    agent: 'Antigravity',
    company: 'Core',
    project: 'Atelier',
    personal: false,
    title: 'Ship horological watch dial',
    status: 'done',
    error: false,
    asks: [100, 200],
    tasks: [
      { name: 'Build SVG dial', done: 180, proof: 2, steps: [{ name: 'Add hover ticks', done: 190 }] },
      { name: 'Verify mobile', done: 210, proof: 2, steps: [] },
    ],
  }
  const churnThread = {
    id: 't-churn',
    agent: 'Codex',
    company: 'Core',
    project: 'Auth',
    personal: false,
    title: 'Debug flaky OAuth state cookie',
    status: 'stopped',
    error: true,
    asks: [10, 20, 30, 40, 50, 60, 70],
    tasks: [{ name: 'Fix callback', done: 0, proof: 0, steps: [] }],
  }

  const base = computeWorkQuality({ curThreads: [cleanThread, churnThread], stamps: {} })
  assert.ok(base.score > 0 && base.score < 100)
  assert.equal(base.stampedCount, 0)
  assert.equal(base.byAgent[0].agent, 'Antigravity')
  assert.ok(base.byAgent[0].score > base.byAgent[1].score)
  assert.ok(base.diagnostics.some((d) => d.text.includes('Churn hotspot')))

  // Stamping cleanThread=craft and churnThread=craft lifts score vs rework
  const withCraft = computeWorkQuality({
    curThreads: [cleanThread, churnThread],
    stamps: { 't-clean': 'craft', 't-churn': 'craft' },
  })
  const withRework = computeWorkQuality({
    curThreads: [cleanThread, churnThread],
    stamps: { 't-clean': 'rework', 't-churn': 'rework' },
  })
  assert.ok(withCraft.score > withRework.score)
  assert.equal(withCraft.craftCount, 2)
  assert.equal(withRework.reworkCount, 2)
  assert.equal(gradeFor(95), 'A+')
  assert.equal(gradeFor(50), 'C')
})

test('computeWorkQuality handles empty threads safely', () => {
  const empty = computeWorkQuality({ curThreads: [] })
  assert.equal(empty.score, 0)
  assert.equal(empty.grade, '—')
  assert.equal(empty.byAgent.length, 0)
})
