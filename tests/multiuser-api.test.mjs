import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

import worker from '../deploy/worker.mjs'
import {
  DEFAULT_WEIGHTS,
  computeStandings,
  fetchGitHubBatch,
  fetchReferenceCohort,
  refreshLeague,
  validateReferenceRepos,
  validateWeights,
} from '../deploy/league-engine.mjs'

const SCHEMA_SQL = readFileSync(resolve('deploy/schema.multiuser.sql'), 'utf8')

/**
 * Minimal Cloudflare D1 adapter backed by Node's built-in node:sqlite DatabaseSync(':memory:')
 * with PRAGMA foreign_keys = ON and transactional batch().
 */
function createSqliteD1() {
  const rawDb = new DatabaseSync(':memory:')
  rawDb.exec('PRAGMA foreign_keys = ON;')
  rawDb.exec(SCHEMA_SQL)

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
        const stmt = rawDb.prepare(sql)
        const row = stmt.get(...boundArgs)
        if (!row) return null
        return colName ? row[colName] ?? null : { ...row }
      },
      async all() {
        const stmt = rawDb.prepare(sql)
        const rows = stmt.all(...boundArgs).map((r) => ({ ...r }))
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
          meta: {
            changes: Number(info.changes || 0),
            last_row_id: Number(info.lastInsertRowid || 0),
          },
        }
      },
    }
  }

  return {
    raw: rawDb,
    prepare(sql) {
      return makeStatement(sql, [])
    },
    async batch(statements) {
      rawDb.exec('BEGIN IMMEDIATE')
      try {
        const results = []
        for (const s of statements) {
          if (/^\s*SELECT\b/i.test(s.sql)) {
            results.push(await s.all())
          } else {
            results.push(await s.run())
          }
        }
        rawDb.exec('COMMIT')
        return results
      } catch (err) {
        rawDb.exec('ROLLBACK')
        throw err
      }
    },
    async exec(sql) {
      rawDb.exec(sql)
    },
    close() {
      rawDb.close()
    },
  }
}

function extractOAuthNonceCookie(res) {
  const sc = res.headers.get('Set-Cookie') || ''
  const match = /(tw_oauth_state=([^;]+))/.exec(sc)
  return match ? { pair: match[1], value: match[2] } : { pair: '', value: '' }
}

function extractSessionCookie(res) {
  const sc = res.headers.get('Set-Cookie') || ''
  const match = /(tw_session=[^;]+)/.exec(sc)
  return match ? match[1] : ''
}

function makeEnv(db, overrides = {}) {
  return {
    THREADS: db,
    ALLOW_LOCAL_DEV: '1',
    MULTIUSER: '1',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    INVITE_PEPPER: 'test-invite-pepper-fedcba9876543210',
    GITHUB_CLIENT_ID: 'gh-client-id-test',
    GITHUB_CLIENT_SECRET: 'gh-client-secret-test',
    GITHUB_TOKEN: 'gh-app-token-test',
    ...overrides,
  }
}

async function apiReq(env, path, { method = 'GET', origin = 'http://127.0.0.1:6195', cookie, bearer, headers = {}, body } = {}) {
  const url = `${origin}${path}`
  const hdrs = new Headers(headers)
  if (cookie) hdrs.set('Cookie', cookie)
  if (bearer) hdrs.set('Authorization', `Bearer ${bearer}`)
  if (method !== 'GET' && method !== 'HEAD') {
    if (!hdrs.has('Origin') && cookie) hdrs.set('Origin', origin)
    if (body !== undefined && typeof body !== 'string' && !(body instanceof Uint8Array) && !(body instanceof ReadableStream)) {
      if (!hdrs.has('Content-Type')) hdrs.set('Content-Type', 'application/json')
      body = JSON.stringify(body)
    }
  }
  return worker.fetch(new Request(url, { method, headers: hdrs, body }), env)
}

async function devLogin(env, { github_id, github_login, display_name, timezone = 'UTC', origin = 'http://127.0.0.1:6195' }) {
  const res = await apiReq(env, '/api/v1/auth/dev-login', {
    method: 'POST',
    origin,
    headers: { 'Content-Type': 'application/json' },
    body: { github_id, github_login, display_name, timezone },
  })
  assert.equal(res.status, 200)
  const cookie = extractSessionCookie(res)
  assert.ok(cookie.startsWith('tw_session='))
  const data = await res.json()
  return { cookie, user: data.user, setCookieHeader: res.headers.get('Set-Cookie') }
}

async function pairDevice(env, cookie, deviceName, origin = 'http://127.0.0.1:6195') {
  const startRes = await apiReq(env, '/api/v1/auth/device/start', {
    method: 'POST',
    origin,
    headers: { 'Content-Type': 'application/json' },
    body: { device_name: deviceName },
  })
  assert.equal(startRes.status, 200)
  const start = await startRes.json()
  assert.match(start.user_code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/)
  assert.equal(start.interval, 5)

  // Poll before approval -> authorization_pending
  const pendingRes = await apiReq(env, '/api/v1/auth/device/poll', {
    method: 'POST',
    origin,
    headers: { 'Content-Type': 'application/json' },
    body: { device_code: start.device_code },
  })
  assert.equal(pendingRes.status, 400)
  assert.equal((await pendingRes.json()).error, 'authorization_pending')

  // Approve via authenticated browser cookie + CSRF headers
  const approveRes = await apiReq(env, '/api/v1/auth/device/approve', {
    method: 'POST',
    origin,
    cookie,
    headers: { 'Sec-Fetch-Site': 'same-origin' },
    body: { user_code: start.user_code },
  })
  assert.equal(approveRes.status, 200)

  // Poll after approval -> exchanges once for tw_dev_ token
  const pollRes = await apiReq(env, '/api/v1/auth/device/poll', {
    method: 'POST',
    origin,
    headers: { 'Content-Type': 'application/json' },
    body: { device_code: start.device_code },
  })
  assert.equal(pollRes.status, 200)
  const tokenData = await pollRes.json()
  assert.ok(tokenData.access_token.startsWith('tw_dev_'))
  assert.equal(tokenData.scope, 'publish:write')

  // Re-polling the same device_code must fail (single-use)
  const replayRes = await apiReq(env, '/api/v1/auth/device/poll', {
    method: 'POST',
    origin,
    headers: { 'Content-Type': 'application/json' },
    body: { device_code: start.device_code },
  })
  assert.equal(replayRes.status, 400)
  assert.equal((await replayRes.json()).error, 'invalid_grant')

  return tokenData
}

