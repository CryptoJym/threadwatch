/** Local zero-dependency preview server for the built Threadwatch SPA using synthetic fixture data. */
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { join, extname, resolve } from 'node:path'
import { existsSync } from 'node:fs'

const distDir = resolve('dist')
if (!existsSync(join(distDir, 'worker.mjs'))) {
  console.error('Run `npm run build` before `npm run preview`.')
  process.exit(1)
}

const { default: worker } = await import(join(distDir, 'worker.mjs'))
const publicDir = join(distDir, 'public')
const port = Number(process.env.PORT || 6195)
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
}

const nowSec = Math.floor(Date.now() / 1000)
const todayIso = new Date().toISOString().slice(0, 10)
const isoOffset = (d) => new Date(Date.parse(todayIso + 'T12:00:00Z') + d * 86400000).toISOString().slice(0, 10)

const demoDay = {
  day: todayIso,
  timezone: 'UTC',
  published: nowSec - 10,
  sources: [{ host: 'Demo Machine', at: nowSec - 5, adapters: { Codex: 'ok', Antigravity: 'ok', Claude: 'ok' } }],
  neon: { last: nowSec - 30, retry: false, queue: 0, history: 0 },
  threads: [
    {
      id: 'aaaa1111bbbb2222cccc3333',
      link: '',
      agent: 'Codex',
      hosts: ['Demo Machine'],
      title: 'Ship standalone open-source preview',
      company: 'Demo Org',
      project: 'Threadwatch',
      personal: false,
      summary: 'Verified standalone Worker build and synthetic local preview.',
      tasks: [
        {
          name: 'Verify dashboard build',
          proof: 2,
          done: nowSec - 600,
          steps: [{ name: 'Run unit tests', proof: 2, done: nowSec - 600 }],
        },
      ],
      asks: [nowSec - 1800, nowSec - 700],
      replies: 2,
      last: nowSec - 600,
      active: nowSec - 600,
      status: 'done',
      pending: false,
      review: 'a1b2c3d4e5f6a1b2c3d4e5f6',
      error: false,
    },
  ],
  carry: [],
  player: {
    name: 'Demo Builder',
    login: 'demo-builder',
    avatar: '',
    work: 2420,
    bonus: 240,
    xp: 2660,
    dayBonus: 20,
    dayXP: 15,
    first: isoOffset(-14),
    streak: 7,
    longest: 10,
    bestEnd: todayIso,
    activeDays: 12,
    directDays: 10,
    directStreak: 5,
    withoutCommits: 2,
    corroborated: 9,
    last: todayIso,
    level: 3,
  },
  league: {
    dates: [-6, -5, -4, -3, -2, -1, 0].map(isoOffset),
    asof: nowSec - 300,
    period: { start: isoOffset(-14), end: isoOffset(-1), projects: [{ repo: 'openai/codex', count: 25 }] },
    judge: {
      merges: 55,
      commits: 30,
      days: 15,
      why: 'Merged PR volume separates the top half while daily consistency rewards steady shipping.',
      day: todayIso,
      at: nowSec - 3600,
    },
    rows: {
      public: { login: 'demo-builder', origins: [], merges: [1, 0, 1, 1, 0, 1, 1], commits: [3, 2, 4, 3, 1, 2, 3] },
      full: { login: 'demo-builder', origins: [], merges: [1, 1, 2, 1, 1, 1, 2], commits: [5, 4, 6, 5, 3, 4, 5] },
      'rival-one': { login: 'rival-one', origins: [{ project: 'openai/codex', merges: 8 }], merges: [1, 1, 1, 1, 1, 1, 1], commits: [4, 3, 5, 4, 3, 4, 4] },
      'rival-two': { login: 'rival-two', origins: [{ project: 'openai/codex', merges: 4 }], merges: [0, 1, 0, 0, 1, 0, 0], commits: [2, 1, 2, 0, 1, 0, 1] },
    },
    boards: {
      public: [
        { key: 'rival-one', points: 100.0, rank: 1, beaten: 2 },
        { key: 'public', points: 50.0, rank: 2, beaten: 1 },
        { key: 'rival-two', points: 0.0, rank: 3, beaten: 0 },
      ],
      full: [
        { key: 'full', points: 100.0, rank: 1, beaten: 2 },
        { key: 'rival-one', points: 50.0, rank: 2, beaten: 1 },
        { key: 'rival-two', points: 0.0, rank: 3, beaten: 0 },
      ],
    },
  },
  archive: {
    columns: ['Codex','ChatGPT','Claude','Antigravity','Cursor','T3','Grok','starts','sent','texts','meet','edits','github','commits','merged','local','asks','tasks','steps','xp','bonus','active','direct','proof'],
    tracking: isoOffset(-6),
    sync: { github: nowSec - 600 },
    rows: Array.from({ length: 7 }, (_, i) => [isoOffset(i - 6), 3, 0, 1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 4, 3, 1, 2, 6, 1, 2, 22, 10, 1, 1, 2]),
  },
}

const seen = new Set()
const db = {
  prepare(sql) {
    return {
      sql,
      args: [],
      bind(...args) { this.args = args; return this },
      async first() {
        if (sql.includes('from days where day=?')) return { data: JSON.stringify(demoDay) }
        return null
      },
      async run() {
        if (sql.startsWith('insert or replace into seen')) seen.add(this.args[0])
        if (sql.startsWith('delete from seen')) seen.delete(this.args[0])
        return { success: true }
      },
    }
  },
  async batch(stmts) {
    return stmts.map((s) =>
      s.sql.includes('from days')
        ? { results: [{ day: todayIso, updated: nowSec }] }
        : { results: [...seen].map((id) => ({ id })) },
    )
  },
}

const env = {
  ALLOW_LOCAL_DEV: '1',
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

http
  .createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const webReq = new Request(`http://127.0.0.1:${port}${req.url}`, {
      method: req.method,
      headers: req.headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks),
    })
    const webRes = await worker.fetch(webReq, env)
    res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()))
    res.end(Buffer.from(await webRes.arrayBuffer()))
  })
  .listen(port, '127.0.0.1', () => {
    console.log(`Threadwatch synthetic preview running at http://127.0.0.1:${port}/threads/`)
  })
