/**
 * Local zero-Cloudflare multi-user preview server for Threadwatch.
 * Runs the real built Cloudflare Worker + /api/v1/* router backed by Node's built-in
 * node:sqlite (`deploy/schema.multiuser.sql`, PRAGMA foreign_keys = ON) and seeds two
 * fictional participants (`aria-lin` and `devon-park`) with strictly isolated private
 * tasks, standing Neon xhigh manager scorecards, Global League, and an Invite-Only Room.
 */
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { readFileSync, existsSync } from 'node:fs'
import { join, extname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const distDir = resolve('dist')
if (!existsSync(join(distDir, 'worker.mjs'))) {
  console.error('Run `npm run build` before `npm run preview`.')
  process.exit(1)
}

const { default: worker } = await import(join(distDir, 'worker.mjs'))
const { refreshLeague, rollingDays, utcDateString } = await import(join(distDir, 'league-engine.mjs'))

const publicDir = join(distDir, 'public')
const port = Number(process.env.PORT || 6195)
const origin = `http://127.0.0.1:${port}`
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
}

function createSqliteD1(schemaPath) {
  const rawDb = new DatabaseSync(':memory:')
  rawDb.exec('PRAGMA foreign_keys = ON;')
  rawDb.exec(readFileSync(schemaPath, 'utf8'))

  function makeStatement(sql, boundArgs = []) {
    return {
      sql,
      args: boundArgs,
      bind(...params) {
        return makeStatement(
          sql,
          params.map((p) => (p === undefined ? null : p)),
        )
      },
      async first(colName) {
        const row = rawDb.prepare(sql).get(...boundArgs)
        if (!row) return null
        return colName ? row[colName] ?? null : { ...row }
      },
      async all() {
        const rows = rawDb.prepare(sql).all(...boundArgs).map((r) => ({ ...r }))
        return { results: rows, success: true, meta: { changes: 0 } }
      },
      async run() {
        const stmt = rawDb.prepare(sql)
        if (/\bRETURNING\b/i.test(sql)) {
          const rows = stmt.all(...boundArgs).map((r) => ({ ...r }))
          return { results: rows, success: true, meta: { changes: rows.length } }
        }
        const info = stmt.run(...boundArgs)
        return {
          results: [],
          success: true,
          meta: { changes: Number(info.changes || 0), last_row_id: Number(info.lastInsertRowid || 0) },
        }
      },
    }
  }

  return {
    raw: rawDb,
    prepare: (sql) => makeStatement(sql, []),
    async batch(statements) {
      rawDb.exec('BEGIN IMMEDIATE')
      try {
        const results = []
        for (const s of statements) {
          results.push(/^\s*SELECT\b/i.test(s.sql) ? await s.all() : await s.run())
        }
        rawDb.exec('COMMIT')
        return results
      } catch (err) {
        rawDb.exec('ROLLBACK')
        throw err
      }
    },
  }
}

const db = createSqliteD1(resolve('deploy/schema.multiuser.sql'))
const nowSec = Math.floor(Date.now() / 1000)
const todayUtc = utcDateString()
const windowDays = rollingDays(todayUtc, 7)
const isoOffset = (d) => new Date(Date.parse(todayUtc + 'T12:00:00Z') + d * 86400000).toISOString().slice(0, 10)

const env = {
  ALLOW_LOCAL_DEV: '1',
  MULTIUSER: '1',
  SESSION_SECRET: 'preview-local-session-secret-0123456789',
  INVITE_PEPPER: 'preview-local-invite-pepper-9876543210',
  THREADS: db,
  ASSETS: {
    async fetch(req) {
      let p = new URL(req.url).pathname
      if (p.endsWith('/')) p += 'index.html'
      try {
        return new Response(await readFile(join(publicDir, p)), {
          status: 200,
          headers: { 'Content-Type': MIME[extname(p)] || 'application/octet-stream' },
        })
      } catch {
        return new Response('Not Found', { status: 404 })
      }
    },
  },
}