function makeMockGitHubFetch(usersByLogin, { repoLeaders } = {}) {
  return async (url, init) => {
    assert.equal(url, 'https://api.github.com/graphql')
    const { query } = JSON.parse(init.body)

    // Reference repo cohort discovery query
    const repoMatch = /repo:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/.exec(query)
    if (repoMatch && repoLeaders) {
      const repo = repoMatch[1]
      const leaders = repoLeaders[repo] || []
      return new Response(
        JSON.stringify({
          data: {
            search: {
              issueCount: leaders.length,
              nodes: leaders.map((l, idx) => ({
                id: `ref-${repo}-${idx}`,
                author: { __typename: l.typename || 'User', login: l.login },
              })),
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }

    // Batched user + PR search query
    const data = {}
    const userRegex = /(u\d+):\s*user\(login:\s*"([^"]+)"\)/g
    let m
    while ((m = userRegex.exec(query)) !== null) {
      const alias = m[1]
      const idx = alias.slice(1)
      const login = m[2].toLowerCase()
      const spec = usersByLogin[login]
      if (!spec) {
        data[alias] = null
        data[`s${idx}`] = { issueCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }
        continue
      }
      data[alias] = {
        __typename: spec.typename || 'User',
        databaseId: spec.github_id,
        login: spec.login || login,
        name: spec.name || login,
        avatarUrl: spec.avatarUrl || '',
        contributionsCollection: {
          totalCommitContributions: (spec.publicCommits || []).reduce((s, x) => s + x.count, 0) +
            (spec.privateCommits || []).reduce((s, x) => s + x.count, 0),
          commitContributionsByRepository: [
            {
              repository: { visibility: 'PUBLIC' },
              contributions: {
                nodes: (spec.publicCommits || []).map((c) => ({
                  occurredAt: `${c.day}T12:00:00Z`,
                  commitCount: c.count,
                })),
              },
            },
            ...(spec.privateCommits?.length
              ? [
                  {
                    repository: { visibility: 'PRIVATE' },
                    contributions: {
                      nodes: spec.privateCommits.map((c) => ({
                        occurredAt: `${c.day}T15:00:00Z`,
                        commitCount: c.count,
                      })),
                    },
                  },
                ]
              : []),
          ],
        },
      }
      const prs = spec.prs || []
      data[`s${idx}`] = {
        issueCount: prs.length,
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: prs.map((pr, pIdx) => ({
          id: pr.id || `${login}-pr-${pIdx}`,
          mergedAt: `${pr.day}T18:00:00Z`,
          repository: { visibility: pr.visibility || 'PUBLIC' },
          author: { __typename: 'User', login: pr.author || login },
          mergedBy: pr.mergedBy ? { __typename: 'User', login: pr.mergedBy } : null,
          reviews: {
            nodes: (pr.approvers || []).map((approver) => ({
              state: 'APPROVED',
              author: { __typename: 'User', login: approver },
            })),
          },
        })),
      }
    }
    return new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}

test('League engine: validateWeights, computeStandings parity with league.py, reference repo validation, and public-only GraphQL batch', async () => {
  // validateWeights enforcement + deterministic fallback
  assert.deepEqual(validateWeights(null), DEFAULT_WEIGHTS)
  assert.deepEqual(validateWeights({ merges: 80, commits: 10, days: 10, why: 'bad' }), DEFAULT_WEIGHTS)
  assert.deepEqual(validateWeights({ merges: 50, commits: 29, days: 20, why: 'sum != 100' }), DEFAULT_WEIGHTS)
  assert.deepEqual(validateWeights({ merges: 50, commits: 30, days: 20, why: '   ' }), DEFAULT_WEIGHTS)
  assert.deepEqual(validateWeights({ merges: 55, commits: 30, days: 15, why: 'Merges lead.', model: 'test-judge' }), {
    merges: 55,
    commits: 30,
    days: 15,
    why: 'Merges lead.',
    model: 'test-judge',
  })

  // validateReferenceRepos strict validation + cap at 10
  assert.throws(() => validateReferenceRepos(['not-a-repo'], { strict: true }))
  assert.throws(
    () => validateReferenceRepos(Array.from({ length: 11 }, (_, i) => `org/repo-${i}`), { strict: true }),
  )
  assert.deepEqual(validateReferenceRepos(['openai/codex', 'zed-industries/zed']), [
    'openai/codex',
    'zed-industries/zed',
  ])

  // computeStandings parity with tests/test_league.py dataset
  const stats = (pulls, commits) => ({ merges: [0, 0, 0, 0, 0, 0, pulls], commits: [0, 0, 0, 0, 0, 0, commits] })
  const rows = {
    'aria-lin': stats(2, 2),
    p1: stats(2, 2),
    p2: stats(5, 1),
    p3: stats(0, 0),
  }
  const mixA = { merges: 55, commits: 30, days: 15, why: 'Test A' }
  const mixB = { merges: 40, commits: 45, days: 15, why: 'Test B' }
  const resA = computeStandings(rows, mixA, {
    memberLogins: ['aria-lin', 'p3'],
    referenceOrigins: { p2: [{ project: 'openai/codex', merges: 5 }] },
  })
  const byKey = Object.fromEntries(resA.standings.map((r) => [r.key, r]))
  assert.equal(resA.standings.length, 4)
  assert.equal(byKey['aria-lin'].rank, byKey.p1.rank)
  assert.equal(byKey.p3.points, 0)
  assert.equal(byKey['aria-lin'].beaten, 1)
  assert.equal(byKey.p2.origins[0].project, 'openai/codex')
  assert.equal(resA.joined.length, 2)
  assert.equal(resA.joined[0].key, 'aria-lin')
  assert.equal(resA.joined[0].rank, 1)
  assert.equal(resA.joined[0].beaten, 1)

  // Weight shift changes #1
  const resB = computeStandings(rows, mixB)
  assert.notEqual(resA.standings[0].key, resB.standings[0].key)

  // fetchGitHubBatch filters PRIVATE commits, skips bots, counts external_prs_merged accurately, keys by github_id
  const days = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']
  const mockFetch = makeMockGitHubFetch({
    'aria-lin': {
      github_id: 1001,
      name: 'Aria Lin',
      publicCommits: [{ day: '2026-12-13', count: 4 }],
      privateCommits: [{ day: '2026-12-13', count: 99 }],
      prs: [
        // Self-merged, no external approval -> public=1, external=0
        { day: '2026-12-13', author: 'aria-lin', mergedBy: 'aria-lin', approvers: [] },
        // Externally merged -> public=1, external=1
        { day: '2026-12-13', author: 'aria-lin', mergedBy: 'maintainer-x', approvers: [] },
        // Self-merged with external APPROVED review -> public=1, external=1
        { day: '2026-12-12', author: 'aria-lin', mergedBy: 'aria-lin', approvers: ['reviewer-y'] },
        // Private repo PR -> ignored!
        { day: '2026-12-13', visibility: 'PRIVATE', author: 'aria-lin', mergedBy: 'maintainer-x' },
      ],
    },
    'copy-bot': {
      github_id: 9001,
      typename: 'Bot',
      publicCommits: [{ day: '2026-12-13', count: 500 }],
    },
    'helper-robot': {
      github_id: 9002,
      typename: 'User',
      publicCommits: [{ day: '2026-12-13', count: 500 }],
    },
  })

  const batch = await fetchGitHubBatch(['aria-lin', 'copy-bot', 'helper-robot'], days, 'tok', mockFetch)
  assert.deepEqual(Object.keys(batch), ['1001'])
  assert.equal(batch['1001'].github_id, 1001)
  assert.equal(batch['1001'].days['2026-12-13'].public_commits, 4) // 99 private commits excluded!
  assert.equal(batch['1001'].days['2026-12-13'].public_prs_merged, 2)
  assert.equal(batch['1001'].days['2026-12-13'].external_prs_merged, 1)
  assert.equal(batch['1001'].days['2026-12-12'].public_prs_merged, 1)
  assert.equal(batch['1001'].days['2026-12-12'].external_prs_merged, 1)
})

test('GitHub OAuth PKCE flow, rename handling, /me preferences & global sync, logout, and dev-login gating', async () => {
  const db = createSqliteD1()
  try {
    assert.equal((await db.prepare('PRAGMA foreign_keys').first()).foreign_keys, 1)

    // dev-login MUST return 404 when ALLOW_LOCAL_DEV !== '1' or on non-loopback host
    const prodEnv = makeEnv(db, { ALLOW_LOCAL_DEV: '0' })
    assert.equal(
      (
        await apiReq(prodEnv, '/api/v1/auth/dev-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: { github_id: 1, github_login: 'blocked' },
        })
      ).status,
      404,
    )
    const nonLoopbackEnv = makeEnv(db, { ALLOW_LOCAL_DEV: '1' })
    assert.equal(
      (
        await apiReq(nonLoopbackEnv, '/api/v1/auth/dev-login', {
          method: 'POST',
          origin: 'https://board.example',
          headers: { 'Content-Type': 'application/json' },
          body: { github_id: 1, github_login: 'blocked' },
        })
      ).status,
      404,
    )

    // Full GitHub OAuth PKCE S256 start -> callback with mocked fetch
    let githubUserResponse = { id: 5001, login: 'Aria-Old', name: 'Aria Lin', avatar_url: 'https://avatars.githubusercontent.com/u/5001' }
    const oauthFetch = async (url, init) => {
      if (url === 'https://github.com/login/oauth/access_token') {
        const body = JSON.parse(init.body)
        assert.ok(body.code_verifier && body.code_verifier.length >= 32)
        return new Response(JSON.stringify({ access_token: 'gho_ephemeral_never_stored' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url === 'https://api.github.com/user') {
        assert.equal(init.headers.Authorization, 'Bearer gho_ephemeral_never_stored')
        return new Response(JSON.stringify(githubUserResponse), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }
    const oauthEnv = makeEnv(db, { ALLOW_LOCAL_DEV: '0', __FETCH__: oauthFetch })

    // Open-redirect protection on redirect_to (both // and ASCII control char /\t/evil.example)
    const openRedirStart = await apiReq(
      oauthEnv,
      '/api/v1/auth/github/start?redirect_to=%2F%09%2Fevil.example%2Fphish',
      { origin: 'https://board.example' },
    )
    assert.equal(openRedirStart.status, 302)
    const openRedirState = new URL(openRedirStart.headers.get('Location')).searchParams.get('state')
    const openRedirNonce = extractOAuthNonceCookie(openRedirStart)
    assert.ok(openRedirNonce.value.length >= 16)
    const openRedirRow = await db
      .prepare('SELECT redirect_to FROM oauth_states WHERE state_hash = ?')
      .bind(createHash('sha256').update(`${openRedirState}:${openRedirNonce.value}`).digest('hex'))
      .first()
    assert.equal(openRedirRow.redirect_to, '/threads/')

    const startRes = await apiReq(oauthEnv, '/api/v1/auth/github/start?redirect_to=/threads/', {
      origin: 'https://board.example',
    })
    assert.equal(startRes.status, 302)
    const authLocation = new URL(startRes.headers.get('Location'))
    assert.equal(authLocation.origin, 'https://github.com')
    assert.equal(authLocation.searchParams.get('scope'), 'read:user')
    assert.equal(authLocation.searchParams.get('code_challenge_method'), 'S256')
    assert.ok(authLocation.searchParams.get('code_challenge'))
    const state = authLocation.searchParams.get('state')
    const oauthNonce = extractOAuthNonceCookie(startRes)
    assert.ok(oauthNonce.pair.startsWith('tw_oauth_state='))

    // OAuth Login CSRF blocked: cross-browser callback without browser-bound tw_oauth_state cookie MUST fail (400)
    const csrfCb = await apiReq(
      oauthEnv,
      `/api/v1/auth/github/callback?code=test-auth-code&state=${encodeURIComponent(state)}`,
      { origin: 'https://board.example' },
    )
    assert.equal(csrfCb.status, 400)

    // Callback with matching tw_oauth_state cookie exchanges code, sets HttpOnly Secure SameSite=Lax session cookie
    const cbRes = await apiReq(
      oauthEnv,
      `/api/v1/auth/github/callback?code=test-auth-code&state=${encodeURIComponent(state)}`,
      { origin: 'https://board.example', cookie: oauthNonce.pair },
    )
    assert.equal(cbRes.status, 302)
    assert.equal(cbRes.headers.get('Location'), 'https://board.example/threads/')
    const sc = cbRes.headers.get('Set-Cookie') || ''
    assert.match(sc, /HttpOnly/i)
    assert.match(sc, /Secure/i)
    assert.match(sc, /SameSite=Lax/i)
    assert.match(sc, /Path=\//i)
    const cookie = extractSessionCookie(cbRes)

    // Replaying the same OAuth state must fail
    const replayCb = await apiReq(
      oauthEnv,
      `/api/v1/auth/github/callback?code=test-auth-code&state=${encodeURIComponent(state)}`,
      { origin: 'https://board.example', cookie: oauthNonce.pair },
    )
    assert.equal(replayCb.status, 400)

    // Verify GET /api/v1/me
    const me1 = await (await apiReq(oauthEnv, '/api/v1/me', { origin: 'https://board.example', cookie })).json()
    assert.equal(me1.user.github_id, 5001)
    assert.equal(me1.user.github_login, 'aria-old')
    assert.equal(me1.leagues.some((l) => l.visibility === 'global'), true)

    // GitHub rename: same github_id logs in as 'Aria-Lin' -> preserves user.id and updates login cleanly
    const start2 = await apiReq(oauthEnv, '/api/v1/auth/github/start', { origin: 'https://board.example' })
    const state2 = new URL(start2.headers.get('Location')).searchParams.get('state')
    const nonce2 = extractOAuthNonceCookie(start2)
    githubUserResponse = { id: 5001, login: 'Aria-Lin', name: 'Aria Lin', avatar_url: 'https://avatars.githubusercontent.com/u/5001' }
    const cb2 = await apiReq(
      oauthEnv,
      `/api/v1/auth/github/callback?code=code2&state=${encodeURIComponent(state2)}`,
      { origin: 'https://board.example', cookie: nonce2.pair },
    )
    assert.equal(cb2.status, 302)
    const cookie2 = extractSessionCookie(cb2)
    const me2 = await (await apiReq(oauthEnv, '/api/v1/me', { origin: 'https://board.example', cookie: cookie2 })).json()
    assert.equal(me2.user.id, me1.user.id)
    assert.equal(me2.user.github_login, 'aria-lin')

    // PATCH /api/v1/me updates display_name, timezone, public_profile, preferences, and syncs global league membership
    const patchRes = await apiReq(oauthEnv, '/api/v1/me', {
      method: 'PATCH',
      origin: 'https://board.example',
      cookie: cookie2,
      headers: { 'Sec-Fetch-Site': 'same-origin' },
      body: {
        display_name: 'Aria L.',
        timezone: 'America/Los_Angeles',
        public_profile: 1,
        joined_global_league: 0,
        preferences: { daily_xp_goal: 250, focus_mode: true },
      },
    })
    assert.equal(patchRes.status, 200)
    const me3 = await (await apiReq(oauthEnv, '/api/v1/me', { origin: 'https://board.example', cookie: cookie2 })).json()
    assert.equal(me3.user.display_name, 'Aria L.')
    assert.equal(me3.user.timezone, 'America/Los_Angeles')
    assert.equal(me3.user.public_profile, 1)
    assert.equal(me3.user.joined_global_league, 0)
    assert.equal(me3.preferences.daily_xp_goal, 250)
    assert.equal(me3.leagues.some((l) => l.visibility === 'global'), false)

    // Logout deletes session; subsequent /api/v1/me returns 401
    const logoutRes = await apiReq(oauthEnv, '/api/v1/auth/logout', {
      method: 'POST',
      origin: 'https://board.example',
      cookie: cookie2,
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    })
    assert.equal(logoutRes.status, 200)
    assert.match(logoutRes.headers.get('Set-Cookie') || '', /Max-Age=0/)
    assert.equal((await apiReq(oauthEnv, '/api/v1/me', { origin: 'https://board.example', cookie: cookie2 })).status, 401)
  } finally {
    db.close()
  }
})

test('Strict multi-tenant isolation: aria-lin & devon-park private boards, manager scorecards, impact reviews, review acks, and device revocation', async () => {
  const db = createSqliteD1()
  try {
    const env = makeEnv(db)
    const aria = await devLogin(env, {
      github_id: 2001,
      github_login: 'aria-lin',
      display_name: 'Aria Lin',
      timezone: 'America/Los_Angeles',
    })
    const devon = await devLogin(env, {
      github_id: 2002,
      github_login: 'devon-park',
      display_name: 'Devon Park',
      timezone: 'America/New_York',
    })

    // Pair separate devices via full OAuth Device Flow
    const ariaDevice = await pairDevice(env, aria.cookie, 'Aria MacBook Pro')
    const devonDevice = await pairDevice(env, devon.cookie, 'Devon ThinkPad')

    // Confirm /api/v1/me lists only caller's active devices and NEVER leaks token_hash
    const ariaMe = await (await apiReq(env, '/api/v1/me', { cookie: aria.cookie })).json()
    assert.equal(ariaMe.devices.length, 1)
    assert.equal(ariaMe.devices[0].id, ariaDevice.device_id)
    assert.equal('token_hash' in ariaMe.devices[0], false)

    const day = '2026-12-13'
    const now = Math.floor(Date.now() / 1000)
    const ariaPayload = {
      day,
      published: now,
      threads: [
        {
          id: 'aria-thread-1',
          title: 'ARIA_PRIVATE_CANARY roadmap refactor',
          company: 'Aria Stealth Corp',
          project: 'Secret Engine',
          agent: 'Codex',
          hosts: ['Aria MacBook Pro'],
          asks: [now - 300, now - 100],
          replies: 4,
          tasks: [{ name: 'Ship ARIA_PRIVATE_CANARY', done: 1, steps: [{ name: 'Verify', done: 1 }] }],
          status: 'done',
          review: 'aaaa1111bbbb2222cccc3333',
          active: now - 100,
          last: now - 100,
        },
      ],
      manager: {
        buckets: [{ name: 'Core Delivery', minutes: 180 }],
        project_progression: [{ project: 'Secret Engine', delta_pct: 25 }],
        daily_improvements: ['Batched code reviews cleanly'],
        scorecard: { efficiency: 92, quality: 95, focus: 88 },
      },
      archive: { columns: ['xp'], rows: [[day, 15]], tracking: day },
      sources: [{ host: 'Aria MacBook Pro', at: now, adapters: { Codex: 'ok' } }],
    }
    const devonPayload = {
      day,
      published: now,
      threads: [
        {
          id: 'devon-thread-1',
          title: 'DEVON_PRIVATE_CANARY database migration',
          company: 'Devon Labs',
          project: 'Vault',
          agent: 'Claude',
          hosts: ['Devon ThinkPad'],
          asks: [now - 200],
          replies: 2,
          tasks: [{ name: 'Run DEVON_PRIVATE_CANARY', done: 1, steps: [] }],
          status: 'done',
          review: 'dddd4444eeee5555ffff6666',
          active: now - 200,
          last: now - 200,
        },
      ],
      manager: {
        buckets: [{ name: 'Infra', minutes: 90 }],
        scorecard: { efficiency: 81, quality: 90, focus: 85 },
      },
    }

    const ariaRaw = JSON.stringify(ariaPayload)
    const pubAria = await apiReq(env, '/api/v1/publish/device', {
      method: 'POST',
      bearer: ariaDevice.access_token,
      headers: { 'Content-Type': 'application/json' },
      body: ariaRaw,
    })
    assert.equal(pubAria.status, 204)
    assert.equal(
      pubAria.headers.get('X-Threadwatch-SHA256'),
      createHash('sha256').update(ariaRaw).digest('hex'),
    )

    const pubDevon = await apiReq(env, '/api/v1/publish/device', {
      method: 'POST',
      bearer: devonDevice.access_token,
      headers: { 'Content-Type': 'application/json' },
      body: devonPayload,
    })
    assert.equal(pubDevon.status, 204)

    // Seed private impact reviews for each participant
    await db
      .prepare('INSERT INTO user_impact_reviews (user_id, end_day, data_json, created_at) VALUES (?, ?, ?, unixepoch())')
      .bind(aria.user.id, day, JSON.stringify({ summary: 'ARIA_PRIVATE_CANARY 12w impact' }))
      .run()
    await db
      .prepare('INSERT INTO user_impact_reviews (user_id, end_day, data_json, created_at) VALUES (?, ?, ?, unixepoch())')
      .bind(devon.user.id, day, JSON.stringify({ summary: 'DEVON_PRIVATE_CANARY 12w impact' }))
      .run()

    // Verify strictly isolated GET /api/v1/board
    const ariaBoardRes = await apiReq(env, `/api/v1/board?day=${day}`, { cookie: aria.cookie })
    assert.equal(ariaBoardRes.status, 200)
    const ariaBoardText = await ariaBoardRes.text()
    assert.ok(ariaBoardText.includes('ARIA_PRIVATE_CANARY'))
    assert.equal(ariaBoardText.includes('DEVON_PRIVATE_CANARY'), false)
    const ariaBoard = JSON.parse(ariaBoardText)
    assert.equal(ariaBoard.manager.scorecard.efficiency, 92)
    assert.equal(ariaBoard.manager.scorecard.quality, 95)
    assert.equal(ariaBoard.manager.scorecard.focus, 88)
    assert.deepEqual(ariaBoard.manager.daily_improvements, ['Batched code reviews cleanly'])
    assert.equal(ariaBoard.player.work, 15) // 2 asks + 10 task + 3 step

    const devonBoardRes = await apiReq(env, `/api/v1/board?day=${day}`, { cookie: devon.cookie })
    assert.equal(devonBoardRes.status, 200)
    const devonBoardText = await devonBoardRes.text()
    assert.ok(devonBoardText.includes('DEVON_PRIVATE_CANARY'))
    assert.equal(devonBoardText.includes('ARIA_PRIVATE_CANARY'), false)

    // Verify strictly isolated GET /api/v1/board/impact
    const ariaImpact = await (await apiReq(env, '/api/v1/board/impact', { cookie: aria.cookie })).json()
    const devonImpact = await (await apiReq(env, '/api/v1/board/impact', { cookie: devon.cookie })).json()
    assert.equal(ariaImpact.summary, 'ARIA_PRIVATE_CANARY 12w impact')
    assert.equal(devonImpact.summary, 'DEVON_PRIVATE_CANARY 12w impact')

    // Verify cross-user review acknowledgment cannot tamper with Aria's seen list
    assert.equal(
      (
        await apiReq(env, '/api/v1/board/review', {
          method: 'POST',
          cookie: aria.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
          body: { id: 'aaaa1111bbbb2222cccc3333', seen: true },
        })
      ).status,
      200,
    )
    // Devon tries to unmark Aria's review ID -> affects only Devon's user_seen (no-op for Aria!)
    assert.equal(
      (
        await apiReq(env, '/api/v1/board/review', {
          method: 'POST',
          cookie: devon.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
          body: { id: 'aaaa1111bbbb2222cccc3333', seen: false },
        })
      ).status,
      200,
    )
    const ariaBoardAfter = await (await apiReq(env, `/api/v1/board?day=${day}`, { cookie: aria.cookie })).json()
    assert.deepEqual(ariaBoardAfter.seen, ['aaaa1111bbbb2222cccc3333'])

    // Verify Devon CANNOT revoke Aria's device token
    const tamperRevoke = await apiReq(env, `/api/v1/devices/${ariaDevice.device_id}`, {
      method: 'DELETE',
      cookie: devon.cookie,
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    })
    assert.equal(tamperRevoke.status, 404)
    // Aria's device still works!
    const stillWorks = await apiReq(env, '/api/v1/publish/device', {
      method: 'POST',
      bearer: ariaDevice.access_token,
      headers: { 'Content-Type': 'application/json' },
      body: { ...ariaPayload, published: now + 1 },
    })
    assert.equal(stillWorks.status, 204)
  } finally {
    db.close()
  }
})

test('Concurrent multi-device merge (CAS retry), stale pulse guard, oversize streaming limit, and soft-revoke preserving pulses', async () => {
  const db = createSqliteD1()
  try {
    const env = makeEnv(db)
    const aria = await devLogin(env, {
      github_id: 2101,
      github_login: 'aria-lin',
      display_name: 'Aria Lin',
    })

    const laptop = await pairDevice(env, aria.cookie, 'MacBook Air')
    const studio = await pairDevice(env, aria.cookie, 'Mac Studio')

    const day = '2026-12-13'
    const now = Math.floor(Date.now() / 1000)

    const laptopBody = {
      day,
      published: now,
      host: 'MacBook Air',
      health: { Codex: 'ok' },
      threads: [
        {
          id: 'shared-1',
          title: 'Initial draft',
          hosts: ['MacBook Air'],
          asks: [now - 500, now - 400],
          replies: 2,
          classified_at: now - 400,
          active: now - 400,
          last: now - 400,
          tasks: [{ name: 'Draft spec', done: 0, steps: [] }],
        },
        {
          id: 'laptop-only',
          title: 'Offline laptop thread',
          hosts: ['MacBook Air'],
          asks: [now - 300],
          replies: 1,
          active: now - 300,
          last: now - 300,
          tasks: [],
        },
      ],
    }

    const studioBody = {
      day,
      published: now + 2,
      host: 'Mac Studio',
      health: { Antigravity: 'ok' },
      threads: [
        {
          id: 'shared-1',
          title: 'Final merged spec',
          hosts: ['Mac Studio'],
          asks: [now - 400, now - 100],
          replies: 5,
          classified_at: now - 100,
          active: now - 100,
          last: now - 100,
          tasks: [{ name: 'Draft spec', done: 1, steps: [{ name: 'Ship', done: 1 }] }],
        },
        {
          id: 'studio-only',
          title: 'Heavy workstation run',
          hosts: ['Mac Studio'],
          asks: [now - 50],
          replies: 3,
          active: now - 50,
          last: now - 50,
          tasks: [{ name: 'Benchmark', done: 1, steps: [] }],
        },
      ],
    }

    // Fire both device publishes concurrently
    const [r1, r2] = await Promise.all([
      apiReq(env, '/api/v1/publish/device', {
        method: 'POST',
        bearer: laptop.access_token,
        headers: { 'Content-Type': 'application/json' },
        body: laptopBody,
      }),
      apiReq(env, '/api/v1/publish/device', {
        method: 'POST',
        bearer: studio.access_token,
        headers: { 'Content-Type': 'application/json' },
        body: studioBody,
      }),
    ])
    assert.equal(r1.status, 204)
    assert.equal(r2.status, 204)

    const board = await (await apiReq(env, `/api/v1/board?day=${day}`, { cookie: aria.cookie })).json()
    const ids = board.threads.map((t) => t.id).sort()
    assert.deepEqual(ids, ['laptop-only', 'shared-1', 'studio-only'])

    const shared = board.threads.find((t) => t.id === 'shared-1')
    assert.deepEqual([...shared.hosts].sort(), ['Mac Studio', 'MacBook Air'])
    assert.deepEqual(shared.asks, [now - 500, now - 400, now - 100])
    assert.equal(shared.title, 'Final merged spec') // newer classified_at won
    assert.equal(shared.tasks[0].done, 1)
    assert.deepEqual(board.sources.map((s) => s.host).sort(), ['Mac Studio', 'MacBook Air'])

    // Stale pulse (older published timestamp) rejected with 409
    const staleRes = await apiReq(env, '/api/v1/publish/device', {
      method: 'POST',
      bearer: studio.access_token,
      headers: { 'Content-Type': 'application/json' },
      body: { ...studioBody, published: now - 50 },
    })
    assert.equal(staleRes.status, 409)

    // Oversize stream-chunked body (> 1,800,000 bytes, no Content-Length) rejected with 413
    const enc = new TextEncoder()
    const bigStream = new ReadableStream({
      start(controller) {
        const chunk = enc.encode('x'.repeat(200_000))
        for (let i = 0; i < 10; i++) controller.enqueue(chunk)
        controller.close()
      },
    })
    const oversizeRes = await worker.fetch(
      new Request('http://127.0.0.1:6195/api/v1/publish/device', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${studio.access_token}`,
          'Content-Type': 'application/json',
        },
        body: bigStream,
        duplex: 'half',
      }),
      env,
    )
    assert.equal(oversizeRes.status, 413)

    // Soft-revoke MacBook Air: blocks future uploads (401) while preserving user_device_pulses (ON DELETE RESTRICT)
    const revRes = await apiReq(env, `/api/v1/devices/${laptop.device_id}`, {
      method: 'DELETE',
      cookie: aria.cookie,
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    })
    assert.equal(revRes.status, 200)

    const revokedPub = await apiReq(env, '/api/v1/publish/device', {
      method: 'POST',
      bearer: laptop.access_token,
      headers: { 'Content-Type': 'application/json' },
      body: { ...laptopBody, published: now + 10 },
    })
    assert.equal(revokedPub.status, 401)

    const preservedPulse = await db
      .prepare('SELECT device_id, day FROM user_device_pulses WHERE user_id = ? AND device_id = ? AND day = ?')
      .bind(aria.user.id, laptop.device_id, day)
      .first()
    assert.equal(preservedPulse.device_id, laptop.device_id)

    const meAfter = await (await apiReq(env, '/api/v1/me', { cookie: aria.cookie })).json()
    assert.deepEqual(meAfter.devices.map((d) => d.id), [studio.device_id])
  } finally {
    db.close()
  }
})

test('Invite-only leagues, uniform 404 isolation, rotation, dynamic share_coop_stats, refreshLeague, UTC league_bonus anti-spoofing, public card, and MULTIUSER worker routing', async () => {
  const db = createSqliteD1()
  try {
    const day = '2026-12-13'
    const judgeInputs = []
    const mockJudge = async (anonymousTuples) => {
      judgeInputs.push(anonymousTuples)
      return { merges: 55, commits: 30, days: 15, why: 'PR merges lead separation today.', model: 'mock-judge' }
    }

    let ghMockUsers = {
      'aria-lin': {
        github_id: 3001,
        name: 'Aria Lin',
        publicCommits: [{ day: '2026-12-13', count: 12 }, { day: '2026-12-12', count: 8 }],
        privateCommits: [{ day: '2026-12-13', count: 500 }],
        prs: [
          { day: '2026-12-13', author: 'aria-lin', mergedBy: 'reviewer-1' },
          { day: '2026-12-12', author: 'aria-lin', mergedBy: 'reviewer-1' },
          { day: '2026-12-11', author: 'aria-lin', mergedBy: 'aria-lin', approvers: ['reviewer-2'] },
        ],
      },
      'devon-park': {
        github_id: 3002,
        name: 'Devon Park',
        publicCommits: [{ day: '2026-12-13', count: 5 }],
        prs: [{ day: '2026-12-13', author: 'devon-park', mergedBy: 'devon-park' }],
      },
      'kai-chen': {
        github_id: 3003,
        name: 'Kai Chen',
        publicCommits: [],
        prs: [],
      },
    }

    const env = makeEnv(db, {
      __FETCH__: (...args) => makeMockGitHubFetch(ghMockUsers)(...args),
      __JUDGE__: mockJudge,
      ASSETS: {
        async fetch() {
          return new Response('<html>SPA</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
        },
      },
    })

    const aria = await devLogin(env, { github_id: 3001, github_login: 'aria-lin', display_name: 'Aria Lin' })
    const devon = await devLogin(env, { github_id: 3002, github_login: 'devon-park', display_name: 'Devon Park' })
    const kai = await devLogin(env, { github_id: 3003, github_login: 'kai-chen', display_name: 'Kai Chen' })

    // Pair Aria's device and try to SPOOF league_bonus = 99999 in publish payload!
    const ariaDev = await pairDevice(env, aria.cookie, 'Aria Laptop')
    const now = Math.floor(Date.now() / 1000)
    const spoofPub = await apiReq(env, '/api/v1/publish/device', {
      method: 'POST',
      bearer: ariaDev.access_token,
      headers: { 'Content-Type': 'application/json' },
      body: {
        day,
        published: now,
        league_bonus: 99999,
        player: { bonus: 99999, level: 99 },
        threads: [
          {
            id: 'aria-work-1',
            title: 'ARIA_PRIVATE_CANARY secret feature',
            asks: [now - 60, now - 30],
            tasks: [{ name: 'Done', done: 1, steps: [] }],
            active: now - 30,
            last: now - 30,
          },
        ],
      },
    })
    assert.equal(spoofPub.status, 204)

    // Verify spoofed league_bonus was completely ignored (work_xp = 12, league_bonus = 0)
    const boardBeforeRefresh = await (await apiReq(env, `/api/v1/board?day=${day}`, { cookie: aria.cookie })).json()
    assert.equal(boardBeforeRefresh.player.work, 12)
    assert.equal(boardBeforeRefresh.player.bonus, 0)
    assert.equal(boardBeforeRefresh.player.dayBonus, 0)

    // Reject coop_xp on public room and invalid reference_repos
    assert.equal(
      (
        await apiReq(env, '/api/v1/leagues', {
          method: 'POST',
          cookie: aria.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
          body: { name: 'Bad Public', visibility: 'public', scoring_mode: 'coop_xp' },
        })
      ).status,
      400,
    )
    assert.equal(
      (
        await apiReq(env, '/api/v1/leagues', {
          method: 'POST',
          cookie: aria.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
          body: { name: 'Bad Repos', visibility: 'public', reference_repos: ['invalid repo!!'] },
        })
      ).status,
      400,
    )

    // Aria creates invite-only room with coop_xp enabled
    const createRes = await apiReq(env, '/api/v1/leagues', {
      method: 'POST',
      cookie: aria.cookie,
      headers: { 'Sec-Fetch-Site': 'same-origin' },
      body: {
        name: 'Weekend Shippers',
        slug: 'weekend-shippers',
        visibility: 'invite',
        scoring_mode: 'coop_xp',
        include_reference_cohort: 0,
        invite_max_uses: 2,
      },
    })
    assert.equal(createRes.status, 201)
    const created = await createRes.json()
    assert.ok(created.invite_code && created.invite_code.length >= 24)
    const roomId = created.league.id

    // Verify invite code is stored hashed (never plaintext) in DB
    const dbLeague = await db.prepare('SELECT invite_code_hash FROM leagues WHERE id = ?').bind(roomId).first()
    assert.notEqual(dbLeague.invite_code_hash, created.invite_code)
    assert.match(dbLeague.invite_code_hash, /^[a-f0-9]{64}$/)

    // Uniform 404 isolation: non-member Devon gets identical 404 on standings & slug join
    const nonMemberStandings = await apiReq(env, `/api/v1/leagues/${roomId}/standings`, { cookie: devon.cookie })
    const missingStandings = await apiReq(env, '/api/v1/leagues/lg_does_not_exist/standings', { cookie: devon.cookie })
    assert.equal(nonMemberStandings.status, 404)
    assert.equal(missingStandings.status, 404)
    assert.equal(await nonMemberStandings.text(), await missingStandings.text())
    assert.equal(
      (
        await apiReq(env, '/api/v1/leagues/join', {
          method: 'POST',
          cookie: devon.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
          body: { slug: 'weekend-shippers' },
        })
      ).status,
      404,
    )

    // Devon joins via valid invite code
    const joinDevon = await apiReq(env, '/api/v1/leagues/join', {
      method: 'POST',
      cookie: devon.cookie,
      headers: { 'Sec-Fetch-Site': 'same-origin' },
      body: { invite_code: created.invite_code },
    })
    assert.equal(joinDevon.status, 200)

    // Non-owner Devon cannot rotate invite code -> 403
    assert.equal(
      (
        await apiReq(env, `/api/v1/leagues/${roomId}/invite/rotate`, {
          method: 'POST',
          cookie: devon.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
        })
      ).status,
      403,
    )

    // Owner Aria rotates invite code -> old code stops working, new code lets Kai join
    const rotRes = await apiReq(env, `/api/v1/leagues/${roomId}/invite/rotate`, {
      method: 'POST',
      cookie: aria.cookie,
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    })
    assert.equal(rotRes.status, 200)
    const rotated = await rotRes.json()
    assert.notEqual(rotated.invite_code, created.invite_code)

    assert.equal(
      (
        await apiReq(env, '/api/v1/leagues/join', {
          method: 'POST',
          cookie: kai.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
          body: { invite_code: created.invite_code },
        })
      ).status,
      404,
    )
    assert.equal(
      (
        await apiReq(env, '/api/v1/leagues/join', {
          method: 'POST',
          cookie: kai.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
          body: { invite_code: rotated.invite_code },
        })
      ).status,
      200,
    )

    // Trigger refreshLeague on Global League and Invite Room via POST /refresh & worker.scheduled()
    const globalRefRes = await apiReq(env, '/api/v1/leagues/global/refresh', {
      method: 'POST',
      cookie: aria.cookie,
      headers: { 'Sec-Fetch-Site': 'same-origin' },
      body: { day },
    })
    assert.equal(globalRefRes.status, 200)

    const schedRes = await worker.scheduled({ scheduledTime: Date.parse(`${day}T18:00:00Z`) }, env, null)
    assert.equal(schedRes.refreshed, 2)
    assert.equal(schedRes.errors.length, 0)

    // Judge received strictly sorted anonymous [merges, commits, active_days] tuples (no handles or 500 private commits!)
    assert.ok(judgeInputs.length >= 1)
    const serializedJudgeInput = JSON.stringify(judgeInputs[0])
    assert.equal(serializedJudgeInput.includes('aria'), false)
    assert.equal(serializedJudgeInput.includes('500'), false)

    // Verify Global League standings & server-computed UTC high-water league_bonus
    // Aria beat 2 players (devon, kai) -> beaten = 2 -> league_bonus = 20!
    // Devon beat 1 player (kai) -> beaten = 1 -> league_bonus = 10!
    // Kai had 0 activity -> points = 0.0, beaten = 0 -> league_bonus = 0!
    const globalStandings = await (
      await apiReq(env, `/api/v1/leagues/global/standings?day=${day}&cohort=joined`)
    ).json()
    assert.equal(globalStandings.source, 'verified_github')
    assert.deepEqual(
      globalStandings.standings.map((s) => [s.github_login, s.rank, s.beaten, s.points]),
      [
        ['aria-lin', 1, 2, 100],
        ['devon-park', 2, 1, 50],
        ['kai-chen', 3, 0, 0],
      ],
    )
    assert.equal(globalStandings.coop.length, 0) // Never expose co-op on global league

    const ariaBoardAfter = await (await apiReq(env, `/api/v1/board?day=${day}`, { cookie: aria.cookie })).json()
    assert.equal(ariaBoardAfter.player.work, 12)
    assert.equal(ariaBoardAfter.player.dayBonus, 20)
    assert.equal(ariaBoardAfter.player.bonus, 20)
    assert.equal(ariaBoardAfter.player.xp, 32)
    assert.equal(ariaBoardAfter.player.level, 1)

    // High-water mark verification: even if Aria's beaten drops to 0 on a later refresh the same UTC day, bonus stays 20!
    ghMockUsers = {
      ...ghMockUsers,
      'aria-lin': { github_id: 3001, name: 'Aria Lin', publicCommits: [], prs: [] },
    }
    await refreshLeague(db, 'global', {
      day,
      forceRefresh: true,
      githubToken: 'tok',
      fetchImpl: makeMockGitHubFetch(ghMockUsers),
      judgeFn: mockJudge,
    })
    const ariaJourney = await db
      .prepare('SELECT league_bonus FROM user_journey WHERE user_id = ? AND day = ?')
      .bind(aria.user.id, day)
      .first()
    assert.equal(ariaJourney.league_bonus, 20)

    // Dynamic share_coop_stats opt-in / opt-out on invite room
    const roomStandings0 = await (
      await apiReq(env, `/api/v1/leagues/${roomId}/standings?day=${day}`, { cookie: devon.cookie })
    ).json()
    assert.equal(roomStandings0.coop.length, 0)

    // Aria opts in
    assert.equal(
      (
        await apiReq(env, `/api/v1/leagues/${roomId}/membership`, {
          method: 'PATCH',
          cookie: aria.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
          body: { share_coop_stats: 1 },
        })
      ).status,
      200,
    )
    const roomStandings1 = await (
      await apiReq(env, `/api/v1/leagues/${roomId}/standings?day=${day}`, { cookie: devon.cookie })
    ).json()
    assert.equal(roomStandings1.coop.length, 1)
    assert.equal(roomStandings1.coop[0].github_login, 'aria-lin')
    assert.equal(roomStandings1.coop[0].source, 'collector_telemetry')
    assert.equal(roomStandings1.coop[0].work_xp, 12)
    assert.equal(JSON.stringify(roomStandings1).includes('ARIA_PRIVATE_CANARY'), false)

    // Verify materialized league_standings.data_json NEVER stores co-op telemetry!
    const storedStandings = await db
      .prepare('SELECT data_json FROM league_standings WHERE league_id = ? AND day = ?')
      .bind(roomId, day)
      .first()
    assert.equal(storedStandings.data_json.includes('collector_telemetry'), false)
    assert.equal(storedStandings.data_json.includes('work_xp'), false)

    // Aria opts out -> disappears IMMEDIATELY on next read!
    assert.equal(
      (
        await apiReq(env, `/api/v1/leagues/${roomId}/membership`, {
          method: 'PATCH',
          cookie: aria.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
          body: { share_coop_stats: 0 },
        })
      ).status,
      200,
    )
    const roomStandings2 = await (
      await apiReq(env, `/api/v1/leagues/${roomId}/standings?day=${day}`, { cookie: devon.cookie })
    ).json()
    assert.equal(roomStandings2.coop.length, 0)

    // Public builder card /api/v1/u/aria-lin -> 404 until public_profile = 1
    assert.equal((await apiReq(env, '/api/v1/u/aria-lin')).status, 404)
    assert.equal(
      (
        await apiReq(env, '/api/v1/me', {
          method: 'PATCH',
          cookie: aria.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
          body: { public_profile: 1 },
        })
      ).status,
      200,
    )
    const cardRes = await apiReq(env, '/api/v1/u/aria-lin')
    assert.equal(cardRes.status, 200)
    const cardText = await cardRes.text()
    assert.equal(cardText.includes('ARIA_PRIVATE_CANARY'), false)
    const card = JSON.parse(cardText)
    assert.equal(card.verified_github.source, 'verified_github')
    assert.equal(card.collector_telemetry.source, 'collector_telemetry')
    assert.equal(card.collector_telemetry.work_xp, 12)

    // Leaving global league syncs users.joined_global_league = 0
    const leaveRes = await apiReq(env, '/api/v1/leagues/global/leave', {
      method: 'DELETE',
      cookie: kai.cookie,
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    })
    assert.equal(leaveRes.status, 200)
    const kaiMe = await (await apiReq(env, '/api/v1/me', { cookie: kai.cookie })).json()
    assert.equal(kaiMe.user.joined_global_league, 0)

    // Worker MULTIUSER=1 routing: unauthenticated static SPA allowed, legacy /api/threads still protected (403)!
    const prodMultiEnv = makeEnv(db, {
      ALLOW_LOCAL_DEV: '0',
      MULTIUSER: '1',
      ALLOWED_EMAILS: 'owner@example.test',
      ASSETS: env.ASSETS,
    })
    assert.equal((await worker.fetch(new Request('https://board.example/'), prodMultiEnv)).status, 302)
    assert.equal((await worker.fetch(new Request('https://board.example/threads/'), prodMultiEnv)).status, 200)
    assert.equal((await worker.fetch(new Request('https://board.example/api/threads'), prodMultiEnv)).status, 403)
  } finally {
    db.close()
  }
})

test('Strict CSRF rejection across all cookie-authenticated mutating routes', async () => {
  const db = createSqliteD1()
  try {
    const env = makeEnv(db)
    const origin = 'http://127.0.0.1:6195'
    const aria = await devLogin(env, { github_id: 4001, github_login: 'aria-lin', display_name: 'Aria Lin' })
    const dev = await pairDevice(env, aria.cookie, 'Test Device')
    const leagueRes = await apiReq(env, '/api/v1/leagues', {
      method: 'POST',
      cookie: aria.cookie,
      headers: { 'Sec-Fetch-Site': 'same-origin' },
      body: { name: 'CSRF Room', visibility: 'invite' },
    })
    const { league } = await leagueRes.json()

    const cases = [
      { method: 'PATCH', path: '/api/v1/me', body: JSON.stringify({ display_name: 'Hack' }) },
      { method: 'POST', path: '/api/v1/auth/device/approve', body: JSON.stringify({ user_code: 'AAAA-BBBB' }) },
      { method: 'POST', path: '/api/v1/board/review', body: JSON.stringify({ id: 'a'.repeat(24), seen: true }) },
      { method: 'POST', path: '/api/v1/leagues', body: JSON.stringify({ name: 'Evil', visibility: 'public' }) },
      { method: 'POST', path: '/api/v1/leagues/join', body: JSON.stringify({ slug: 'global' }) },
      { method: 'PATCH', path: `/api/v1/leagues/${league.id}/membership`, body: JSON.stringify({ share_coop_stats: 1 }) },
      { method: 'DELETE', path: `/api/v1/devices/${dev.device_id}` },
      { method: 'POST', path: '/api/v1/auth/logout' },
    ]

    for (const c of cases) {
      // 1. Cross-origin Origin header
      const badOrigin = await worker.fetch(
        new Request(`${origin}${c.path}`, {
          method: c.method,
          headers: {
            Cookie: aria.cookie,
            Origin: 'https://attacker.example',
            'Sec-Fetch-Site': 'same-origin',
            ...(c.body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: c.body,
        }),
        env,
      )
      assert.equal(badOrigin.status, 403, `Expected 403 for bad Origin on ${c.method} ${c.path}`)

      // 2. Sec-Fetch-Site: cross-site
      const crossSite = await worker.fetch(
        new Request(`${origin}${c.path}`, {
          method: c.method,
          headers: {
            Cookie: aria.cookie,
            Origin: origin,
            'Sec-Fetch-Site': 'cross-site',
            ...(c.body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: c.body,
        }),
        env,
      )
      assert.equal(crossSite.status, 403, `Expected 403 for Sec-Fetch-Site: cross-site on ${c.method} ${c.path}`)

      // 3. Invalid Content-Type
      const badCt = await worker.fetch(
        new Request(`${origin}${c.path}`, {
          method: c.method,
          headers: {
            Cookie: aria.cookie,
            Origin: origin,
            'Sec-Fetch-Site': 'same-origin',
            'Content-Type': 'text/plain',
          },
          body: c.body || 'payload=1',
        }),
        env,
      )
      assert.equal(badCt.status, 403, `Expected 403 for text/plain Content-Type on ${c.method} ${c.path}`)
    }
  } finally {
    db.close()
  }
})

test('CAS version contention retry preserves threads, monotonic level never regresses, and expired sessions/tokens fail closed', async () => {
  const db = createSqliteD1()
  try {
    const env = makeEnv(db)
    const aria = await devLogin(env, { github_id: 5101, github_login: 'aria-lin', display_name: 'Aria Lin' })
    const devA = await pairDevice(env, aria.cookie, 'Laptop A')
    const devB = await pairDevice(env, aria.cookie, 'Laptop B')

    const day1 = '2026-12-12'
    const day2 = '2026-12-13'
    const now = Math.floor(Date.now() / 1000)

    // Initial publish from Laptop A creates user_days version = 1 and crosses 1000 XP -> level 2
    const heavyTasks = Array.from({ length: 105 }, (_, i) => ({ name: `Task ${i}`, done: 1, steps: [] }))
    assert.equal(
      (
        await apiReq(env, '/api/v1/publish/device', {
          method: 'POST',
          bearer: devA.access_token,
          headers: { 'Content-Type': 'application/json' },
          body: {
            day: day1,
            published: now,
            threads: [{ id: 't-a', title: 'From A', asks: [now], tasks: heavyTasks, active: now, last: now }],
          },
        })
      ).status,
      204,
    )

    const b1 = await (await apiReq(env, `/api/v1/board?day=${day1}`, { cookie: aria.cookie })).json()
    assert.equal(b1.player.work, 1051)
    assert.equal(b1.player.level, 2)

    // Inject a genuine CAS conflict on the very first UPDATE user_days ... WHERE version = ?
    let casConflictInjected = false
    const origPrepare = db.prepare.bind(db)
    const contestedDb = {
      ...db,
      prepare(sql) {
        const stmt = origPrepare(sql)
        if (/UPDATE\s+user_days[\s\S]*WHERE\s+user_id\s*=\s*\?\s*AND\s+day\s*=\s*\?\s*AND\s+version\s*=\s*\?/i.test(sql)) {
          const origBind = stmt.bind.bind(stmt)
          stmt.bind = (...params) => {
            const bound = origBind(...params)
            const origRun = bound.run.bind(bound)
            bound.run = async () => {
              if (!casConflictInjected) {
                casConflictInjected = true
                // Simulate concurrent writer bumping version right before our CAS UPDATE executes
                db.raw.prepare('UPDATE user_days SET version = version + 1 WHERE user_id = ? AND day = ?').run(aria.user.id, day1)
              }
              return origRun()
            }
            return bound
          }
        }
        return stmt
      },
    }

    const contestedEnv = makeEnv(contestedDb)
    const pubB = await apiReq(contestedEnv, '/api/v1/publish/device', {
      method: 'POST',
      bearer: devB.access_token,
      headers: { 'Content-Type': 'application/json' },
      body: {
        day: day1,
        published: now + 5,
        threads: [{ id: 't-b', title: 'From B', asks: [now + 5], tasks: [], active: now + 5, last: now + 5 }],
      },
    })
    assert.equal(pubB.status, 204)
    assert.equal(casConflictInjected, true)

    const bMerged = await (await apiReq(env, `/api/v1/board?day=${day1}`, { cookie: aria.cookie })).json()
    assert.deepEqual(bMerged.threads.map((t) => t.id).sort(), ['t-a', 't-b'])
    assert.equal(bMerged.version, 3) // v1 -> concurrent bump v2 -> CAS retry v3!

    // Day 2 with 0 XP still keeps monotonic level 2; reducing Day 1 tasks also never regresses level
    assert.equal(
      (
        await apiReq(env, '/api/v1/publish/device', {
          method: 'POST',
          bearer: devA.access_token,
          headers: { 'Content-Type': 'application/json' },
          body: { day: day2, published: now + 10, threads: [] },
        })
      ).status,
      204,
    )
    const b2 = await (await apiReq(env, `/api/v1/board?day=${day2}`, { cookie: aria.cookie })).json()
    assert.equal(b2.player.level, 2)

    // Expired device token fails closed (401)
    await db
      .prepare('UPDATE device_tokens SET expires_at = unixepoch() - 10 WHERE id = ?')
      .bind(devB.device_id)
      .run()
    assert.equal(
      (
        await apiReq(env, '/api/v1/publish/device', {
          method: 'POST',
          bearer: devB.access_token,
          headers: { 'Content-Type': 'application/json' },
          body: { day: day2, published: now + 20, threads: [] },
        })
      ).status,
      401,
    )

    // Expired session cookie fails closed (401)
    await db.prepare('UPDATE sessions SET expires_at = unixepoch() - 10 WHERE user_id = ?').bind(aria.user.id).run()
    assert.equal((await apiReq(env, '/api/v1/me', { cookie: aria.cookie })).status, 401)
  } finally {
    db.close()
  }
})

test('Cross-league GitHub cache deduplication, reference cohort views, invite limits/expiry, non-global bonus isolation, and member removal', async () => {
  const db = createSqliteD1()
  try {
    const day = '2026-12-13'
    let userBatchCalls = 0
    const mockUsers = {
      'aria-lin': {
        github_id: 6001,
        name: 'Aria Lin',
        publicCommits: [{ day, count: 6 }],
        prs: [{ day, author: 'aria-lin', mergedBy: 'reviewer' }],
      },
      'devon-park': {
        github_id: 6002,
        name: 'Devon Park',
        publicCommits: [{ day, count: 2 }],
        prs: [],
      },
      'ref-leader': {
        github_id: 6999,
        name: 'OSS Maintainer',
        publicCommits: [{ day, count: 20 }],
        prs: [
          { day, author: 'ref-leader', mergedBy: 'someone' },
          { day, author: 'ref-leader', mergedBy: 'someone' },
          { day, author: 'ref-leader', mergedBy: 'someone' },
        ],
      },
    }
    const baseFetch = makeMockGitHubFetch(mockUsers, {
      repoLeaders: {
        'openai/codex': [
          { login: 'ref-leader', typename: 'User' },
          { login: 'dependabot[bot]', typename: 'Bot' },
        ],
      },
    })
    const countingFetch = async (url, init) => {
      const { query } = JSON.parse(init.body)
      if (/u0:\s*user\(/.test(query)) userBatchCalls++
      return baseFetch(url, init)
    }

    const env = makeEnv(db, { __FETCH__: countingFetch })
    const aria = await devLogin(env, { github_id: 6001, github_login: 'aria-lin', display_name: 'Aria Lin' })
    const devon = await devLogin(env, { github_id: 6002, github_login: 'devon-park', display_name: 'Devon Park' })
    const kai = await devLogin(env, { github_id: 6003, github_login: 'kai-chen', display_name: 'Kai Chen' })

    // Create invite room with max_uses = 1 and reference repo cohort
    const roomRes = await apiReq(env, '/api/v1/leagues', {
      method: 'POST',
      cookie: aria.cookie,
      headers: { 'Sec-Fetch-Site': 'same-origin' },
      body: {
        name: 'Ref Bench',
        visibility: 'invite',
        include_reference_cohort: 1,
        reference_repos: ['openai/codex'],
        invite_max_uses: 1,
      },
    })
    assert.equal(roomRes.status, 201)
    const { league: room, invite_code: inviteCode } = await roomRes.json()

    // Devon joins (uses 1 of 1)
    assert.equal(
      (
        await apiReq(env, '/api/v1/leagues/join', {
          method: 'POST',
          cookie: devon.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
          body: { invite_code: inviteCode },
        })
      ).status,
      200,
    )
    // Kai is blocked because invite_max_uses = 1 is reached -> 403
    assert.equal(
      (
        await apiReq(env, '/api/v1/leagues/join', {
          method: 'POST',
          cookie: kai.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
          body: { invite_code: inviteCode },
        })
      ).status,
      403,
    )

    // Expired invite code rejected -> 403
    await db
      .prepare('UPDATE leagues SET invite_expires_at = unixepoch() - 60, invite_max_uses = NULL WHERE id = ?')
      .bind(room.id)
      .run()
    assert.equal(
      (
        await apiReq(env, '/api/v1/leagues/join', {
          method: 'POST',
          cookie: kai.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
          body: { invite_code: inviteCode },
        })
      ).status,
      403,
    )

    // Refresh invite room ONLY -> does NOT grant league_bonus (only Global League awards bonus!)
    await refreshLeague(db, room.id, {
      day,
      githubToken: 'tok',
      fetchImpl: countingFetch,
    })
    const ariaJourneyBeforeGlobal = await db
      .prepare('SELECT league_bonus FROM user_journey WHERE user_id = ? AND day = ?')
      .bind(aria.user.id, day)
      .first()
    assert.equal(ariaJourneyBeforeGlobal, null)

    // Check cohort=all includes reference leader (bot excluded!), while cohort=joined ranks only members
    const allStandings = await (
      await apiReq(env, `/api/v1/leagues/${room.id}/standings?day=${day}&cohort=all`, { cookie: aria.cookie })
    ).json()
    assert.deepEqual(
      allStandings.standings.map((s) => [s.github_login, s.is_member, s.rank]),
      [
        ['ref-leader', false, 1],
        ['aria-lin', true, 2],
        ['devon-park', true, 3],
      ],
    )
    assert.equal(allStandings.standings[0].origins[0].project, 'openai/codex')

    const joinedStandings = await (
      await apiReq(env, `/api/v1/leagues/${room.id}/standings?day=${day}&cohort=joined`, { cookie: aria.cookie })
    ).json()
    assert.deepEqual(
      joinedStandings.standings.map((s) => [s.github_login, s.is_member, s.rank]),
      [
        ['aria-lin', true, 1],
        ['devon-park', true, 2],
      ],
    )

    // Deduplication check: refreshing the same room again within TTL triggers 0 additional GitHub user batch calls!
    const callsAfterFirst = userBatchCalls
    await refreshLeague(db, room.id, { day, githubToken: 'tok', fetchImpl: countingFetch })
    assert.equal(userBatchCalls, callsAfterFirst)

    // GET /api/v1/leagues returns canonical global league + user's joined rooms
    const leaguesList = await (await apiReq(env, '/api/v1/leagues', { cookie: aria.cookie })).json()
    assert.equal(leaguesList.global.visibility, 'global')
    assert.equal(leaguesList.leagues.some((l) => l.id === room.id), true)

    // Non-dev /refresh authorization: non-member -> 404, non-owner member -> 403, owner -> 200
    const prodRefreshEnv = makeEnv(db, { ALLOW_LOCAL_DEV: '0', __FETCH__: countingFetch })
    assert.equal(
      (
        await apiReq(prodRefreshEnv, `/api/v1/leagues/${room.id}/refresh`, {
          method: 'POST',
          origin: 'https://board.example',
          cookie: kai.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
        })
      ).status,
      404,
    )
    assert.equal(
      (
        await apiReq(prodRefreshEnv, `/api/v1/leagues/${room.id}/refresh`, {
          method: 'POST',
          origin: 'https://board.example',
          cookie: devon.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
        })
      ).status,
      403,
    )
    assert.equal(
      (
        await apiReq(prodRefreshEnv, `/api/v1/leagues/${room.id}/refresh`, {
          method: 'POST',
          origin: 'https://board.example',
          cookie: aria.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
          body: { day },
        })
      ).status,
      200,
    )

    // Owner removes Devon from invite room -> Devon immediately gets uniform 404 on standings
    assert.equal(
      (
        await apiReq(env, `/api/v1/leagues/${room.id}/members/${devon.user.id}`, {
          method: 'DELETE',
          cookie: aria.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
        })
      ).status,
      200,
    )
    assert.equal(
      (await apiReq(env, `/api/v1/leagues/${room.id}/standings?day=${day}`, { cookie: devon.cookie })).status,
      404,
    )
  } finally {
    db.close()
  }
})

test('Critic hardening: P0 single-tenant gate, P1 bodyless/malformed/revoked/prototype/SPA routes, and P2 atomic invariants', async () => {
  const db = createSqliteD1()
  try {
    const env = makeEnv(db, {
      ASSETS: {
        async fetch(req) {
          return new Response(`ASSET:${new URL(req.url).pathname}`, { status: 200 })
        },
      },
    })

    // P0-3: When MULTIUSER is unset, /api/v1/* stays behind Cloudflare Access (403 unauth, 404 in local dev)
    const singleTenantProd = {
      THREADS: db,
      ALLOWED_EMAILS: 'owner@example.com',
      ALLOW_LOCAL_DEV: '0',
    }
    const blockedV1 = await worker.fetch(new Request('https://board.example/api/v1/leagues/global/standings'), singleTenantProd)
    assert.equal(blockedV1.status, 403)
    const singleTenantLocal = { THREADS: db, ALLOW_LOCAL_DEV: '1' }
    const disabledV1 = await worker.fetch(new Request('http://127.0.0.1:6195/api/v1/leagues/global/standings'), singleTenantLocal)
    assert.equal(disabledV1.status, 404)

    // P1-7: /threads redirects to /threads/; /join/:code and /u/:login rewrite to /threads/index.html
    const threadsNoSlash = await apiReq(env, '/threads')
    assert.equal(threadsNoSlash.status, 302)
    assert.equal(threadsNoSlash.headers.get('Location'), 'http://127.0.0.1:6195/threads/')
    const joinSpa = await apiReq(env, '/join/demo-code')
    assert.equal(joinSpa.status, 200)
    assert.equal(await joinSpa.text(), 'ASSET:/threads/index.html')
    const uSpa = await apiReq(env, '/u/aria-lin')
    assert.equal(uSpa.status, 200)
    assert.equal(await uSpa.text(), 'ASSET:/threads/index.html')

    // P1-4: Malformed percent-encoding returns 400 cleanly (never crashes with URIError)
    const badPath = await apiReq(env, '/api/v1/leagues/%E0%A4%A/standings')
    assert.equal(badPath.status, 400)

    const aria = await devLogin(env, { github_id: 7701, github_login: 'aria-lin', display_name: 'Aria Lin' })
    const devon = await devLogin(env, { github_id: 7702, github_login: 'devon-park', display_name: 'Devon Park' })
    const eve = await devLogin(env, { github_id: 7703, github_login: 'eve-outsider', display_name: 'Eve' })

    // P1-1: GET /api/v1/board includes numeric player.corroborated
    const board0 = await (await apiReq(env, '/api/v1/board', { cookie: aria.cookie })).json()
    assert.equal(typeof board0.player.corroborated, 'number')

    // P1-8: Soft-revoked Device A pulse is preserved when Device B publishes same day
    const day = '2026-12-14'
    const devA = await pairDevice(env, aria.cookie, 'MacBook A')
    const devB = await pairDevice(env, aria.cookie, 'Desktop B')
    assert.equal(
      (
        await apiReq(env, '/api/v1/publish/device', {
          method: 'POST',
          bearer: devA.access_token,
          body: { day, threads: [{ id: 't_from_dev_a', title: 'Task A', asks: [100], tasks: [] }] },
        })
      ).status,
      204,
    )
    // P1-2: Bodyless DELETE /api/v1/devices/:id succeeds with 200 (no Content-Type header)
    const revA = await apiReq(env, `/api/v1/devices/${devA.device_id}`, {
      method: 'DELETE',
      cookie: aria.cookie,
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    })
    assert.equal(revA.status, 200)
    assert.equal(
      (
        await apiReq(env, '/api/v1/publish/device', {
          method: 'POST',
          bearer: devB.access_token,
          body: { day, threads: [{ id: 't_from_dev_b', title: 'Task B', asks: [200], tasks: [] }] },
        })
      ).status,
      204,
    )
    const mergedBoard = await (await apiReq(env, `/api/v1/board?day=${day}`, { cookie: aria.cookie })).json()
    assert.deepEqual(
      mergedBoard.threads.map((t) => t.id).sort(),
      ['t_from_dev_a', 't_from_dev_b'],
    )

    // P1-5, P2-2, P2-3: Invite room local-dev refresh protection, rotated invite_max_uses reset, owner cannot leave
    const createRoom = await apiReq(env, '/api/v1/leagues', {
      method: 'POST',
      cookie: aria.cookie,
      headers: { 'Sec-Fetch-Site': 'same-origin' },
      body: { name: 'Secret Club', visibility: 'invite', invite_max_uses: 1, include_reference_cohort: 0 },
    })
    assert.equal(createRoom.status, 201)
    const { league: room, invite_code: code1 } = await createRoom.json()

    // Even with ALLOW_LOCAL_DEV='1', unauthenticated -> 401 and non-member -> 404 on invite room refresh
    assert.equal((await apiReq(env, `/api/v1/leagues/${room.id}/refresh`, { method: 'POST' })).status, 401)
    assert.equal(
      (
        await apiReq(env, `/api/v1/leagues/${room.id}/refresh`, {
          method: 'POST',
          cookie: eve.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
        })
      ).status,
      404,
    )

    // P2-3: Owner cannot leave invite room and orphan it
    assert.equal(
      (
        await apiReq(env, `/api/v1/leagues/${room.id}/leave`, {
          method: 'DELETE',
          cookie: aria.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
        })
      ).status,
      400,
    )

    // P2-2: Devon uses the 1st slot, then owner rotates with bodyless POST -> invite_uses resets to 0 so Eve can join!
    assert.equal(
      (
        await apiReq(env, '/api/v1/leagues/join', {
          method: 'POST',
          cookie: devon.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
          body: { invite_code: code1 },
        })
      ).status,
      200,
    )
    const rotRes = await apiReq(env, `/api/v1/leagues/${room.id}/invite/rotate`, {
      method: 'POST',
      cookie: aria.cookie,
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    })
    assert.equal(rotRes.status, 200)
    const { invite_code: code2 } = await rotRes.json()
    assert.equal(
      (
        await apiReq(env, '/api/v1/leagues/join', {
          method: 'POST',
          cookie: eve.cookie,
          headers: { 'Sec-Fetch-Site': 'same-origin' },
          body: { invite_code: code2 },
        })
      ).status,
      200,
    )

    // P2-4: Oversized preferences in PATCH /api/v1/me fails 400 atomically without mutating display_name
    const badPatch = await apiReq(env, '/api/v1/me', {
      method: 'PATCH',
      cookie: aria.cookie,
      headers: { 'Sec-Fetch-Site': 'same-origin' },
      body: { display_name: 'ShouldNotPersist', preferences: { blob: 'X'.repeat(9000) } },
    })
    assert.equal(badPatch.status, 400)
    const meAfterBadPatch = await (await apiReq(env, '/api/v1/me', { cookie: aria.cookie })).json()
    assert.equal(meAfterBadPatch.user.display_name, 'Aria Lin')

    // P1-2: Bodyless POST /api/v1/auth/logout succeeds with 200 and invalidates session
    const logoutRes = await apiReq(env, '/api/v1/auth/logout', {
      method: 'POST',
      cookie: eve.cookie,
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    })
    assert.equal(logoutRes.status, 200)
    assert.equal((await apiReq(env, '/api/v1/me', { cookie: eve.cookie })).status, 401)

    // P1-6: refreshLeague with empty GITHUB_TOKEN and default fetch skips live GraphQL cleanly without 401 crash
    const offlineRefresh = await refreshLeague(db, room.id, { day, githubToken: '', fetchImpl: undefined })
    assert.ok(offlineRefresh && Array.isArray(offlineRefresh.standings))

    // P1-9: Prototype-property login ('constructor') does not crash fetchReferenceCohort
    const protoCohort = await fetchReferenceCohort(['acme/repo'], day, 'tok', async () => ({
      ok: true,
      async json() {
        return {
          data: {
            search: {
              issueCount: 1,
              nodes: [{ id: 'pr1', author: { __typename: 'User', login: 'constructor' } }],
            },
          },
        }
      },
    }))
    assert.deepEqual(protoCohort.logins, ['constructor'])
    assert.deepEqual(protoCohort.originsByLogin.constructor, [{ project: 'acme/repo', merges: 1 }])

    // P2-1: fetchGitHubBatch rejects invalid days and ignores invalid logins with search operators
    await assert.rejects(() => fetchGitHubBatch(['alice'], ['2026-12-08") { __typename } #'], 'tok', async () => ({ ok: true })))
    let seenQuery = ''
    await fetchGitHubBatch(['alice OR author:bob', 'valid-user'], ['2026-12-14'], 'tok', async (_u, opts) => {
      seenQuery = JSON.parse(opts.body).query
      return { ok: true, async json() { return { data: {} } } }
    })
    assert.equal(seenQuery.includes('OR author:bob'), false)
    assert.equal(seenQuery.includes('valid-user'), true)
  } finally {
    db.close()
  }
})
