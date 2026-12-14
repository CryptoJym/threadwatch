/**
 * Local zero-Cloudflare Personal Single-Owner preview server for Threadwatch.
 * Runs the real built Cloudflare Worker in single-owner mode (MULTIUSER=0, zero login gate)
 * backed by Node's built-in node:sqlite (`deploy/schema.sql`) and seeded with a rich 60-day
 * multi-period dataset (Workday, rolling 24h, 3d, 7d, 30d comparatives, multiple AI workflows,
 * standing Neon xhigh manager scorecards, and 5 external verified peers for Podium & Simulator).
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
        const info = rawDb.prepare(sql).run(...boundArgs)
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

const db = createSqliteD1(resolve('deploy/schema.sql'))
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Denver'
const nowSec = Math.floor(Date.now() / 1000)
const todayIso = new Intl.DateTimeFormat('sv-SE', { timeZone: tz }).format(new Date(nowSec * 1000))
const isoOffset = (d) => new Date(Date.parse(todayIso + 'T12:00:00Z') + d * 86400000).toISOString().slice(0, 10)
const rolling7 = Array.from({ length: 7 }, (_, i) => isoOffset(i - 6))

// 60-day comparative history archive (current 30d shows real ramp vs prior 30d)
const historyArchive = {
  columns: [
    'Codex', 'Antigravity', 'Claude', 'Cursor',
    'starts', 'sent', 'texts', 'meet', 'edits', 'github', 'commits', 'merged', 'local',
    'asks', 'tasks', 'steps', 'xp', 'bonus', 'active', 'direct', 'proof',
  ],
  tracking: isoOffset(-59),
  sync: { github: nowSec - 300 },
  rows: Array.from({ length: 60 }, (_, idx) => {
    const d = isoOffset(idx - 59)
    const phase = idx >= 30 ? 1.32 : 0.92
    const wave = 0.85 + 0.3 * Math.sin(idx * 0.7)
    const active = idx === 11 || idx === 24 ? 0 : 1
    const codex = active ? Math.max(1, Math.round(4 * phase * wave)) : 0
    const agy = active ? Math.max(1, Math.round(3 * phase * (1.15 - 0.15 * Math.cos(idx)))) : 0
    const claude = active ? Math.max(1, Math.round(2 * phase)) : 0
    const cursor = active && idx % 2 === 0 ? Math.round(2 * phase) : 0
    const asks = codex + agy + claude + cursor
    const tasks = active ? Math.max(1, Math.round(asks * 0.34)) : 0
    const steps = active ? Math.max(1, Math.round(asks * 0.45)) : 0
    const xp = active ? asks + tasks * 10 + steps * 3 : 0
    const commits = active ? Math.max(1, Math.round(3.5 * phase * wave)) : 0
    const merged = active && idx % 2 === 1 ? Math.max(1, Math.round(1.1 * phase)) : 0
    return [
      d,
      codex, agy, claude, cursor,
      active ? 2 : 0, active ? 3 : 0, 1, 1, active ? 10 : 0,
      commits + merged, commits, merged, commits,
      asks, tasks, steps, xp, active ? 30 : 0, active, active, active ? 2 : 0,
    ]
  }),
}

const peerLeague = {
  dates: rolling7,
  asof: nowSec - 180,
  judge: {
    merges: 55,
    commits: 30,
    days: 15,
    why: 'Merged PR volume distinguishes top shippers while daily active streaks reward steady execution.',
  },
  period: {
    start: rolling7[0],
    end: rolling7[6],
    projects: [{ repo: 'openai/codex' }, { repo: 'cline/cline' }, { repo: 'zed-industries/zed' }],
  },
  rows: {
    public: {
      login: 'builder-me',
      display_name: 'Personal Deck',
      origins: [],
      merges: [1, 1, 2, 1, 1, 1, 2],
      commits: [4, 5, 6, 4, 5, 4, 6],
    },
    full: {
      login: 'builder-me',
      display_name: 'Personal Deck',
      origins: [],
      merges: [2, 1, 2, 2, 1, 2, 2],
      commits: [6, 7, 8, 5, 6, 5, 8],
    },
    soren: {
      login: 'soren-k',
      origins: [{ project: 'openai/codex', merges: 11 }],
      merges: [2, 1, 2, 1, 2, 2, 1],
      commits: [6, 5, 7, 5, 6, 6, 5],
    },
    maya: {
      login: 'maya-chen',
      origins: [{ project: 'zed-industries/zed', merges: 8 }],
      merges: [1, 1, 1, 2, 1, 1, 1],
      commits: [5, 4, 5, 4, 3, 4, 5],
    },
    devon: {
      login: 'devon-park',
      origins: [{ project: 'cline/cline', merges: 6 }],
      merges: [1, 0, 1, 1, 1, 1, 1],
      commits: [4, 3, 4, 2, 3, 3, 4],
    },
    kaito: {
      login: 'kaito-m',
      origins: [{ project: 'openai/codex', merges: 4 }],
      merges: [0, 1, 1, 0, 1, 0, 1],
      commits: [3, 2, 4, 2, 2, 2, 3],
    },
  },
  boards: {
    public: [
      { key: 'soren', rank: 1, points: 96.3 },
      { key: 'public', rank: 2, points: 77.5, me: true },
      { key: 'maya', rank: 3, points: 51.3 },
      { key: 'devon', rank: 4, points: 25.0 },
      { key: 'kaito', rank: 5, points: 0.0 },
    ],
    full: [
      { key: 'full', rank: 1, points: 98.1, me: true },
      { key: 'soren', rank: 2, points: 76.3 },
      { key: 'maya', rank: 3, points: 50.0 },
      { key: 'devon', rank: 4, points: 25.0 },
      { key: 'kaito', rank: 5, points: 0.0 },
    ],
  },
}

const playerProfile = {
  name: 'Personal Deck',
  login: 'builder-me',
  xp: 8420,
  work: 7640,
  bonus: 780,
  dayBonus: 30,
  level: 9,
  streak: 14,
  directStreak: 14,
  longest: 21,
  first: isoOffset(-59),
  last: todayIso,
}

function makeDaySnapshot(offset) {
  const day = isoOffset(offset)
  const dayShift = offset * 86400
  const baseTs = nowSec + dayShift
  const isToday = offset === 0

  const threads = [
    {
      id: `thr-${offset}-codex`,
      review: `aa${String(Math.abs(offset)).padStart(2, '0')}11223344556677889900`,
      agent: 'Codex',
      company: 'Core Product',
      project: 'Telemetry Engine',
      personal: false,
      title: isToday
        ? 'Ship 24h rolling window comparatives & workflow yield matrix'
        : `Harden streaming pipeline & retry invariants (day ${day})`,
      summary: 'Implemented rolling period computation with exact pairwise benchmarks and unit coverage.',
      status: isToday ? 'active' : 'done',
      error: false,
      last: baseTs - 420,
      active: baseTs - 420,
      hosts: ['Workstation', 'Studio-Node'],
      asks: isToday
        ? [baseTs - 14400, baseTs - 10800, baseTs - 7200, baseTs - 3600, baseTs - 1200]
        : [baseTs - 18000, baseTs - 12600, baseTs - 7200],
      replies: isToday ? 14 : 9,
      tasks: [
        {
          name: 'Build Workday / 24h / 3d / 7d / 30d comparative engine',
          done: baseTs - 5400,
          proof: 2,
          steps: [
            { name: 'Wire same-hour prior-workday cutoff', done: baseTs - 6000 },
            { name: 'Verify 60-day archive rolling sums', done: baseTs - 5400 },
          ],
        },
        {
          name: 'Verify zero-regression test suite across all windows',
          done: isToday ? baseTs - 1800 : baseTs - 3600,
          proof: 2,
          steps: [],
        },
        ...(isToday
          ? [
              {
                name: 'Polish Atelier frame geometries & live customizer',
                done: 0,
                proof: 0,
                steps: [],
              },
            ]
          : []),
      ],
    },
    {
      id: `thr-${offset}-agy`,
      review: `bb${String(Math.abs(offset)).padStart(2, '0')}11223344556677889900`,
      agent: 'Antigravity',
      company: 'Core Product',
      project: 'Atelier Cockpit UI',
      personal: false,
      title: isToday
        ? 'Design 24-hour horological chrono-dial & bespoke workflow cards'
        : `Visual polish & responsive audit (${day})`,
      summary: 'Crafted custom SVG chrono-watch dial, 5 distinct architectural themes, and live customizer.',
      status: 'done',
      error: false,
      last: baseTs - 1600,
      active: baseTs - 1600,
      hosts: ['Workstation'],
      asks: isToday
        ? [baseTs - 11400, baseTs - 8400, baseTs - 4800, baseTs - 2100]
        : [baseTs - 16200, baseTs - 9600],
      replies: 11,
      tasks: [
        {
          name: 'Render dual-layer current vs previous period wave',
          done: baseTs - 3900,
          proof: 2,
          steps: [{ name: 'Add pointer scrubber dual readout', done: baseTs - 4100 }],
        },
        {
          name: 'Verify 0px horizontal overflow on Desktop & Phone',
          done: baseTs - 1700,
          proof: 2,
          steps: [],
        },
      ],
    },
    {
      id: `thr-${offset}-claude`,
      review: `cc${String(Math.abs(offset)).padStart(2, '0')}11223344556677889900`,
      agent: 'Claude',
      company: 'Infrastructure',
      project: 'Release Automation',
      personal: false,
      title: isToday
        ? 'Audit zero-downtime worker deploy & D1 schema checks'
        : `Automate snapshot integrity checks (${day})`,
      summary: 'Validated CI schema checks and read-only local SQLite bridge.',
      status: isToday ? 'working' : 'done',
      error: false,
      last: baseTs - 2700,
      active: baseTs - 2700,
      hosts: ['Studio-Node'],
      asks: isToday ? [baseTs - 9200, baseTs - 5100, baseTs - 2800] : [baseTs - 14400, baseTs - 6200],
      replies: 7,
      tasks: [
        {
          name: 'Verify read-only local SQLite snapshot projection',
          done: baseTs - 3100,
          proof: 2,
          steps: [],
        },
      ],
    },
    {
      id: `thr-${offset}-cursor`,
      review: `dd${String(Math.abs(offset)).padStart(2, '0')}11223344556677889900`,
      agent: 'Cursor',
      company: 'Personal',
      project: 'Home Lab Notes',
      personal: true,
      title: isToday ? 'Organize local hardware backup checklist' : `Weekend trail elevation notes (${day})`,
      summary: 'Low-priority personal note paused during deep shipping sprint.',
      status: 'stopped',
      error: false,
      last: baseTs - 3600,
      active: baseTs - 3600,
      hosts: ['Workstation'],
      asks: [baseTs - 4500],
      replies: 2,
      tasks: [{ name: 'Confirm encrypted drive schedule', done: 0, proof: 0, steps: [] }],
    },
  ]

  return {
    day,
    timezone: tz,
    published: baseTs - 20,
    threads,
    carry: [],
    sources: [
      { host: 'Workstation', at: nowSec - 15, adapters: { Codex: 'ok', Antigravity: 'ok', Cursor: 'ok' } },
      { host: 'Studio-Node', at: nowSec - 28, adapters: { Codex: 'ok', Claude: 'ok' } },
    ],
    neon: { last: nowSec - 90, retry: false, queue: 0, history: 0 },
    player: playerProfile,
    league: peerLeague,
    history: historyArchive,
    manager: {
      scorecard: {
        efficiency: 89,
        quality: 93,
        focus: 86,
        composite: 89,
        weights: { quality: 30, focus: 30, efficiency: 25, improvements: 15 },
        rationale:
          '84% of today’s verified effort stayed inside Core Shipping and Infrastructure & Leverage, outpacing yesterday’s same-hour output by +42% with low friction.',
        whatMovedNeedle: [
          'Telemetry Engine: Shipped rolling Workday, 24h, 3d, 7d, and 30d comparatives with unit tests.',
          'Atelier Cockpit UI: Built 24h horological chrono-dial, 5 themes, and live module customizer.',
          'Release Automation: Verified read-only local SQLite snapshot projection.',
        ],
        frictionNotes: [
          'Personal Home Lab thread sat quiet for 60m; defer to evening to keep deep-work block unbroken.',
        ],
        nextFocus: [
          'Finish remaining Atelier frame-geometry polish and close daily review queue.',
          'Land 2 more merged PRs in the 7d window to overtake @soren-k for #1 overall.',
        ],
        source: 'neon',
        model: 'gemini-4-neon',
        effort: 'xhigh',
        evaluatedAt: nowSec - 90,
      },
      buckets: [
        { id: 'core_shipping', name: 'Core Shipping', highLeverage: true, targetShare: 0.45, actualShare: 0.54, threads: 2, tasksDone: 4, improvements: 2 },
        { id: 'infra_leverage', name: 'Infrastructure & Leverage', highLeverage: true, targetShare: 0.25, actualShare: 0.30, threads: 1, tasksDone: 1, improvements: 1 },
        { id: 'personal', name: 'Personal', highLeverage: false, targetShare: 0.15, actualShare: 0.16, threads: 1, tasksDone: 0, improvements: 0 },
      ],
      projects: [
        {
          key: 'Core Product · Telemetry Engine',
          company: 'Core Product',
          project: 'Telemetry Engine',
          bucketId: 'core_shipping',
          status: 'advancing',
          momentum: 91,
          summary: 'Rolling 24h/3d/7d/30d comparative window engine verified across edge cases.',
          blockers: [],
          trajectory: '4-day upward slope; +34% XP yield per interaction vs prior week.',
          improvementsToday: 1,
        },
        {
          key: 'Core Product · Atelier Cockpit UI',
          company: 'Core Product',
          project: 'Atelier Cockpit UI',
          bucketId: 'core_shipping',
          status: 'shipped',
          momentum: 95,
          summary: 'Horological 24h dial, My Workflows matrix, and live Atelier customizer delivered.',
          blockers: [],
          trajectory: 'Zero regressions across desktop and phone viewports.',
          improvementsToday: 1,
        },
        {
          key: 'Infrastructure · Release Automation',
          company: 'Infrastructure',
          project: 'Release Automation',
          bucketId: 'infra_leverage',
          status: 'advancing',
          momentum: 82,
          summary: 'Read-only local SQLite personal runner verified alongside D1 worker.',
          blockers: [],
          trajectory: 'Steady multi-day reliability hardening.',
          improvementsToday: 1,
        },
      ],
      improvements: [
        {
          id: 'imp-1',
          company: 'Core Product',
          project: 'Telemetry Engine',
          bucketId: 'core_shipping',
          title: 'True rolling 24h & same-hour workday comparative engine',
          detail: 'Paired current workday against yesterday at the exact local hour plus 24h, 3d, 7d, and 30d rollups.',
          category: 'feature',
          impact: 'high',
          proofUid: `thr-${offset}-codex`,
          proofTs: baseTs - 5400,
        },
        {
          id: 'imp-2',
          company: 'Core Product',
          project: 'Atelier Cockpit UI',
          bucketId: 'core_shipping',
          title: '24-hour watchmaker chrono-dial & live Atelier Studio customizer',
          detail: 'Added 5 distinct aesthetics, 8 custom accent overrides, chamfered/crisp/sculpted frames, and module reordering.',
          category: 'quality',
          impact: 'high',
          proofUid: `thr-${offset}-agy`,
          proofTs: baseTs - 1700,
        },
        {
          id: 'imp-3',
          company: 'Infrastructure',
          project: 'Release Automation',
          bucketId: 'infra_leverage',
          title: 'Read-only local SQLite personal server bridge',
          detail: 'Enables single-owner local viewing directly against a collector ledger without touching production state.',
          category: 'leverage',
          impact: 'medium',
          proofUid: `thr-${offset}-claude`,
          proofTs: baseTs - 3100,
        },
      ],
      agent: {
        model: 'gemini-4-neon',
        effort: 'xhigh',
        cycleCount: 8,
        lastRunAt: nowSec - 90,
        standingSession: true,
      },
    },
  }
}

// Seed today + prior 6 days so Workday, 24h, 3d, and 7d have real thread-level history
for (let offset = 0; offset >= -6; offset--) {
  const snap = makeDaySnapshot(offset)
  await db
    .prepare('INSERT OR REPLACE INTO days(day, data, updated) VALUES (?, ?, ?)')
    .bind(snap.day, JSON.stringify(snap), nowSec)
    .run()
}

const env = {
  ALLOW_LOCAL_DEV: '1',
  MULTIUSER: '0',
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

const previewQualityStamps = {}

http
  .createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const reqUrl = new URL(req.url, origin)
    if (reqUrl.pathname === '/api/threads/quality') {
      if (req.method === 'POST') {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
          if (body.id && ['craft', 'solid', 'rework', ''].includes(body.rating || '')) {
            if (body.rating) previewQualityStamps[body.id] = body.rating
            else delete previewQualityStamps[body.id]
          }
        } catch {}
      }
      const out = Buffer.from(JSON.stringify({ ok: true, stamps: previewQualityStamps }))
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': String(out.byteLength) })
      res.end(out)
      return
    }
    const webReq = new Request(`${origin}${req.url}`, {
      method: req.method,
      headers: req.headers,
      body: req.method === 'GET' || req.method === 'HEAD' || chunks.length === 0 ? undefined : Buffer.concat(chunks),
    })
    const webRes = await worker.fetch(webReq, env)
    const bodyBuf = Buffer.from(await webRes.arrayBuffer())
    const outHeaders = {}
    for (const [k, v] of webRes.headers.entries()) {
      if (k.toLowerCase() !== 'content-length') outHeaders[k] = v
    }
    outHeaders['content-length'] = String(bodyBuf.byteLength)
    res.writeHead(webRes.status, outHeaders)
    res.end(bodyBuf)
  })
  .listen(port, '127.0.0.1', () => {
    console.log(`Threadwatch personal preview running at ${origin}/threads/`)
    console.log(`Single-owner mode · 7 detailed daily snapshots + 60-day rolling comparative archive`)
  })