async function callWorker(path, { method = 'GET', cookie, bearer, body } = {}) {
  const headers = new Headers()
  if (cookie) headers.set('Cookie', cookie)
  if (bearer) headers.set('Authorization', `Bearer ${bearer}`)
  if (method !== 'GET' && method !== 'HEAD') {
    headers.set('Origin', origin)
    if (body !== undefined) headers.set('Content-Type', 'application/json')
  }
  const req = new Request(`${origin}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  return worker.fetch(req, env)
}

function cookieFrom(res) {
  const m = /(tw_session=[^;]+)/.exec(res.headers.get('Set-Cookie') || '')
  return m ? m[1] : ''
}

async function seedParticipant(profile, deviceName, snapshotDoc, impactDoc) {
  const loginRes = await callWorker('/api/v1/auth/dev-login', { method: 'POST', body: profile })
  const cookie = cookieFrom(loginRes)
  const { user } = await loginRes.json()

  const startRes = await callWorker('/api/v1/auth/device/start', {
    method: 'POST',
    body: { device_name: deviceName },
  })
  const { device_code, user_code } = await startRes.json()
  await callWorker('/api/v1/auth/device/approve', { method: 'POST', cookie, body: { user_code } })
  const pollRes = await callWorker('/api/v1/auth/device/poll', { method: 'POST', body: { device_code } })
  const { access_token } = await pollRes.json()

  const pubRes = await callWorker('/api/v1/publish/device', {
    method: 'POST',
    bearer: access_token,
    body: snapshotDoc,
  })
  if (pubRes.status !== 204) throw new Error(`Seed publish failed for ${profile.github_login}: ${pubRes.status}`)

  // Seed prior journey days so avatar level & streak look realistic
  for (let offset = -6; offset <= -1; offset++) {
    const d = isoOffset(offset)
    await db
      .prepare(
        `INSERT OR IGNORE INTO user_journey (user_id, day, work_xp, league_bonus, level, streak, direct_streak)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(user.id, d, profile.github_login === 'aria-lin' ? 420 : 340, 20, 4, 6 + offset + 1, 6 + offset + 1)
      .run()
  }

  if (impactDoc) {
    await db
      .prepare(
        `INSERT OR REPLACE INTO user_impact_reviews (user_id, end_day, data_json, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(user.id, isoOffset(-1), JSON.stringify(impactDoc), nowSec - 300)
      .run()
  }
  return { user, cookie, access_token }
}

function makeArchive(offsetBoost = 0) {
  return {
    columns: [
      'Codex', 'ChatGPT', 'Claude', 'Antigravity', 'Cursor', 'T3', 'Grok',
      'starts', 'sent', 'texts', 'meet', 'edits', 'github', 'commits', 'merged', 'local',
      'asks', 'tasks', 'steps', 'xp', 'bonus', 'active', 'direct', 'proof',
    ],
    tracking: isoOffset(-7),
    sync: { github: nowSec - 600 },
    rows: Array.from({ length: 14 }, (_, idx) => {
      const d = isoOffset(idx - 13)
      const active = idx === 2 ? 0 : 1
      return [
        d, active ? 3 + offsetBoost : 0, 0, active ? 2 : 0, active ? 3 : 0, 0, 0,
        0, 0, 0, 0, 0, 0, active ? 4 + offsetBoost : 0, active ? 3 : 0, active ? 1 : 0, active ? 2 : 0,
        active ? 8 : 0, active ? 2 : 0, active ? 3 : 0, active ? 36 + offsetBoost * 6 : 0, active ? 20 : 0,
        active, active, active ? 2 : 0,
      ]
    }),
  }
}

function makeImpact(ownerLogin, ownerName, rivalLogin) {
  return {
    schema: 1,
    releases: [
      {
        site: ownerLogin === 'aria-lin' ? 'Helios Web App' : 'Northstar API',
        repo: ownerLogin === 'aria-lin' ? 'helios-labs/web-app' : 'northstar-cloud/api',
        spans: [
          { attempts: 32, success: 30, unique: 28, days: 20, noMergeDays: 6, matched: 26, authored: 24, ownerNoMerge: 5, unmatched: 0, failed: 2, combined: 22, noPR: 4, changes: 28, medianSeconds: 1800, p90Seconds: 5100, withinDay: 27, withinHour: 20, multiDays: 8 },
          { attempts: 10, success: 9, unique: 9, days: 6, noMergeDays: 2, matched: 8, authored: 7, ownerNoMerge: 2, unmatched: 0, failed: 1, combined: 7, noPR: 1, changes: 9, medianSeconds: 1950, p90Seconds: 5300, withinDay: 9, withinHour: 6, multiDays: 2 },
          { attempts: 11, success: 10, unique: 9, days: 7, noMergeDays: 2, matched: 9, authored: 8, ownerNoMerge: 1, unmatched: 0, failed: 1, combined: 7, noPR: 2, changes: 9, medianSeconds: 1750, p90Seconds: 4900, withinDay: 9, withinHour: 7, multiDays: 3 },
          { attempts: 11, success: 11, unique: 10, days: 7, noMergeDays: 2, matched: 9, authored: 9, ownerNoMerge: 2, unmatched: 0, failed: 0, combined: 8, noPR: 1, changes: 10, medianSeconds: 1680, p90Seconds: 4700, withinDay: 9, withinHour: 7, multiDays: 3 },
        ],
      },
    ],
    spans: [
      { start: isoOffset(-84), end: isoOffset(-1), length: 84, local: { primary: 130, secondary: 62, shared: 20, total: 172, github: 150, githubOnly: 10, indexed: 140, trunk: 16, remote: 8, localBranch: 6, unresolved: 2, scanned: 170, trees: 166, localDays: 58, otherDays: 64, corroborated: 54, inputDays: 60, inputs: 780, meetingDays: 12, correspondenceDays: 28, withoutMerge: 14 } },
      { start: isoOffset(-84), end: isoOffset(-57), length: 28, local: { primary: 40, secondary: 18, shared: 6, total: 52, github: 46, githubOnly: 3, indexed: 43, trunk: 5, remote: 2, localBranch: 2, unresolved: 0, scanned: 52, trees: 50, localDays: 18, otherDays: 20, corroborated: 17, inputDays: 19, inputs: 240, meetingDays: 4, correspondenceDays: 9, withoutMerge: 4 } },
      { start: isoOffset(-56), end: isoOffset(-29), length: 28, local: { primary: 44, secondary: 21, shared: 7, total: 58, github: 51, githubOnly: 3, indexed: 48, trunk: 5, remote: 3, localBranch: 2, unresolved: 0, scanned: 58, trees: 56, localDays: 20, otherDays: 22, corroborated: 18, inputDays: 20, inputs: 260, meetingDays: 4, correspondenceDays: 9, withoutMerge: 5 } },
      { start: isoOffset(-28), end: isoOffset(-1), length: 28, local: { primary: 46, secondary: 23, shared: 7, total: 62, github: 53, githubOnly: 4, indexed: 49, trunk: 6, remote: 3, localBranch: 2, unresolved: 2, scanned: 60, trees: 60, localDays: 20, otherDays: 22, corroborated: 19, inputDays: 21, inputs: 280, meetingDays: 4, correspondenceDays: 10, withoutMerge: 5 } },
    ],
    selection: { start: isoOffset(-112), end: isoOffset(-85), projects: [{ repo: 'openai/codex', prs: 140, eligible: 24 }] },
    owner: {
      login: ownerLogin,
      name: ownerName,
      origins: [],
      public: [
        { pr: 24, days: 18, peak: 3, repos: 4, repoDays: 21, commits: 120, active: 40, self: 14, approvals: 10, outside: 10, outsideDays: 9, help: 11 },
        { pr: 7, days: 6, peak: 2, repos: 2, repoDays: 7, commits: 36, active: 12, self: 4, approvals: 3, outside: 3, outsideDays: 3, help: 3 },
        { pr: 8, days: 6, peak: 2, repos: 3, repoDays: 7, commits: 40, active: 14, self: 5, approvals: 3, outside: 3, outsideDays: 3, help: 4 },
        { pr: 9, days: 6, peak: 3, repos: 3, repoDays: 7, commits: 44, active: 14, self: 5, approvals: 4, outside: 4, outsideDays: 3, help: 4 },
      ],
      all: [
        { pr: 50, days: 36, peak: 5, repos: 7, repoDays: 42, commits: 260, active: 62, self: 32, approvals: 18, outside: 18, outsideDays: 14, help: 19 },
        { pr: 15, days: 11, peak: 3, repos: 4, repoDays: 13, commits: 82, active: 20, self: 10, approvals: 6, outside: 6, outsideDays: 4, help: 6 },
        { pr: 17, days: 12, peak: 4, repos: 5, repoDays: 14, commits: 88, active: 21, self: 11, approvals: 6, outside: 6, outsideDays: 5, help: 6 },
        { pr: 18, days: 13, peak: 5, repos: 6, repoDays: 15, commits: 90, active: 21, self: 11, approvals: 6, outside: 6, outsideDays: 5, help: 7 },
      ],
    },
    peers: [
      {
        login: rivalLogin,
        origins: [['openai/codex', 28]],
        public: [
          { pr: 38, days: 28, peak: 4, repos: 3, repoDays: 30, commits: 190, active: 48, self: 6, approvals: 32, outside: 32, outsideDays: 24, help: 20 },
          { pr: 12, days: 9, peak: 3, repos: 2, repoDays: 10, commits: 62, active: 16, self: 2, approvals: 10, outside: 10, outsideDays: 8, help: 6 },
          { pr: 13, days: 9, peak: 4, repos: 2, repoDays: 10, commits: 64, active: 16, self: 2, approvals: 11, outside: 11, outsideDays: 8, help: 7 },
          { pr: 13, days: 10, peak: 4, repos: 3, repoDays: 10, commits: 64, active: 16, self: 2, approvals: 11, outside: 11, outsideDays: 8, help: 7 },
        ],
      },
    ],
  }
}

const ariaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Denver' }).format(new Date())
const devonDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' }).format(new Date())

const aria = await seedParticipant(
  { github_id: 900101, github_login: 'aria-lin', display_name: 'Aria Lin', timezone: 'America/Denver' },
  'Aria MacBook',
  {
    day: ariaDay,
    timezone: 'America/Denver',
    published: nowSec - 15,
    sources: [
      { host: 'Aria MacBook', at: nowSec - 8, adapters: { Codex: 'ok', Antigravity: 'ok', Claude: 'ok' } },
      { host: 'Helios Workstation', at: nowSec - 14, adapters: { Codex: 'ok', Cursor: 'ok' } },
    ],
    neon: { last: nowSec - 35, retry: false, queue: 0, history: 0 },
    threads: [
      {
        id: 'aria1111bbbb2222cccc3333',
        link: '',
        agent: 'Codex',
        hosts: ['Aria MacBook'],
        title: 'Harden billing webhook dead-letter retries',
        company: 'Helios Labs',
        project: 'Billing Core',
        personal: false,
        summary: 'Verified idempotency key handling and added backoff jitter tests for gateway retries.',
        tasks: [
          {
            name: 'Ship idempotent retry queue',
            proof: 4,
            done: nowSec - 1100,
            steps: [
              { name: 'Enforce idempotency keys', proof: 3, done: nowSec - 1400 },
              { name: 'Add backoff jitter unit tests', proof: 4, done: nowSec - 1100 },
            ],
          },
        ],
        asks: [nowSec - 3600, nowSec - 2200, nowSec - 1200],
        replies: 4,
        last: nowSec - 1100,
        active: nowSec - 1100,
        status: 'done',
        pending: false,
        review: 'aria1111e5f6a1b2c3d4e5f6',
        error: false,
      },
      {
        id: 'aria4444eeee5555ffff6666',
        link: '',
        agent: 'Antigravity',
        hosts: ['Helios Workstation', 'Aria MacBook'],
        title: 'Build multi-tenant league standings and Focus UI',
        company: 'Helios Labs',
        project: 'Threadwatch OSS',
        personal: false,
        summary: 'Shipped standing Neon xhigh manager scorecard and invite-only league room switcher.',
        tasks: [
          { name: 'Wire Focus & efficiency scorecard', proof: 2, done: nowSec - 500, steps: [] },
          { name: 'Verify desktop & phone visual QA', proof: 0, done: 0, steps: [] },
        ],
        asks: [nowSec - 1800, nowSec - 120],
        replies: 2,
        last: nowSec - 90,
        active: nowSec - 90,
        status: 'active',
        pending: false,
        review: 'aria2222d4c3b2a1f6e5d4c3',
        error: false,
      },
      {
        id: 'aria777788889999aaaabbbb',
        link: '',
        agent: 'Claude',
        hosts: ['Aria MacBook'],
        title: 'Weekend trail route planner',
        company: 'Personal',
        project: 'Outdoors',
        personal: true,
        summary: 'Paused waiting on elevation profile export.',
        tasks: [{ name: 'Compare loop distances', proof: 0, done: 0, steps: [] }],
        asks: [nowSec - 5400],
        replies: 1,
        last: nowSec - 3200,
        active: nowSec - 3200,
        status: 'stopped',
        pending: false,
        review: 'aria333390abcdef12345678',
        error: false,
      },
    ],
    carry: [],
    archive: makeArchive(1),
    manager: {
      scorecard: {
        efficiency: 87,
        quality: 92,
        focus: 84,
        composite: 88,
        weights: { quality: 30, focus: 30, efficiency: 25, improvements: 15 },
        rationale:
          'Aria kept 81% of effort inside Core Shipping and Infrastructure & Leverage, closing Billing Core retry hardening with full test proof.',
        whatMovedNeedle: [
          'Billing Core: Eliminated duplicate retries with idempotent dead-letter queue and jittered backoff tests.',
          'Threadwatch OSS: Landed customizable self-metric weights and Focus scorecard.',
        ],
        frictionNotes: ['Personal Outdoors thread sat quiet for 53m; archive or defer to keep afternoon focus sharp.'],
        nextFocus: [
          'Close desktop & phone QA sign-off on Threadwatch OSS.',
          'Promote Billing Core dead-letter alert checks to production CI.',
        ],
        source: 'neon',
        model: 'gemini-4-neon',
        effort: 'xhigh',
        evaluatedAt: nowSec - 120,
      },
      buckets: [
        { id: 'core_shipping', name: 'Core Shipping', highLeverage: true, targetShare: 0.45, actualShare: 0.52, threads: 1, tasksDone: 1, improvements: 1 },
        { id: 'infra_leverage', name: 'Infrastructure & Leverage', highLeverage: true, targetShare: 0.25, actualShare: 0.29, threads: 1, tasksDone: 1, improvements: 1 },
        { id: 'personal', name: 'Personal', highLeverage: false, targetShare: 0.1, actualShare: 0.19, threads: 1, tasksDone: 0, improvements: 0 },
      ],
      projects: [
        {
          key: 'Helios Labs · Billing Core',
          company: 'Helios Labs',
          project: 'Billing Core',
          bucketId: 'infra_leverage',
          status: 'shipped',
          momentum: 93,
          summary: 'Webhook dead-letter retry path verified end-to-end with jittered backoff.',
          blockers: [],
          trajectory: 'Up from 71 momentum yesterday; ready for production rollout.',
          improvementsToday: 1,
        },
        {
          key: 'Helios Labs · Threadwatch OSS',
          company: 'Helios Labs',
          project: 'Threadwatch OSS',
          bucketId: 'core_shipping',
          status: 'advancing',
          momentum: 82,
          summary: 'Multi-tenant isolation API and Focus scorecard integrated cleanly.',
          blockers: ['Final cross-viewport visual QA check pending before merge.'],
          trajectory: '3-day steady build cadence across two synced machines.',
          improvementsToday: 1,
        },
        {
          key: 'Personal · Outdoors',
          company: 'Personal',
          project: 'Outdoors',
          bucketId: 'personal',
          status: 'stalled',
          momentum: 32,
          summary: 'Trail elevation export paused mid-session.',
          blockers: [],
          trajectory: 'Low-priority errand; safe to defer.',
          improvementsToday: 0,
        },
      ],
      improvements: [
        {
          id: 'aria-imp-1',
          company: 'Helios Labs',
          project: 'Billing Core',
          bucketId: 'infra_leverage',
          title: 'Idempotent webhook dead-letter queue with jittered backoff',
          detail: 'Removed duplicate charge retries under gateway timeouts with deterministic unit coverage.',
          category: 'reliability',
          impact: 'high',
          proofUid: 'aria1111bbbb2222cccc3333',
          proofTs: nowSec - 1100,
        },
        {
          id: 'aria-imp-2',
          company: 'Helios Labs',
          project: 'Threadwatch OSS',
          bucketId: 'core_shipping',
          title: 'Customizable self-metric weights & Focus dashboard',
          detail: 'Added live weighting across quality, focus, efficiency, improvements, tasks, velocity, and streaks.',
          category: 'feature',
          impact: 'high',
          proofUid: 'aria4444eeee5555ffff6666',
          proofTs: nowSec - 500,
        },
      ],
      agent: { model: 'gemini-4-neon', effort: 'xhigh', cycleCount: 6, lastRunAt: nowSec - 120, standingSession: true },
    },
  },
  makeImpact('aria-lin', 'Aria Lin', 'devon-park'),
)

const devon = await seedParticipant(
  { github_id: 900202, github_login: 'devon-park', display_name: 'Devon Park', timezone: 'America/New_York' },
  'Devon ThinkPad',
  {
    day: devonDay,
    timezone: 'America/New_York',
    published: nowSec - 20,
    sources: [{ host: 'Devon ThinkPad', at: nowSec - 12, adapters: { Codex: 'ok', Claude: 'ok' } }],
    neon: { last: nowSec - 50, retry: false, queue: 0, history: 0 },
    threads: [
      {
        id: 'devon1111222233334444555',
        link: '',
        agent: 'Codex',
        hosts: ['Devon ThinkPad'],
        title: 'Optimize distributed query planner cold starts',
        company: 'Northstar Cloud',
        project: 'Query Engine',
        personal: false,
        summary: 'Reduced cold-start SQLite statement compilation latency by 42% on synthetic benchmarks.',
        tasks: [
          {
            name: 'Cache prepared query ASTs across worker turns',
            proof: 3,
            done: nowSec - 900,
            steps: [{ name: 'Benchmark p95 compile latency', proof: 3, done: nowSec - 900 }],
          },
        ],
        asks: [nowSec - 2800, nowSec - 1000],
        replies: 3,
        last: nowSec - 900,
        active: nowSec - 900,
        status: 'done',
        pending: false,
        review: 'devon111e5f6a1b2c3d4e5f6',
        error: false,
      },
      {
        id: 'devon6666777788889999000',
        link: '',
        agent: 'Claude',
        hosts: ['Devon ThinkPad'],
        title: 'Draft enterprise SOC2 logging export checklist',
        company: 'Northstar Cloud',
        project: 'Enterprise Readiness',
        personal: false,
        summary: 'Drafting customer-facing audit log retention spec.',
        tasks: [{ name: 'Finalize S3 export schema', proof: 0, done: 0, steps: [] }],
        asks: [nowSec - 600],
        replies: 1,
        last: nowSec - 400,
        active: nowSec - 400,
        status: 'active',
        pending: false,
        review: 'devon222d4c3b2a1f6e5d4c3',
        error: false,
      },
    ],
    carry: [],
    archive: makeArchive(0),
    manager: {
      scorecard: {
        efficiency: 81,
        quality: 85,
        focus: 90,
        composite: 86,
        weights: { quality: 30, focus: 30, efficiency: 25, improvements: 15 },
        rationale:
          'Devon maintained 100% high-leverage focus across Query Engine speed optimization and Enterprise Readiness.',
        whatMovedNeedle: ['Query Engine: Cut p95 cold-start statement compilation latency by 42%.'],
        frictionNotes: ['Enterprise Readiness S3 export spec still awaits test fixture sign-off.'],
        nextFocus: ['Finish S3 audit log export schema and add automated retention verification.'],
        source: 'neon',
        model: 'gemini-4-neon',
        effort: 'xhigh',
        evaluatedAt: nowSec - 90,
      },
      buckets: [
        { id: 'core_shipping', name: 'Core Shipping', highLeverage: true, targetShare: 0.45, actualShare: 0.64, threads: 1, tasksDone: 1, improvements: 1 },
        { id: 'revenue_clients', name: 'Revenue & Clients', highLeverage: true, targetShare: 0.25, actualShare: 0.36, threads: 1, tasksDone: 0, improvements: 0 },
      ],
      projects: [
        {
          key: 'Northstar Cloud · Query Engine',
          company: 'Northstar Cloud',
          project: 'Query Engine',
          bucketId: 'core_shipping',
          status: 'shipped',
          momentum: 89,
          summary: 'Prepared statement cache reduced p95 cold starts by 42%.',
          blockers: [],
          trajectory: 'Strong velocity across 4 consecutive days.',
          improvementsToday: 1,
        },
        {
          key: 'Northstar Cloud · Enterprise Readiness',
          company: 'Northstar Cloud',
          project: 'Enterprise Readiness',
          bucketId: 'revenue_clients',
          status: 'advancing',
          momentum: 66,
          summary: 'Audit log retention spec drafted for enterprise pilots.',
          blockers: ['Needs final S3 export field contract.'],
          trajectory: 'Steady progress toward Q4 customer milestone.',
          improvementsToday: 0,
        },
      ],
      improvements: [
        {
          id: 'devon-imp-1',
          company: 'Northstar Cloud',
          project: 'Query Engine',
          bucketId: 'core_shipping',
          title: 'Prepared AST cache cuts cold-start query latency by 42%',
          detail: 'Eliminated repeated statement parsing on hot worker paths with reproducible p95 benchmarks.',
          category: 'speed',
          impact: 'high',
          proofUid: 'devon1111222233334444555',
          proofTs: nowSec - 900,
        },
      ],
      agent: { model: 'gemini-4-neon', effort: 'xhigh', cycleCount: 4, lastRunAt: nowSec - 90, standingSession: true },
    },
  },
  makeImpact('devon-park', 'Devon Park', 'aria-lin'),
)

// Create an invite-only room ("Founders Sprint Club"), invite Devon, and opt Aria into Co-op XP
const roomRes = await callWorker('/api/v1/leagues', {
  method: 'POST',
  cookie: aria.cookie,
  body: {
    name: 'Founders Sprint Club',
    description: 'Invite-only weekly builder sprint with opt-in Co-op XP overlay.',
    visibility: 'invite',
    scoring_mode: 'coop_xp',
    include_reference_cohort: 0,
  },
})
const { league: sprintRoom, invite_code: sprintInviteCode } = await roomRes.json()
await callWorker('/api/v1/leagues/join', { method: 'POST', cookie: devon.cookie, body: { invite_code: sprintInviteCode } })
await callWorker(`/api/v1/leagues/${sprintRoom.id}/membership`, {
  method: 'PATCH',
  cookie: aria.cookie,
  body: { share_coop_stats: 1 },
})
await callWorker(`/api/v1/leagues/${sprintRoom.id}/membership`, {
  method: 'PATCH',
  cookie: devon.cookie,
  body: { share_coop_stats: 1 },
})

// Seed synthetic server-pulled public GitHub daily stats for Aria, Devon + reference peers
const syntheticGh = [
  { id: 900101, login: 'aria-lin', merges: [1, 0, 2, 1, 1, 1, 2], commits: [4, 2, 7, 5, 3, 4, 6] },
  { id: 900202, login: 'devon-park', merges: [2, 1, 1, 1, 1, 2, 1], commits: [6, 5, 6, 4, 3, 5, 5] },
]
for (const p of syntheticGh) {
  for (let i = 0; i < windowDays.length; i++) {
    await db
      .prepare(
        `INSERT OR REPLACE INTO github_daily_stats
         (github_id, github_login, day, public_prs_merged, external_prs_merged, public_commits, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(p.id, p.login, windowDays[i], p.merges[i], Math.min(1, p.merges[i]), p.commits[i], nowSec)
      .run()
  }
}

await refreshLeague(db, 'global', {
  day: todayUtc,
  judgeFn: async () => ({
    merges: 55,
    commits: 30,
    days: 15,
    why: 'Merged PR volume separates top builders while steady daily commits reward consistent shipping.',
    model: 'preview-judge',
  }),
})
await refreshLeague(db, sprintRoom.id, {
  day: todayUtc,
  judgeFn: async () => ({
    merges: 50,
    commits: 30,
    days: 20,
    why: 'Balanced sprint scoring across merged PRs, commits, and daily cadence.',
    model: 'preview-judge',
  }),
})

http
  .createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const webReq = new Request(`${origin}${req.url}`, {
      method: req.method,
      headers: req.headers,
      body: req.method === 'GET' || req.method === 'HEAD' || chunks.length === 0 ? undefined : Buffer.concat(chunks),
    })
    const webRes = await worker.fetch(webReq, env)
    const bodyBuf = Buffer.from(await webRes.arrayBuffer())
    const outHeaders = {}
    for (const [k, v] of webRes.headers.entries()) {
      if (k.toLowerCase() !== 'set-cookie' && k.toLowerCase() !== 'content-length') outHeaders[k] = v
    }
    outHeaders['content-length'] = String(bodyBuf.byteLength)
    const setCookies = typeof webRes.headers.getSetCookie === 'function' ? webRes.headers.getSetCookie() : []
    if (setCookies.length) outHeaders['set-cookie'] = setCookies
    else if (webRes.headers.has('set-cookie')) outHeaders['set-cookie'] = webRes.headers.get('set-cookie')
    res.writeHead(webRes.status, outHeaders)
    res.end(bodyBuf)
  })
  .listen(port, '127.0.0.1', () => {
    console.log(`Threadwatch multi-user preview running at ${origin}/threads/`)
    console.log(`Synthetic participants: Aria Lin (@aria-lin) & Devon Park (@devon-park)`)
    console.log(`Invite room "Founders Sprint Club" code: ${sprintInviteCode}`)
  })
