/**
 * Multi-tenant v1 API router for Threadwatch:
 *  - GitHub OAuth 2.0 (PKCE S256, minimal read:user scope) & HttpOnly session cookies
 *  - Local-dev-only login helper (strictly gated by ALLOW_LOCAL_DEV === '1' + loopback host)
 *  - OAuth Device Flow (start -> approve -> poll) & soft-revocable per-device tokens
 *  - Write-only multi-device collector ingestion with stream-bounded body read & CAS merges
 *  - Strictly user_id-scoped private board, review acknowledgments, and impact reviews
 *  - Global, public, and invite-only leagues with dynamic on-read co-op telemetry & public cards
 *
 * Uses Web Standard APIs only (crypto.subtle, fetch, URL, Request, Response).
 */

import {
  isValidIsoDay,
  refreshLeague,
  utcDateString,
  validateReferenceRepos,
} from './league-engine.mjs'

const SESSION_COOKIE_NAME = 'tw_session'
const OAUTH_NONCE_COOKIE_NAME = 'tw_oauth_state'
const SESSION_TTL_SEC = 30 * 86400
const OAUTH_STATE_TTL_SEC = 600
const DEVICE_CODE_TTL_SEC = 600
const DEVICE_TOKEN_TTL_SEC = 90 * 86400
const MAX_PUBLISH_BYTES = 1_800_000
const MAX_JSON_BYTES = 256_000
const MAX_PREFS_BYTES = 8_192
const MAX_CAS_RETRIES = 8

const GLOBAL_LEAGUE_ID = 'global'
const GLOBAL_LEAGUE_SLUG = 'global'
const USER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const GITHUB_LOGIN_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i
const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/
const REVIEW_ID_REGEX = /^[a-zA-Z0-9._:-]{1,128}$/

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function nowSec() {
  return Math.floor(Date.now() / 1000)
}

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function bytesToBase64Url(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function randomBytes(length) {
  const arr = new Uint8Array(length)
  crypto.getRandomValues(arr)
  return arr
}

function randomHex(byteLength = 16) {
  return bytesToHex(randomBytes(byteLength))
}

function randomBase64Url(byteLength = 32) {
  return bytesToBase64Url(randomBytes(byteLength))
}

async function sha256Bytes(input) {
  const data = typeof input === 'string' ? encoder.encode(input) : input
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data))
}

async function sha256Hex(input) {
  return bytesToHex(await sha256Bytes(input))
}

async function sha256Base64Url(input) {
  return bytesToBase64Url(await sha256Bytes(input))
}

async function hmacSha256Hex(secret, message) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(message))
  return bytesToHex(new Uint8Array(sig))
}

function generateUserCode() {
  const bytes = randomBytes(8)
  let raw = ''
  for (let i = 0; i < 8; i++) {
    raw += USER_CODE_ALPHABET[bytes[i] % USER_CODE_ALPHABET.length]
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`
}

function normalizeUserCode(code) {
  const cleaned = String(code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
  if (cleaned.length !== 8) return ''
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`
}

function isLoopbackHost(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost'
}

function isLocalDev(url, env) {
  return env?.ALLOW_LOCAL_DEV === '1' && isLoopbackHost(url.hostname)
}

function getInvitePepper(url, env) {
  const configured = String(env?.INVITE_PEPPER || env?.SESSION_SECRET || '').trim()
  if (configured) return configured
  if (isLocalDev(url, env)) return 'threadwatch-local-dev-invite-pepper'
  return ''
}

function isValidTimezone(tz) {
  if (typeof tz !== 'string' || !tz.trim() || tz.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() }).format(new Date())
    return true
  } catch {
    return false
  }
}

function todayInTimezone(tz) {
  try {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: tz || 'UTC' }).format(new Date())
  } catch {
    return utcDateString()
  }
}

function sanitizeRedirectTo(raw) {
  if (typeof raw !== 'string') return '/threads/'
  if (/[\u0000-\u001f\u007f]/.test(raw)) return '/threads/'
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return '/threads/'
  }
  try {
    const resolved = new URL(trimmed, 'https://threadwatch.invalid')
    if (resolved.origin !== 'https://threadwatch.invalid' || !resolved.pathname.startsWith('/')) {
      return '/threads/'
    }
    const clean = `${resolved.pathname}${resolved.search}${resolved.hash}`
    if (/[\u0000-\u001f\u007f]/.test(clean) || clean.startsWith('//')) return '/threads/'
    return clean.slice(0, 256)
  } catch {
    return '/threads/'
  }
}

function safeDecodeSegment(raw) {
  if (typeof raw !== 'string' || !raw) return null
  try {
    return decodeURIComponent(raw)
  } catch {
    return null
  }
}

function parseCookies(request) {
  const header = request.headers.get('Cookie') || ''
  const out = {}
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const k = part.slice(0, idx).trim()
    const v = part.slice(idx + 1).trim()
    if (k) out[k] = v
  }
  return out
}

function buildSessionCookie(token, maxAge = SESSION_TTL_SEC) {
  return `${SESSION_COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`
}

function buildClearSessionCookie() {
  return `${SESSION_COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`
}

function buildOAuthNonceCookie(nonce, maxAge = OAUTH_STATE_TTL_SEC) {
  return `${OAUTH_NONCE_COOKIE_NAME}=${nonce}; HttpOnly; Secure; SameSite=Lax; Path=/api/v1/auth/github/callback; Max-Age=${maxAge}`
}

function buildClearOAuthNonceCookie() {
  return `${OAUTH_NONCE_COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Path=/api/v1/auth/github/callback; Max-Age=0`
}

function isExactJsonContentType(request) {
  const ct = request.headers.get('Content-Type') || ''
  return ct.split(';')[0].trim().toLowerCase() === 'application/json'
}

/**
 * Enforces strict CSRF invariants on all cookie-authenticated mutating routes:
 *  - Exact Origin === url.origin
 *  - Reject Sec-Fetch-Site if present and not 'same-origin'
 *  - Exact Content-Type: application/json whenever a body is present or expected
 */
function checkCsrf(request, url, { requireJsonBody = true, hasBody = false } = {}) {
  const origin = request.headers.get('Origin')
  if (!origin || origin !== url.origin) {
    return { ok: false, status: 403, error: 'Invalid origin' }
  }
  const secFetchSite = request.headers.get('Sec-Fetch-Site')
  if (secFetchSite !== null && secFetchSite.trim().toLowerCase() !== 'same-origin') {
    return { ok: false, status: 403, error: 'Cross-site request blocked' }
  }
  const ctHeader = request.headers.get('Content-Type')
  const contentLength = request.headers.get('Content-Length')
  const bodyIndicated =
    requireJsonBody ||
    hasBody ||
    (contentLength !== null && Number(contentLength) > 0) ||
    ctHeader !== null
  if (bodyIndicated && !isExactJsonContentType(request)) {
    return { ok: false, status: 403, error: 'Content-Type must be application/json' }
  }
  return { ok: true }
}

async function readBoundedBytes(request, maxBytes) {
  const cl = request.headers.get('Content-Length')
  if (cl !== null && !(Number(cl) <= maxBytes)) {
    return { ok: false, status: 413, error: 'Payload too large' }
  }
  if (!request.body) {
    return { ok: true, bytes: new Uint8Array(0) }
  }
  if (typeof request.body.getReader === 'function') {
    const reader = request.body.getReader()
    const chunks = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return { ok: false, status: 413, error: 'Payload too large' }
      }
      chunks.push(value)
    }
    const bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    return { ok: true, bytes }
  }
  const bytes = new Uint8Array(await request.arrayBuffer())
  if (bytes.byteLength > maxBytes) {
    return { ok: false, status: 413, error: 'Payload too large' }
  }
  return { ok: true, bytes }
}

async function readJsonBody(request, maxBytes = MAX_JSON_BYTES, { allowEmpty = false } = {}) {
  const raw = await readBoundedBytes(request, maxBytes)
  if (!raw.ok) return raw
  if (raw.bytes.byteLength === 0) {
    if (allowEmpty) return { ok: true, data: {}, bytes: raw.bytes }
    return { ok: false, status: 400, error: 'Request body is required' }
  }
  try {
    const data = JSON.parse(decoder.decode(raw.bytes))
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, status: 400, error: 'JSON object body required' }
    }
    return { ok: true, data, bytes: raw.bytes }
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON body' }
  }
}

function getChanges(result) {
  if (!result) return 0
  if (typeof result.meta?.changes === 'number') return result.meta.changes
  if (typeof result.changes === 'number') return result.changes
  if (Array.isArray(result.results)) return result.results.length
  return 0
}

async function loadUserPreferences(db, userId) {
  let row = null
  try {
    row = await db
      .prepare('SELECT prefs_json FROM user_preferences WHERE user_id = ?')
      .bind(userId)
      .first()
  } catch {
    return {}
  }
  if (!row?.prefs_json) return {}
  try {
    const parsed = JSON.parse(row.prefs_json)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function serializeUserPreferences(prefs) {
  const serialized = JSON.stringify(prefs)
  if (encoder.encode(serialized).byteLength > MAX_PREFS_BYTES) {
    throw new Error('Preferences payload too large')
  }
  return serialized
}

async function ensureGlobalLeague(db) {
  const existing = await db
    .prepare("SELECT * FROM leagues WHERE visibility = 'global' ORDER BY created_at ASC LIMIT 1")
    .first()
  if (existing) return existing

  await db
    .prepare(
      `INSERT OR IGNORE INTO leagues (
         id, slug, name, description, visibility,
         invite_code_hash, owner_user_id, scoring_mode,
         include_reference_cohort, reference_repos_json, created_at
       ) VALUES (
         ?, ?, 'Global Builder League',
         'Official server-verified 7-day public GitHub shipping league.',
         'global', NULL, NULL, 'github_verified', 1, '[]', unixepoch()
       )`,
    )
    .bind(GLOBAL_LEAGUE_ID, GLOBAL_LEAGUE_SLUG)
    .run()

  return db
    .prepare("SELECT * FROM leagues WHERE visibility = 'global' ORDER BY created_at ASC LIMIT 1")
    .first()
}

async function syncGlobalLeagueMembership(db, userId, joined) {
  const globalLeague = await ensureGlobalLeague(db)
  if (!globalLeague) return null
  if (joined) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO league_members (league_id, user_id, role, share_coop_stats, joined_at)
         VALUES (?, ?, 'member', 0, unixepoch())`,
      )
      .bind(globalLeague.id, userId)
      .run()
  } else {
    await db
      .prepare('DELETE FROM league_members WHERE league_id = ? AND user_id = ?')
      .bind(globalLeague.id, userId)
      .run()
  }
  return globalLeague
}

async function upsertUserByGithubId(
  db,
  { githubId, githubLogin, displayName, avatarUrl = '', timezone = 'UTC', publicProfile, joinedGlobalLeague, overwriteProfile = false },
) {
  const login = String(githubLogin).trim().toLowerCase()
  const cleanName = String(displayName || login).trim().slice(0, 80) || login
  const cleanAvatar = typeof avatarUrl === 'string' ? avatarUrl.trim().slice(0, 512) : ''
  const cleanTz = isValidTimezone(timezone) ? timezone.trim() : 'UTC'
  const now = nowSec()

  // Handle GitHub handle renames cleanly: free up the target login if another stale user row held it.
  const staleHolder = await db
    .prepare('SELECT id, github_id FROM users WHERE github_login = ? AND github_id != ?')
    .bind(login, githubId)
    .first()
  if (staleHolder) {
    const placeholder = `gh-${staleHolder.github_id}-${randomHex(3)}`.slice(0, 39).toLowerCase()
    await db
      .prepare('UPDATE users SET github_login = ?, updated_at = ? WHERE id = ?')
      .bind(placeholder, now, staleHolder.id)
      .run()
  }

  const existing = await db.prepare('SELECT * FROM users WHERE github_id = ?').bind(githubId).first()
  if (existing) {
    const nextDisplayName = overwriteProfile && displayName ? cleanName : existing.display_name
    const nextTimezone = overwriteProfile && timezone ? cleanTz : existing.timezone
    const nextAvatar = cleanAvatar || existing.avatar_url
    const nextPublic =
      publicProfile !== undefined ? (publicProfile ? 1 : 0) : Number(existing.public_profile)
    const nextJoined =
      joinedGlobalLeague !== undefined ? (joinedGlobalLeague ? 1 : 0) : Number(existing.joined_global_league)

    await db
      .prepare(
        `UPDATE users
         SET github_login = ?,
             display_name = ?,
             avatar_url = ?,
             timezone = ?,
             public_profile = ?,
             joined_global_league = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .bind(login, nextDisplayName, nextAvatar, nextTimezone, nextPublic, nextJoined, now, existing.id)
      .run()

    const updated = await db.prepare('SELECT * FROM users WHERE id = ?').bind(existing.id).first()
    if (Number(updated.joined_global_league) === 1) {
      await syncGlobalLeagueMembership(db, updated.id, true)
    } else if (joinedGlobalLeague !== undefined) {
      await syncGlobalLeagueMembership(db, updated.id, false)
    }
    return updated
  }

  const userId = `u_${randomHex(12)}`
  const initialPublic = publicProfile ? 1 : 0
  const initialJoined = joinedGlobalLeague === undefined ? 1 : joinedGlobalLeague ? 1 : 0

  await db
    .prepare(
      `INSERT INTO users (
         id, github_id, github_login, display_name, avatar_url,
         timezone, public_profile, joined_global_league, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      userId,
      githubId,
      login,
      cleanName,
      cleanAvatar,
      cleanTz,
      initialPublic,
      initialJoined,
      now,
      now,
    )
    .run()

  if (initialJoined === 1) {
    await syncGlobalLeagueMembership(db, userId, true)
  }
  return db.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first()
}

async function createSession(db, userId) {
  const token = randomBase64Url(32)
  const tokenHash = await sha256Hex(token)
  const now = nowSec()
  const expiresAt = now + SESSION_TTL_SEC
  await db
    .prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .bind(tokenHash, userId, expiresAt, now)
    .run()
  return { token, tokenHash, expiresAt }
}

async function authenticateSession(request, db) {
  const cookies = parseCookies(request)
  const rawToken = cookies[SESSION_COOKIE_NAME]
  if (!rawToken) return null
  const tokenHash = await sha256Hex(rawToken)
  const row = await db
    .prepare(
      `SELECT s.token_hash, s.user_id, s.expires_at,
              u.id, u.github_id, u.github_login, u.display_name, u.avatar_url,
              u.timezone, u.public_profile, u.joined_global_league, u.created_at, u.updated_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > unixepoch()`,
    )
    .bind(tokenHash)
    .first()
  if (!row) return null
  return {
    tokenHash: row.token_hash,
    expiresAt: row.expires_at,
    user: {
      id: row.id,
      github_id: Number(row.github_id),
      github_login: row.github_login,
      display_name: row.display_name,
      avatar_url: row.avatar_url,
      timezone: row.timezone,
      public_profile: Number(row.public_profile),
      joined_global_league: Number(row.joined_global_league),
      created_at: Number(row.created_at),
      updated_at: Number(row.updated_at),
    },
  }
}

function sanitizeLeague(row, extra = {}) {
  if (!row) return null
  let refRepos = []
  try {
    refRepos = JSON.parse(row.reference_repos_json || '[]')
  } catch {
    refRepos = []
  }
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description || '',
    visibility: row.visibility,
    scoring_mode: row.scoring_mode,
    include_reference_cohort: Number(row.include_reference_cohort),
    reference_repos: Array.isArray(refRepos) ? refRepos : [],
    owner_user_id: row.owner_user_id || null,
    invite_expires_at: row.invite_expires_at ?? null,
    invite_rotated_at: row.invite_rotated_at ?? null,
    invite_max_uses: row.invite_max_uses ?? null,
    created_at: Number(row.created_at),
    ...extra,
  }
}

function computeWorkXp(threads) {
  let xp = 0
  for (const t of Array.isArray(threads) ? threads : []) {
    if (!t || typeof t !== 'object') continue
    if (Array.isArray(t.asks)) xp += t.asks.length
    if (Array.isArray(t.tasks)) {
      for (const task of t.tasks) {
        if (!task || typeof task !== 'object') continue
        if (task.done) xp += 10
        if (Array.isArray(task.steps)) {
          for (const step of task.steps) {
            if (step?.done) xp += 3
          }
        }
      }
    }
  }
  return xp
}

function computeStreakStats(dayStrings, todayDay) {
  const uniqueSorted = Array.from(new Set(dayStrings.filter((d) => isValidIsoDay(d) && d <= todayDay))).sort()
  let best = null
  let longest = 0
  let current = 0
  let prevMs = null

  for (const stamp of uniqueSorted) {
    const ms = Date.parse(`${stamp}T00:00:00Z`)
    if (prevMs !== null && Math.round((ms - prevMs) / 86400000) === 1) {
      current += 1
    } else {
      current = 1
    }
    prevMs = ms
    if (current >= longest) {
      longest = current
      best = stamp
    }
  }

  const todayMs = Date.parse(`${todayDay}T00:00:00Z`)
  if (prevMs !== null && Math.round((todayMs - prevMs) / 86400000) > 1) {
    current = 0
  }

  return {
    streak: current,
    longest,
    bestEnd: best,
    count: uniqueSorted.length,
    last: uniqueSorted.length ? uniqueSorted[uniqueSorted.length - 1] : null,
  }
}

function mergeTwoThreads(existing, incoming, incomingPulseAt) {
  const existingHosts = Array.isArray(existing.hosts) ? existing.hosts : []
  const incomingHosts = Array.isArray(incoming.hosts) ? incoming.hosts : []
  const hosts = Array.from(new Set([...existingHosts, ...incomingHosts].filter(Boolean)))

  const existingAsks = Array.isArray(existing.asks) ? existing.asks : []
  const incomingAsks = Array.isArray(incoming.asks) ? incoming.asks : []
  const asks = Array.from(new Set([...existingAsks, ...incomingAsks].filter((n) => typeof n === 'number'))).sort(
    (a, b) => a - b,
  )

  const existingClassTs = Number(existing.classified_at ?? existing.last ?? existing.active ?? 0)
  const incomingClassTs = Number(incoming.classified_at ?? incoming.last ?? incoming.active ?? 0)
  const preferIncoming =
    incomingClassTs > existingClassTs ||
    (incomingClassTs === existingClassTs && incomingPulseAt >= Number(existing._pulse_at || 0))

  const base = preferIncoming ? incoming : existing
  const active = Math.max(Number(existing.active || 0), Number(incoming.active || 0))
  const last = Math.max(Number(existing.last || 0), Number(incoming.last || 0))
  const replies = Math.max(Number(existing.replies || 0), Number(incoming.replies || 0))

  return {
    ...base,
    id: existing.id,
    hosts,
    asks,
    active,
    last,
    replies,
    _pulse_at: Math.max(Number(existing._pulse_at || 0), incomingPulseAt),
  }
}

function mergeDevicePulses(pulses, day, fallbackTimezone = 'UTC') {
  const byThreadId = new Map()
  const sourcesByHost = new Map()
  const carryById = new Map()
  let latestUpdatedAt = 0
  let latestManager = null
  let latestManagerAt = -1
  let latestArchive = null
  let latestArchiveAt = -1
  let latestNeon = null
  let latestNeonAt = -1
  let timezone = fallbackTimezone

  // Deterministic ordering across devices before merging
  const sortedPulses = [...pulses].sort(
    (a, b) => Number(a.updated_at) - Number(b.updated_at) || String(a.device_id).localeCompare(String(b.device_id)),
  )

  for (const pulse of sortedPulses) {
    const pulseAt = Number(pulse.updated_at || 0)
    if (pulseAt > latestUpdatedAt) latestUpdatedAt = pulseAt

    let threads = []
    try {
      const parsed = JSON.parse(pulse.threads_json || '[]')
      if (Array.isArray(parsed)) threads = parsed
    } catch {
      threads = []
    }

    let meta = {}
    try {
      const parsed = JSON.parse(pulse.health_json || '{}')
      if (parsed && typeof parsed === 'object') meta = parsed
    } catch {
      meta = {}
    }

    const hostName = String(meta.host || pulse.device_name || pulse.device_id || 'Device')
    if (typeof meta.timezone === 'string' && isValidTimezone(meta.timezone)) {
      timezone = meta.timezone
    }

    // Record device source entry
    sourcesByHost.set(hostName, {
      device_id: pulse.device_id,
      host: hostName,
      at: pulseAt,
      adapters: meta.adapters && typeof meta.adapters === 'object' ? meta.adapters : {},
    })
    if (Array.isArray(meta.sources)) {
      for (const src of meta.sources) {
        if (!src || typeof src !== 'object' || !src.host) continue
        const existingSrc = sourcesByHost.get(src.host)
        if (!existingSrc || Number(src.at || 0) >= Number(existingSrc.at || 0)) {
          sourcesByHost.set(src.host, {
            device_id: src.device_id || pulse.device_id,
            host: String(src.host),
            at: Number(src.at || pulseAt),
            adapters: src.adapters && typeof src.adapters === 'object' ? src.adapters : {},
          })
        }
      }
    }

    // Preserve manager scorecard/buckets/progression/improvements
    if (meta.manager && typeof meta.manager === 'object' && !Array.isArray(meta.manager)) {
      if (pulseAt >= latestManagerAt) {
        latestManager = latestManager ? { ...latestManager, ...meta.manager } : meta.manager
        latestManagerAt = pulseAt
      }
    }
    if (meta.archive && typeof meta.archive === 'object' && !Array.isArray(meta.archive)) {
      if (pulseAt >= latestArchiveAt) {
        latestArchive = meta.archive
        latestArchiveAt = pulseAt
      }
    }
    if (meta.neon && typeof meta.neon === 'object' && !Array.isArray(meta.neon)) {
      if (pulseAt >= latestNeonAt) {
        latestNeon = meta.neon
        latestNeonAt = pulseAt
      }
    }
    if (Array.isArray(meta.carry)) {
      for (const item of meta.carry) {
        if (item && typeof item === 'object' && item.id) {
          carryById.set(String(item.id), item)
        }
      }
    }

    // Merge threads
    for (const rawThread of threads) {
      if (!rawThread || typeof rawThread !== 'object' || !rawThread.id) continue
      const threadId = String(rawThread.id)
      const normalizedThread = {
        ...rawThread,
        id: threadId,
        hosts:
          Array.isArray(rawThread.hosts) && rawThread.hosts.length > 0
            ? rawThread.hosts.map(String)
            : [hostName],
        asks: Array.isArray(rawThread.asks) ? rawThread.asks : [],
        tasks: Array.isArray(rawThread.tasks) ? rawThread.tasks : [],
      }
      const existing = byThreadId.get(threadId)
      if (!existing) {
        byThreadId.set(threadId, { ...normalizedThread, _pulse_at: pulseAt })
      } else {
        byThreadId.set(threadId, mergeTwoThreads(existing, normalizedThread, pulseAt))
      }
    }
  }

  const mergedThreads = Array.from(byThreadId.values())
    .map(({ _pulse_at, ...clean }) => clean)
    .sort((a, b) => Number(b.active || b.last || 0) - Number(a.active || a.last || 0) || a.id.localeCompare(b.id))

  const mergedSources = Array.from(sourcesByHost.values()).sort((a, b) => a.host.localeCompare(b.host))
  const mergedCarry = Array.from(carryById.values())

  const snapshot = {
    day,
    timezone,
    published: latestUpdatedAt || nowSec(),
    threads: mergedThreads,
    sources: mergedSources,
  }
  if (latestManager) snapshot.manager = latestManager
  if (latestArchive) snapshot.archive = latestArchive
  if (mergedCarry.length > 0) snapshot.carry = mergedCarry
  if (latestNeon) snapshot.neon = latestNeon

  return snapshot
}

async function computeAndPersistUserJourneyWorkXp(db, userId, day, workXp) {
  // Fetch all user_journey rows up to day to compute streaks and monotonic level without altering server league_bonus
  const priorRowsRes = await db
    .prepare('SELECT day, work_xp, league_bonus, level FROM user_journey WHERE user_id = ? AND day <= ? ORDER BY day ASC')
    .bind(userId, day)
    .all()
  const rowsByDay = new Map((priorRowsRes?.results || []).map((r) => [r.day, r]))
  const existingDay = rowsByDay.get(day)
  rowsByDay.set(day, {
    day,
    work_xp: workXp,
    league_bonus: existingDay ? Number(existingDay.league_bonus) : 0,
    level: existingDay ? Number(existingDay.level) : 1,
  })

  const activeDays = []
  const directDays = []
  let totalWork = 0
  let totalBonus = 0
  let priorMaxLevel = 1

  for (const row of rowsByDay.values()) {
    const w = Number(row.work_xp || 0)
    const b = Number(row.league_bonus || 0)
    totalWork += w
    totalBonus += b
    if (Number(row.level || 1) > priorMaxLevel) priorMaxLevel = Number(row.level || 1)
    if (w > 0 || b > 0) activeDays.push(row.day)
    if (w > 0) directDays.push(row.day)
  }

  const activeStreak = computeStreakStats(activeDays, day).streak
  const directStreak = computeStreakStats(directDays, day).streak
  const level = Math.max(priorMaxLevel, 1 + Math.floor((totalWork + totalBonus) / 1000))

  // NEVER overwrite league_bonus from client publish!
  await db
    .prepare(
      `INSERT INTO user_journey (user_id, day, work_xp, league_bonus, level, streak, direct_streak)
       VALUES (?, ?, ?, 0, ?, ?, ?)
       ON CONFLICT(user_id, day) DO UPDATE SET
         work_xp = excluded.work_xp,
         level = max(user_journey.level, excluded.level),
         streak = excluded.streak,
         direct_streak = excluded.direct_streak`,
    )
    .bind(userId, day, workXp, level, activeStreak, directStreak)
    .run()

  return { workXp, level, streak: activeStreak, directStreak }
}

function toLegacyCompatibleLeague(materialized, userLogin) {
  if (!materialized) return null
  const standings = Array.isArray(materialized.standings) ? materialized.standings : []
  const loginLower = String(userLogin || '').toLowerCase()
  const rows = { ...(materialized.rows || {}) }
  const publicBoard = standings.map((entry) => {
    const isMe = entry.github_login?.toLowerCase() === loginLower
    const key = isMe ? 'public' : entry.key
    if (isMe && rows[entry.key]) {
      rows.public = rows[entry.key]
    }
    return {
      key,
      github_id: entry.github_id,
      github_login: entry.github_login,
      display_name: entry.display_name,
      is_member: entry.is_member,
      points: entry.points,
      wins: entry.wins,
      rank: entry.rank,
      beaten: entry.beaten,
      source: 'verified_github',
    }
  })

  return {
    ...materialized,
    rows,
    boards: {
      public: publicBoard,
    },
  }
}

function makeSlug(name) {
  const base = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36)
  const prefix = base.length >= 2 ? base : 'league'
  return `${prefix}-${randomHex(3)}`
}

async function handleDevLogin(request, url, env, db, jsonResponse) {
  if (!isLocalDev(url, env)) {
    return jsonResponse({ error: 'Not found' }, 404)
  }
  if (!isExactJsonContentType(request)) {
    return jsonResponse({ error: 'Content-Type must be application/json' }, 400)
  }
  const parsed = await readJsonBody(request, MAX_JSON_BYTES)
  if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status)

  const body = parsed.data
  const githubId = Number(body.github_id)
  const githubLogin = typeof body.github_login === 'string' ? body.github_login.trim().toLowerCase() : ''
  if (!Number.isInteger(githubId) || githubId <= 0) {
    return jsonResponse({ error: 'Valid positive integer github_id required' }, 400)
  }
  if (!githubLogin || githubLogin.length > 39 || !GITHUB_LOGIN_REGEX.test(githubLogin)) {
    return jsonResponse({ error: 'Valid github_login required' }, 400)
  }
  const displayName =
    typeof body.display_name === 'string' && body.display_name.trim()
      ? body.display_name.trim().slice(0, 80)
      : githubLogin
  const timezone = typeof body.timezone === 'string' && body.timezone.trim() ? body.timezone.trim() : 'UTC'
  if (!isValidTimezone(timezone)) {
    return jsonResponse({ error: 'Invalid IANA timezone' }, 400)
  }
  const avatarUrl = typeof body.avatar_url === 'string' ? body.avatar_url.trim() : ''
  const publicProfile = body.public_profile !== undefined ? Boolean(body.public_profile) : undefined
  const joinedGlobalLeague =
    body.joined_global_league !== undefined ? Boolean(body.joined_global_league) : true

  const user = await upsertUserByGithubId(db, {
    githubId,
    githubLogin,
    displayName,
    avatarUrl,
    timezone,
    publicProfile,
    joinedGlobalLeague,
    overwriteProfile: true,
  })
  const session = await createSession(db, user.id)
  return jsonResponse(
    {
      ok: true,
      user: {
        id: user.id,
        github_id: Number(user.github_id),
        github_login: user.github_login,
        display_name: user.display_name,
        avatar_url: user.avatar_url,
        timezone: user.timezone,
        public_profile: Number(user.public_profile),
        joined_global_league: Number(user.joined_global_league),
      },
    },
    200,
    { 'Set-Cookie': buildSessionCookie(session.token) },
  )
}

async function handleGithubStart(request, url, env, db, jsonResponse) {
  const clientId = String(env?.GITHUB_CLIENT_ID || '').trim()
  if (!clientId) {
    return jsonResponse({ error: 'GitHub OAuth is not configured' }, 503)
  }
  const state = randomBase64Url(32)
  const oauthNonce = randomBase64Url(32)
  const codeVerifier = randomBase64Url(32)
  // Bind OAuth state to both the URL parameter and a browser-scoped HttpOnly cookie to prevent OAuth Login CSRF.
  const stateHash = await sha256Hex(`${state}:${oauthNonce}`)
  const codeChallenge = await sha256Base64Url(codeVerifier)
  const redirectTo = sanitizeRedirectTo(url.searchParams.get('redirect_to'))
  const now = nowSec()

  await db
    .prepare(
      `INSERT INTO oauth_states (state_hash, code_verifier, redirect_to, expires_at, consumed_at, created_at)
       VALUES (?, ?, ?, ?, NULL, ?)`,
    )
    .bind(stateHash, codeVerifier, redirectTo, now + OAUTH_STATE_TTL_SEC, now)
    .run()

  const redirectUri =
    String(env?.GITHUB_REDIRECT_URI || '').trim() ||
    new URL('/api/v1/auth/github/callback', url.origin).toString()

  const authUrl = new URL('https://github.com/login/oauth/authorize')
  authUrl.searchParams.set('client_id', clientId)
  authUrl.searchParams.set('redirect_uri', redirectUri)
  authUrl.searchParams.set('scope', 'read:user')
  authUrl.searchParams.set('state', state)
  authUrl.searchParams.set('code_challenge', codeChallenge)
  authUrl.searchParams.set('code_challenge_method', 'S256')

  return new Response(null, {
    status: 302,
    headers: {
      Location: authUrl.toString(),
      'Set-Cookie': buildOAuthNonceCookie(oauthNonce),
      'Cache-Control': 'no-store',
    },
  })
}

async function handleGithubCallback(request, url, env, db, jsonResponse) {
  const code = url.searchParams.get('code') || ''
  const state = url.searchParams.get('state') || ''
  const cookies = parseCookies(request)
  const oauthNonce = cookies[OAUTH_NONCE_COOKIE_NAME] || ''
  if (!code || !state || !oauthNonce) {
    return jsonResponse(
      { error: 'Missing or invalid OAuth state' },
      400,
      { 'Set-Cookie': buildClearOAuthNonceCookie() },
    )
  }

  const stateHash = await sha256Hex(`${state}:${oauthNonce}`)
  const stateRow = await db
    .prepare(
      `UPDATE oauth_states
       SET consumed_at = unixepoch()
       WHERE state_hash = ? AND consumed_at IS NULL AND expires_at > unixepoch()
       RETURNING code_verifier, redirect_to`,
    )
    .bind(stateHash)
    .first()

  if (!stateRow) {
    return jsonResponse(
      { error: 'Invalid or expired OAuth state' },
      400,
      { 'Set-Cookie': buildClearOAuthNonceCookie() },
    )
  }

  const clientId = String(env?.GITHUB_CLIENT_ID || '').trim()
  const clientSecret = String(env?.GITHUB_CLIENT_SECRET || '').trim()
  if (!clientId || !clientSecret) {
    return jsonResponse({ error: 'GitHub OAuth is not configured' }, 503)
  }

  const redirectUri =
    String(env?.GITHUB_REDIRECT_URI || '').trim() ||
    new URL('/api/v1/auth/github/callback', url.origin).toString()

  const fetchFn = typeof env?.__FETCH__ === 'function' ? env.__FETCH__ : fetch

  const tokenRes = await fetchFn('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'Threadwatch/1',
    },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUri,
      code_verifier: stateRow.code_verifier,
    }),
  })
  if (!tokenRes.ok) {
    return jsonResponse({ error: 'Failed to exchange OAuth code' }, 502)
  }
  const tokenJson = await tokenRes.json().catch(() => null)
  const accessToken = tokenJson?.access_token
  if (!accessToken || typeof accessToken !== 'string') {
    return jsonResponse({ error: 'OAuth token exchange failed' }, 400)
  }

  const userRes = await fetchFn('https://api.github.com/user', {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Threadwatch/1',
    },
  })
  if (!userRes.ok) {
    return jsonResponse({ error: 'Failed to fetch GitHub profile' }, 502)
  }
  const ghUser = await userRes.json().catch(() => null)
  const githubId = Number(ghUser?.id)
  const githubLogin = typeof ghUser?.login === 'string' ? ghUser.login.trim().toLowerCase() : ''
  if (
    !Number.isInteger(githubId) ||
    githubId <= 0 ||
    !githubLogin ||
    githubLogin.length > 39 ||
    !GITHUB_LOGIN_REGEX.test(githubLogin)
  ) {
    return jsonResponse({ error: 'Invalid GitHub user profile' }, 502)
  }

  const user = await upsertUserByGithubId(db, {
    githubId,
    githubLogin,
    displayName: typeof ghUser.name === 'string' && ghUser.name.trim() ? ghUser.name.trim() : githubLogin,
    avatarUrl: typeof ghUser.avatar_url === 'string' ? ghUser.avatar_url : '',
    overwriteProfile: false,
  })

  // Note: accessToken is intentionally discarded and NEVER stored in D1.
  const session = await createSession(db, user.id)
  const redirectTarget = new URL(sanitizeRedirectTo(stateRow.redirect_to), url.origin).toString()

  const headers = new Headers({
    Location: redirectTarget,
    'Cache-Control': 'no-store',
  })
  headers.append('Set-Cookie', buildSessionCookie(session.token))
  headers.append('Set-Cookie', buildClearOAuthNonceCookie())

  return new Response(null, {
    status: 302,
    headers,
  })
}

async function handleLogout(request, url, db, jsonResponse) {
  const session = await authenticateSession(request, db)
  if (!session) return jsonResponse({ error: 'Unauthorized' }, 401)
  const csrf = checkCsrf(request, url, { requireJsonBody: false })
  if (!csrf.ok) return jsonResponse({ error: csrf.error }, csrf.status)

  await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(session.tokenHash).run()
  return jsonResponse({ ok: true }, 200, { 'Set-Cookie': buildClearSessionCookie() })
}

async function handleGetMe(request, db, jsonResponse) {
  const session = await authenticateSession(request, db)
  if (!session) return jsonResponse({ error: 'Unauthorized' }, 401)

  const [preferences, devicesRes, leaguesRes] = await Promise.all([
    loadUserPreferences(db, session.user.id),
    db
      .prepare(
        `SELECT id, device_name, scope, expires_at, last_seen_at, created_at
         FROM device_tokens
         WHERE user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > unixepoch())
         ORDER BY created_at DESC`,
      )
      .bind(session.user.id)
      .all(),
    db
      .prepare(
        `SELECT l.id, l.slug, l.name, l.description, l.visibility, l.scoring_mode,
                l.include_reference_cohort, l.reference_repos_json, l.owner_user_id,
                l.invite_expires_at, l.invite_rotated_at, l.invite_max_uses, l.created_at,
                lm.role, lm.share_coop_stats, lm.joined_at
         FROM league_members lm
         JOIN leagues l ON l.id = lm.league_id
         WHERE lm.user_id = ?
         ORDER BY CASE WHEN l.visibility = 'global' THEN 0 ELSE 1 END, lm.joined_at ASC`,
      )
      .bind(session.user.id)
      .all(),
  ])

  const devices = (devicesRes?.results || []).map((d) => ({
    id: d.id,
    device_name: d.device_name,
    scope: d.scope,
    expires_at: d.expires_at ?? null,
    last_seen_at: d.last_seen_at ?? null,
    created_at: Number(d.created_at),
  }))

  const leagues = (leaguesRes?.results || []).map((row) =>
    sanitizeLeague(row, {
      role: row.role,
      share_coop_stats: Number(row.share_coop_stats),
      joined_at: Number(row.joined_at),
    }),
  )

  return jsonResponse({
    user: session.user,
    preferences,
    devices,
    leagues,
  })
}

async function handlePatchMe(request, url, db, jsonResponse) {
  const session = await authenticateSession(request, db)
  if (!session) return jsonResponse({ error: 'Unauthorized' }, 401)
  const csrf = checkCsrf(request, url, { requireJsonBody: true })
  if (!csrf.ok) return jsonResponse({ error: csrf.error }, csrf.status)

  const parsed = await readJsonBody(request, MAX_JSON_BYTES)
  if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status)
  const body = parsed.data

  let nextDisplayName = session.user.display_name
  let nextTimezone = session.user.timezone
  let nextPublicProfile = session.user.public_profile
  let nextJoinedGlobal = session.user.joined_global_league
  let syncGlobal = false

  if (body.display_name !== undefined) {
    if (typeof body.display_name !== 'string' || !body.display_name.trim() || body.display_name.trim().length > 80) {
      return jsonResponse({ error: 'Invalid display_name' }, 400)
    }
    nextDisplayName = body.display_name.trim()
  }
  if (body.timezone !== undefined) {
    if (!isValidTimezone(body.timezone)) {
      return jsonResponse({ error: 'Invalid timezone' }, 400)
    }
    nextTimezone = body.timezone.trim()
  }
  if (body.public_profile !== undefined) {
    if (![0, 1, true, false].includes(body.public_profile)) {
      return jsonResponse({ error: 'public_profile must be 0, 1, or boolean' }, 400)
    }
    nextPublicProfile = body.public_profile ? 1 : 0
  }
  if (body.joined_global_league !== undefined) {
    if (![0, 1, true, false].includes(body.joined_global_league)) {
      return jsonResponse({ error: 'joined_global_league must be 0, 1, or boolean' }, 400)
    }
    nextJoinedGlobal = body.joined_global_league ? 1 : 0
    syncGlobal = true
  }

  let nextPreferences = null
  let serializedPrefs = null
  const rawPrefs = body.preferences !== undefined ? body.preferences : body.self_metrics
  if (rawPrefs !== undefined) {
    if (!rawPrefs || typeof rawPrefs !== 'object' || Array.isArray(rawPrefs)) {
      return jsonResponse({ error: 'preferences must be a JSON object' }, 400)
    }
    try {
      serializedPrefs = serializeUserPreferences(rawPrefs)
    } catch (err) {
      return jsonResponse({ error: err.message }, 400)
    }
    nextPreferences = rawPrefs
  }

  const globalLeague = syncGlobal ? await ensureGlobalLeague(db) : null
  const stmts = [
    db
      .prepare(
        `UPDATE users
         SET display_name = ?, timezone = ?, public_profile = ?, joined_global_league = ?, updated_at = unixepoch()
         WHERE id = ?`,
      )
      .bind(nextDisplayName, nextTimezone, nextPublicProfile, nextJoinedGlobal, session.user.id),
  ]
  if (syncGlobal && globalLeague) {
    if (nextJoinedGlobal === 1) {
      stmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO league_members (league_id, user_id, role, share_coop_stats, joined_at)
             VALUES (?, ?, 'member', 0, unixepoch())`,
          )
          .bind(globalLeague.id, session.user.id),
      )
    } else {
      stmts.push(
        db
          .prepare('DELETE FROM league_members WHERE league_id = ? AND user_id = ?')
          .bind(globalLeague.id, session.user.id),
      )
    }
  }
  if (serializedPrefs !== null) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO user_preferences (user_id, prefs_json, updated_at)
           VALUES (?, ?, unixepoch())
           ON CONFLICT(user_id) DO UPDATE SET
             prefs_json = excluded.prefs_json,
             updated_at = excluded.updated_at`,
        )
        .bind(session.user.id, serializedPrefs),
    )
  }
  await db.batch(stmts)

  const preferences = nextPreferences !== null ? nextPreferences : await loadUserPreferences(db, session.user.id)

  const updated = await db
    .prepare(
      `SELECT id, github_id, github_login, display_name, avatar_url,
              timezone, public_profile, joined_global_league, created_at, updated_at
       FROM users WHERE id = ?`,
    )
    .bind(session.user.id)
    .first()

  return jsonResponse({
    ok: true,
    user: {
      ...updated,
      github_id: Number(updated.github_id),
      public_profile: Number(updated.public_profile),
      joined_global_league: Number(updated.joined_global_league),
      created_at: Number(updated.created_at),
      updated_at: Number(updated.updated_at),
    },
    preferences,
  })
}

async function handleDeviceStart(request, url, db, jsonResponse) {
  let deviceName = 'My Machine'
  const ct = request.headers.get('Content-Type')
  if (ct && isExactJsonContentType(request)) {
    const parsed = await readJsonBody(request, 16_384, { allowEmpty: true })
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status)
    if (typeof parsed.data.device_name === 'string' && parsed.data.device_name.trim()) {
      deviceName = parsed.data.device_name.trim().slice(0, 64)
    }
  }

  const deviceCode = randomBase64Url(32)
  const userCode = generateUserCode()
  const deviceCodeHash = await sha256Hex(deviceCode)
  const userCodeHash = await sha256Hex(userCode)
  const now = nowSec()
  const expiresAt = now + DEVICE_CODE_TTL_SEC

  await db
    .prepare(
      `INSERT INTO device_auth_codes (
         device_code_hash, user_code_hash, device_name,
         approved_user_id, approved_at, consumed_at,
         poll_interval_sec, expires_at, created_at
       ) VALUES (?, ?, ?, NULL, NULL, NULL, 5, ?, ?)`,
    )
    .bind(deviceCodeHash, userCodeHash, deviceName, expiresAt, now)
    .run()

  return jsonResponse({
    device_code: deviceCode,
    user_code: userCode,
    verification_uri: `${url.origin}/threads/?device_code=${encodeURIComponent(userCode)}`,
    expires_in: DEVICE_CODE_TTL_SEC,
    interval: 5,
    device_name: deviceName,
  })
}

async function handleDeviceApprove(request, url, db, jsonResponse) {
  const session = await authenticateSession(request, db)
  if (!session) return jsonResponse({ error: 'Unauthorized' }, 401)
  const csrf = checkCsrf(request, url, { requireJsonBody: true })
  if (!csrf.ok) return jsonResponse({ error: csrf.error }, csrf.status)

  const parsed = await readJsonBody(request, 16_384)
  if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status)

  const normalizedCode = normalizeUserCode(parsed.data.user_code)
  if (!normalizedCode) {
    return jsonResponse({ error: 'Invalid user_code format' }, 400)
  }
  const overrideName =
    typeof parsed.data.device_name === 'string' && parsed.data.device_name.trim()
      ? parsed.data.device_name.trim().slice(0, 64)
      : null

  const userCodeHash = await sha256Hex(normalizedCode)
  const approved = await db
    .prepare(
      `UPDATE device_auth_codes
       SET approved_user_id = ?,
           approved_at = unixepoch(),
           device_name = COALESCE(?, device_name)
       WHERE user_code_hash = ?
         AND consumed_at IS NULL
         AND approved_user_id IS NULL
         AND expires_at > unixepoch()
       RETURNING device_name, expires_at`,
    )
    .bind(session.user.id, overrideName, userCodeHash)
    .first()

  if (!approved) {
    return jsonResponse({ error: 'Invalid, expired, or already used device code' }, 400)
  }

  return jsonResponse({
    ok: true,
    approved: true,
    device_name: approved.device_name,
    expires_at: Number(approved.expires_at),
  })
}

async function handleDevicePoll(request, db, jsonResponse) {
  if (!isExactJsonContentType(request)) {
    return jsonResponse({ error: 'Content-Type must be application/json' }, 400)
  }
  const parsed = await readJsonBody(request, 16_384)
  if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status)

  const deviceCode = typeof parsed.data.device_code === 'string' ? parsed.data.device_code.trim() : ''
  if (!deviceCode) return jsonResponse({ error: 'device_code required' }, 400)

  const deviceCodeHash = await sha256Hex(deviceCode)
  const record = await db
    .prepare('SELECT * FROM device_auth_codes WHERE device_code_hash = ?')
    .bind(deviceCodeHash)
    .first()

  if (!record) return jsonResponse({ error: 'invalid_grant' }, 400)
  if (record.consumed_at !== null) {
    return jsonResponse({ error: 'invalid_grant', message: 'Device code already exchanged' }, 400)
  }
  const now = nowSec()
  if (Number(record.expires_at) <= now) {
    return jsonResponse({ error: 'expired_token' }, 400)
  }
  if (!record.approved_user_id) {
    return jsonResponse(
      { error: 'authorization_pending', interval: Number(record.poll_interval_sec || 5) },
      400,
    )
  }

  // Single-use atomic consume
  const consumed = await db
    .prepare(
      `UPDATE device_auth_codes
       SET consumed_at = unixepoch()
       WHERE device_code_hash = ?
         AND consumed_at IS NULL
         AND approved_user_id IS NOT NULL
         AND expires_at > unixepoch()
       RETURNING approved_user_id, device_name`,
    )
    .bind(deviceCodeHash)
    .first()

  if (!consumed) {
    return jsonResponse({ error: 'invalid_grant' }, 400)
  }

  const deviceId = `dev_${randomHex(12)}`
  const plainToken = `tw_dev_${randomBase64Url(32)}`
  const tokenHash = await sha256Hex(plainToken)
  const expiresAt = now + DEVICE_TOKEN_TTL_SEC

  await db
    .prepare(
      `INSERT INTO device_tokens (
         id, user_id, device_name, token_hash, scope, expires_at, last_seen_at, revoked_at, created_at
       ) VALUES (?, ?, ?, ?, 'publish:write', ?, NULL, NULL, ?)`,
    )
    .bind(deviceId, consumed.approved_user_id, consumed.device_name, tokenHash, expiresAt, now)
    .run()

  const user = await db
    .prepare('SELECT id, github_id, github_login, display_name FROM users WHERE id = ?')
    .bind(consumed.approved_user_id)
    .first()

  return jsonResponse({
    access_token: plainToken,
    token_type: 'Bearer',
    scope: 'publish:write',
    device_id: deviceId,
    device_name: consumed.device_name,
    expires_at: expiresAt,
    user: user
      ? {
          id: user.id,
          github_id: Number(user.github_id),
          github_login: user.github_login,
          display_name: user.display_name,
        }
      : null,
  })
}

async function handleRevokeDevice(request, url, deviceId, db, jsonResponse) {
  const session = await authenticateSession(request, db)
  if (!session) return jsonResponse({ error: 'Unauthorized' }, 401)
  const csrf = checkCsrf(request, url, { requireJsonBody: false })
  if (!csrf.ok) return jsonResponse({ error: csrf.error }, csrf.status)

  if (!deviceId) return jsonResponse({ error: 'Device ID required' }, 400)

  const existing = await db
    .prepare('SELECT id, revoked_at FROM device_tokens WHERE id = ? AND user_id = ?')
    .bind(deviceId, session.user.id)
    .first()
  if (!existing) {
    return jsonResponse({ error: 'Device not found' }, 404)
  }

  if (existing.revoked_at === null) {
    await db
      .prepare('UPDATE device_tokens SET revoked_at = unixepoch() WHERE id = ? AND user_id = ?')
      .bind(deviceId, session.user.id)
      .run()
  }

  const updated = await db
    .prepare('SELECT id, revoked_at FROM device_tokens WHERE id = ? AND user_id = ?')
    .bind(deviceId, session.user.id)
    .first()

  return jsonResponse({
    ok: true,
    id: updated.id,
    revoked_at: Number(updated.revoked_at),
  })
}

async function handlePublishDevice(request, db, jsonResponse) {
  const auth = request.headers.get('Authorization') || ''
  const match = /^Bearer\s+(tw_dev_[A-Za-z0-9_-]+)$/.exec(auth.trim())
  if (!match) {
    return jsonResponse({ error: 'Unauthorized' }, 401)
  }

  const tokenHash = await sha256Hex(match[1])
  const device = await db
    .prepare(
      `SELECT dt.id, dt.user_id, dt.device_name, dt.scope, dt.expires_at, dt.revoked_at, u.timezone
       FROM device_tokens dt
       JOIN users u ON u.id = dt.user_id
       WHERE dt.token_hash = ?
         AND dt.scope = 'publish:write'
         AND dt.revoked_at IS NULL
         AND (dt.expires_at IS NULL OR dt.expires_at > unixepoch())`,
    )
    .bind(tokenHash)
    .first()

  if (!device) {
    return jsonResponse({ error: 'Unauthorized' }, 401)
  }

  const rawResult = await readBoundedBytes(request, MAX_PUBLISH_BYTES)
  if (!rawResult.ok) {
    return jsonResponse({ error: rawResult.error }, rawResult.status)
  }
  const rawText = decoder.decode(rawResult.bytes)

  let data
  try {
    data = JSON.parse(rawText)
  } catch {
    return jsonResponse({ error: 'Invalid JSON payload' }, 400)
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return jsonResponse({ error: 'JSON object payload required' }, 400)
  }
  if (!isValidIsoDay(data.day)) {
    return jsonResponse({ error: 'Valid YYYY-MM-DD day required' }, 400)
  }
  if (!Array.isArray(data.threads)) {
    return jsonResponse({ error: 'threads array required' }, 400)
  }
  for (const thread of data.threads) {
    if (!thread || typeof thread !== 'object' || typeof thread.id !== 'string' || !thread.id.trim()) {
      return jsonResponse({ error: 'Each thread must be an object with a non-empty id' }, 400)
    }
  }

  const now = nowSec()
  const pulseUpdatedAt =
    Number.isInteger(data.published) && data.published > 0
      ? data.published
      : Number.isInteger(data.updated_at) && data.updated_at > 0
        ? data.updated_at
        : now

  const healthMeta = {
    host:
      typeof data.host === 'string' && data.host.trim()
        ? data.host.trim().slice(0, 64)
        : device.device_name,
    device_id: device.id,
    device_name: device.device_name,
    at: pulseUpdatedAt,
    adapters:
      data.health && typeof data.health === 'object' && !Array.isArray(data.health)
        ? data.health
        : data.adapters && typeof data.adapters === 'object' && !Array.isArray(data.adapters)
          ? data.adapters
          : Array.isArray(data.sources) && data.sources[0]?.adapters
            ? data.sources[0].adapters
            : {},
    timezone: typeof data.timezone === 'string' && isValidTimezone(data.timezone) ? data.timezone : undefined,
    manager: data.manager && typeof data.manager === 'object' && !Array.isArray(data.manager) ? data.manager : null,
    archive: data.archive && typeof data.archive === 'object' && !Array.isArray(data.archive) ? data.archive : null,
    sources: Array.isArray(data.sources) ? data.sources : null,
    carry: Array.isArray(data.carry) ? data.carry : null,
    neon: data.neon && typeof data.neon === 'object' && !Array.isArray(data.neon) ? data.neon : null,
  }

  const threadsJson = JSON.stringify(data.threads)
  const healthJson = JSON.stringify(healthMeta)

  await db
    .prepare('UPDATE device_tokens SET last_seen_at = ? WHERE id = ? AND user_id = ?')
    .bind(now, device.id, device.user_id)
    .run()

  // Monotonic upsert into user_device_pulses
  const upsertRes = await db
    .prepare(
      `INSERT INTO user_device_pulses (user_id, device_id, day, updated_at, threads_json, health_json)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, device_id, day) DO UPDATE SET
         updated_at = excluded.updated_at,
         threads_json = excluded.threads_json,
         health_json = excluded.health_json
       WHERE excluded.updated_at >= user_device_pulses.updated_at`,
    )
    .bind(device.user_id, device.id, data.day, pulseUpdatedAt, threadsJson, healthJson)
    .run()

  if (getChanges(upsertRes) === 0) {
    const currentPulse = await db
      .prepare('SELECT updated_at FROM user_device_pulses WHERE user_id = ? AND device_id = ? AND day = ?')
      .bind(device.user_id, device.id, data.day)
      .first()
    if (currentPulse && Number(currentPulse.updated_at) > pulseUpdatedAt) {
      return jsonResponse({ error: 'Stale device pulse' }, 409)
    }
  }

  // Merge all active devices for (user_id, day) into user_days with optimistic CAS retry loop
  let mergedSnapshot = null
  let snapshotHash = ''
  let casSucceeded = false

  for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt++) {
    const existingDay = await db
      .prepare('SELECT version FROM user_days WHERE user_id = ? AND day = ?')
      .bind(device.user_id, data.day)
      .first()

    // Include all pulses stored for (user_id, day), including pulses from devices soft-revoked later in the day,
    // so historical pulses are preserved (revoked devices are already blocked from publishing new writes above).
    const pulsesRes = await db
      .prepare(
        `SELECT p.device_id, p.updated_at, p.threads_json, p.health_json, dt.device_name
         FROM user_device_pulses p
         JOIN device_tokens dt ON dt.user_id = p.user_id AND dt.id = p.device_id
         WHERE p.user_id = ? AND p.day = ?`,
      )
      .bind(device.user_id, data.day)
      .all()

    mergedSnapshot = mergeDevicePulses(pulsesRes?.results || [], data.day, device.timezone || 'UTC')
    const mergedJson = JSON.stringify(mergedSnapshot)
    snapshotHash = await sha256Hex(mergedJson)
    const writeAt = Math.max(now, Number(mergedSnapshot.published || 0))

    if (!existingDay) {
      const ins = await db
        .prepare(
          `INSERT OR IGNORE INTO user_days (user_id, day, version, updated_at, snapshot_hash, data_json)
           VALUES (?, ?, 1, ?, ?, ?)`,
        )
        .bind(device.user_id, data.day, writeAt, snapshotHash, mergedJson)
        .run()
      if (getChanges(ins) > 0) {
        casSucceeded = true
        break
      }
    } else {
      const curVersion = Number(existingDay.version)
      const upd = await db
        .prepare(
          `UPDATE user_days
           SET version = version + 1,
               updated_at = ?,
               snapshot_hash = ?,
               data_json = ?
           WHERE user_id = ? AND day = ? AND version = ?`,
        )
        .bind(writeAt, snapshotHash, mergedJson, device.user_id, data.day, curVersion)
        .run()
      if (getChanges(upd) > 0) {
        casSucceeded = true
        break
      }
    }
  }

  if (!casSucceeded) {
    return jsonResponse({ error: 'Concurrent write conflict; retry publish' }, 409)
  }

  const workXp = computeWorkXp(mergedSnapshot.threads)
  await computeAndPersistUserJourneyWorkXp(db, device.user_id, data.day, workXp)

  const wireHash = await sha256Hex(rawResult.bytes)
  return new Response(null, {
    status: 204,
    headers: {
      'X-Threadwatch-SHA256': wireHash,
      'X-Threadwatch-Snapshot-SHA256': snapshotHash,
      'Cache-Control': 'no-store',
    },
  })
}

async function handleGetBoard(request, url, db, jsonResponse) {
  const session = await authenticateSession(request, db)
  if (!session) return jsonResponse({ error: 'Unauthorized' }, 401)
  const userId = session.user.id

  const requestedDay = url.searchParams.get('day')
  if (requestedDay && !isValidIsoDay(requestedDay)) {
    return jsonResponse({ error: 'Invalid day parameter (expected YYYY-MM-DD)' }, 400)
  }

  const [daysRes, seenRes, journeyRes] = await Promise.all([
    db
      .prepare('SELECT day, version, updated_at FROM user_days WHERE user_id = ? ORDER BY day DESC LIMIT 366')
      .bind(userId)
      .all(),
    db
      .prepare('SELECT review_id FROM user_seen WHERE user_id = ? AND seen_at > unixepoch() - 86400 * 366')
      .bind(userId)
      .all(),
    db
      .prepare('SELECT day, work_xp, league_bonus, level, streak, direct_streak FROM user_journey WHERE user_id = ? ORDER BY day ASC')
      .bind(userId)
      .all(),
  ])

  const dayList = (daysRes?.results || []).map((r) => r.day)
  const seenList = (seenRes?.results || []).map((r) => r.review_id)
  const journeyRows = journeyRes?.results || []

  const targetDay = requestedDay || dayList[0] || todayInTimezone(session.user.timezone)

  const dayRecord = await db
    .prepare('SELECT version, updated_at, snapshot_hash, data_json FROM user_days WHERE user_id = ? AND day = ?')
    .bind(userId, targetDay)
    .first()

  let snapshot
  if (dayRecord?.data_json) {
    try {
      snapshot = JSON.parse(dayRecord.data_json)
    } catch {
      snapshot = { day: targetDay, timezone: session.user.timezone, threads: [], sources: [] }
    }
  } else {
    snapshot = { day: targetDay, timezone: session.user.timezone, threads: [], sources: [] }
  }

  // Merge server-verified league_bonus & compute monotonic level strictly from user_journey
  let totalWork = 0
  let totalBonus = 0
  let priorLevel = 1
  let dayWork = 0
  let dayBonus = 0
  const activeDays = []
  const directDays = []

  for (const row of journeyRows) {
    if (row.day > targetDay) continue
    const w = Number(row.work_xp || 0)
    const b = Number(row.league_bonus || 0)
    const l = Number(row.level || 1)
    totalWork += w
    totalBonus += b
    if (l > priorLevel) priorLevel = l
    if (row.day === targetDay) {
      dayWork = w
      dayBonus = b
    }
    if (w > 0 || b > 0) activeDays.push(row.day)
    if (w > 0) directDays.push(row.day)
  }

  const totalXp = totalWork + totalBonus
  const level = Math.max(priorLevel, 1 + Math.floor(totalXp / 1000))
  const activeRun = computeStreakStats(activeDays, targetDay)
  const directRun = computeStreakStats(directDays, targetDay)

  let corroborated = 0
  let withoutCommits = 0
  if (Array.isArray(snapshot?.archive?.rows) && Array.isArray(snapshot?.archive?.columns)) {
    const proofIdx = snapshot.archive.columns.indexOf('proof') + 1
    const activeIdx = snapshot.archive.columns.indexOf('active') + 1
    const commitsIdx = snapshot.archive.columns.indexOf('commits') + 1
    for (const r of snapshot.archive.rows) {
      if (!Array.isArray(r)) continue
      if (proofIdx > 0 && Number(r[proofIdx] || 0) > 1) corroborated++
      if (activeIdx > 0 && Number(r[activeIdx] || 0) > 0 && commitsIdx > 0 && Number(r[commitsIdx] || 0) === 0) {
        withoutCommits++
      }
    }
  }

  const player = {
    name: session.user.display_name,
    login: session.user.github_login,
    avatar: session.user.avatar_url,
    work: totalWork,
    bonus: totalBonus,
    xp: totalXp,
    dayXP: dayWork,
    dayBonus,
    level,
    streak: activeRun.streak,
    longest: activeRun.longest,
    bestEnd: activeRun.bestEnd,
    activeDays: activeRun.count,
    directDays: directRun.count,
    directStreak: directRun.streak,
    corroborated,
    withoutCommits,
    first: journeyRows.find((r) => Number(r.work_xp || 0) + Number(r.league_bonus || 0) > 0)?.day || targetDay,
    last: activeRun.last,
  }

  // Attach user's primary league standing (Global League if joined, else earliest joined league)
  const primaryLeague = await db
    .prepare(
      `SELECT l.id, l.visibility
       FROM league_members lm
       JOIN leagues l ON l.id = lm.league_id
       WHERE lm.user_id = ?
       ORDER BY CASE WHEN l.visibility = 'global' THEN 0 ELSE 1 END, lm.joined_at ASC
       LIMIT 1`,
    )
    .bind(userId)
    .first()

  let leaguePayload = null
  if (primaryLeague) {
    const standingRow = await db
      .prepare(
        `SELECT data_json
         FROM league_standings
         WHERE league_id = ? AND day <= ?
         ORDER BY day DESC LIMIT 1`,
      )
      .bind(primaryLeague.id, targetDay)
      .first()
    if (standingRow?.data_json) {
      try {
        leaguePayload = toLegacyCompatibleLeague(JSON.parse(standingRow.data_json), session.user.github_login)
      } catch {
        leaguePayload = null
      }
    }
  }

  // Never allow client-uploaded fields to override server-computed player/league/days/seen
  const { player: _ignoredPlayer, league: _ignoredLeague, ...safeSnapshot } = snapshot

  return jsonResponse({
    ...safeSnapshot,
    day: targetDay,
    timezone: session.user.timezone,
    version: dayRecord ? Number(dayRecord.version) : 0,
    days: dayList,
    seen: seenList,
    player,
    league: leaguePayload,
  })
}

async function handleBoardReview(request, url, db, jsonResponse) {
  const session = await authenticateSession(request, db)
  if (!session) return jsonResponse({ error: 'Unauthorized' }, 401)
  const csrf = checkCsrf(request, url, { requireJsonBody: true })
  if (!csrf.ok) return jsonResponse({ error: csrf.error }, csrf.status)

  const parsed = await readJsonBody(request, 16_384)
  if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status)

  const reviewId = parsed.data.id ?? parsed.data.review_id
  const seen = parsed.data.seen
  if (typeof reviewId !== 'string' || !REVIEW_ID_REGEX.test(reviewId) || typeof seen !== 'boolean') {
    return jsonResponse({ error: 'Invalid review payload' }, 400)
  }

  if (seen) {
    await db
      .prepare('INSERT OR REPLACE INTO user_seen (user_id, review_id, seen_at) VALUES (?, ?, unixepoch())')
      .bind(session.user.id, reviewId)
      .run()
  } else {
    await db
      .prepare('DELETE FROM user_seen WHERE user_id = ? AND review_id = ?')
      .bind(session.user.id, reviewId)
      .run()
  }

  return jsonResponse({ ok: true, id: reviewId, seen })
}

async function handleBoardImpact(request, db, jsonResponse) {
  const session = await authenticateSession(request, db)
  if (!session) return jsonResponse({ error: 'Unauthorized' }, 401)

  const row = await db
    .prepare(
      'SELECT end_day, data_json, created_at FROM user_impact_reviews WHERE user_id = ? ORDER BY end_day DESC LIMIT 1',
    )
    .bind(session.user.id)
    .first()

  if (!row) {
    return jsonResponse({ error: 'No completed review' }, 404)
  }
  let payload = {}
  try {
    payload = JSON.parse(row.data_json)
  } catch {
    return jsonResponse({ error: 'Corrupt impact review data' }, 500)
  }
  return jsonResponse({
    ...payload,
    end_day: row.end_day,
    created_at: Number(row.created_at),
  })
}

async function handleListLeagues(request, db, jsonResponse) {
  const session = await authenticateSession(request, db)
  if (!session) return jsonResponse({ error: 'Unauthorized' }, 401)

  const globalLeague = await ensureGlobalLeague(db)

  const [globalStats, joinedRes] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS member_count,
                MAX(CASE WHEN user_id = ? THEN 1 ELSE 0 END) AS is_member
         FROM league_members WHERE league_id = ?`,
      )
      .bind(session.user.id, globalLeague.id)
      .first(),
    db
      .prepare(
        `SELECT l.*, lm.role, lm.share_coop_stats, lm.joined_at,
                (SELECT COUNT(*) FROM league_members m WHERE m.league_id = l.id) AS member_count
         FROM league_members lm
         JOIN leagues l ON l.id = lm.league_id
         WHERE lm.user_id = ?
         ORDER BY CASE WHEN l.visibility = 'global' THEN 0 ELSE 1 END, lm.joined_at ASC`,
      )
      .bind(session.user.id)
      .all(),
  ])

  return jsonResponse({
    global: sanitizeLeague(globalLeague, {
      member_count: Number(globalStats?.member_count || 0),
      is_member: Number(globalStats?.is_member || 0) === 1,
    }),
    leagues: (joinedRes?.results || []).map((row) =>
      sanitizeLeague(row, {
        role: row.role,
        share_coop_stats: Number(row.share_coop_stats),
        joined_at: Number(row.joined_at),
        member_count: Number(row.member_count || 0),
      }),
    ),
  })
}

async function handleCreateLeague(request, url, env, db, jsonResponse) {
  const session = await authenticateSession(request, db)
  if (!session) return jsonResponse({ error: 'Unauthorized' }, 401)
  const csrf = checkCsrf(request, url, { requireJsonBody: true })
  if (!csrf.ok) return jsonResponse({ error: csrf.error }, csrf.status)

  const parsed = await readJsonBody(request, MAX_JSON_BYTES)
  if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status)
  const body = parsed.data

  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 80) {
    return jsonResponse({ error: 'League name must be 1..80 characters' }, 400)
  }

  const visibility = body.visibility === 'public' || body.visibility === 'invite' ? body.visibility : null
  if (!visibility) {
    return jsonResponse({ error: "visibility must be 'public' or 'invite'" }, 400)
  }

  const scoringMode = body.scoring_mode === undefined ? 'github_verified' : body.scoring_mode
  if (scoringMode !== 'github_verified' && scoringMode !== 'coop_xp') {
    return jsonResponse({ error: "scoring_mode must be 'github_verified' or 'coop_xp'" }, 400)
  }
  if (scoringMode === 'coop_xp' && visibility !== 'invite') {
    return jsonResponse({ error: 'coop_xp scoring is only allowed on invite-only leagues' }, 400)
  }

  let slug
  if (body.slug !== undefined) {
    slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : ''
    if (!SLUG_REGEX.test(slug) || slug === GLOBAL_LEAGUE_SLUG) {
      return jsonResponse({ error: 'Invalid or reserved league slug' }, 400)
    }
  } else {
    slug = makeSlug(name)
  }

  const description = typeof body.description === 'string' ? body.description.trim().slice(0, 280) : ''
  const includeRef = body.include_reference_cohort === undefined ? 1 : body.include_reference_cohort ? 1 : 0

  let referenceRepos = []
  if (body.reference_repos !== undefined) {
    try {
      referenceRepos = validateReferenceRepos(body.reference_repos, { strict: true })
    } catch (err) {
      return jsonResponse({ error: err.message }, 400)
    }
  }

  let inviteCode = null
  let inviteCodeHash = null
  let inviteExpiresAt = null
  let inviteMaxUses = null
  const now = nowSec()

  if (visibility === 'invite') {
    const pepper = getInvitePepper(url, env)
    if (!pepper) {
      return jsonResponse({ error: 'Server invite secret is not configured' }, 500)
    }
    // >= 128-bit CSPRNG invite code (24 bytes = 192 bits)
    inviteCode = randomBase64Url(24)
    inviteCodeHash = await hmacSha256Hex(pepper, inviteCode)

    if (body.invite_expires_at !== undefined && body.invite_expires_at !== null) {
      if (!Number.isInteger(body.invite_expires_at) || body.invite_expires_at <= now) {
        return jsonResponse({ error: 'invite_expires_at must be a future unix timestamp' }, 400)
      }
      inviteExpiresAt = body.invite_expires_at
    } else if (body.invite_expires_in_sec !== undefined && body.invite_expires_in_sec !== null) {
      if (!Number.isInteger(body.invite_expires_in_sec) || body.invite_expires_in_sec <= 0) {
        return jsonResponse({ error: 'invite_expires_in_sec must be a positive integer' }, 400)
      }
      inviteExpiresAt = now + body.invite_expires_in_sec
    }

    if (body.invite_max_uses !== undefined && body.invite_max_uses !== null) {
      if (!Number.isInteger(body.invite_max_uses) || body.invite_max_uses <= 0) {
        return jsonResponse({ error: 'invite_max_uses must be a positive integer' }, 400)
      }
      inviteMaxUses = body.invite_max_uses
    }
  }

  const existingSlug = await db.prepare('SELECT id FROM leagues WHERE slug = ?').bind(slug).first()
  if (existingSlug) {
    return jsonResponse({ error: 'League slug already taken' }, 409)
  }

  const leagueId = `lg_${randomHex(12)}`
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO leagues (
             id, slug, name, description, visibility,
             invite_code_hash, invite_expires_at, invite_rotated_at, invite_max_uses, invite_uses,
             owner_user_id, scoring_mode, include_reference_cohort, reference_repos_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, 0, ?, ?, ?, ?, ?)`,
        )
        .bind(
          leagueId,
          slug,
          name,
          description,
          visibility,
          inviteCodeHash,
          inviteExpiresAt,
          inviteMaxUses,
          session.user.id,
          scoringMode,
          includeRef,
          JSON.stringify(referenceRepos),
          now,
        ),
      db
        .prepare(
          `INSERT INTO league_members (league_id, user_id, role, share_coop_stats, joined_at)
           VALUES (?, ?, 'owner', 0, ?)`,
        )
        .bind(leagueId, session.user.id, now),
    ])
  } catch (err) {
    if (/UNIQUE constraint failed.*slug/i.test(String(err?.message || err))) {
      return jsonResponse({ error: 'League slug already taken' }, 409)
    }
    throw err
  }

  const created = await db.prepare('SELECT * FROM leagues WHERE id = ?').bind(leagueId).first()
  const payload = {
    ok: true,
    league: sanitizeLeague(created, { role: 'owner', share_coop_stats: 0 }),
  }
  if (inviteCode) payload.invite_code = inviteCode
  return jsonResponse(payload, 201)
}

async function handleJoinLeague(request, url, env, db, jsonResponse) {
  const session = await authenticateSession(request, db)
  if (!session) return jsonResponse({ error: 'Unauthorized' }, 401)
  const csrf = checkCsrf(request, url, { requireJsonBody: true })
  if (!csrf.ok) return jsonResponse({ error: csrf.error }, csrf.status)

  const parsed = await readJsonBody(request, 16_384)
  if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status)

  const rawInviteCode = typeof parsed.data.invite_code === 'string' ? parsed.data.invite_code.trim() : ''
  const rawSlug = typeof parsed.data.slug === 'string' ? parsed.data.slug.trim().toLowerCase() : ''

  if (!rawInviteCode && !rawSlug) {
    return jsonResponse({ error: 'Provide either slug or invite_code' }, 400)
  }

  let league = null
  if (rawInviteCode) {
    const pepper = getInvitePepper(url, env)
    if (!pepper) {
      return jsonResponse({ error: 'Server invite secret is not configured' }, 500)
    }
    const codeHash = await hmacSha256Hex(pepper, rawInviteCode)
    league = await db
      .prepare("SELECT * FROM leagues WHERE visibility = 'invite' AND invite_code_hash = ?")
      .bind(codeHash)
      .first()
    if (!league) {
      return jsonResponse({ error: 'League not found' }, 404)
    }

    const alreadyMember = await db
      .prepare('SELECT role, share_coop_stats, joined_at FROM league_members WHERE league_id = ? AND user_id = ?')
      .bind(league.id, session.user.id)
      .first()
    if (alreadyMember) {
      return jsonResponse({
        ok: true,
        already_member: true,
        league: sanitizeLeague(league, {
          role: alreadyMember.role,
          share_coop_stats: Number(alreadyMember.share_coop_stats),
        }),
      })
    }

    const now = nowSec()
    if (league.invite_expires_at !== null && Number(league.invite_expires_at) <= now) {
      return jsonResponse({ error: 'Invite code has expired' }, 403)
    }

    // Atomically enforce invite_max_uses against uses of the current invite code (reset to 0 on rotate).
    const claimUse = await db
      .prepare(
        `UPDATE leagues
         SET invite_uses = invite_uses + 1
         WHERE id = ?
           AND invite_code_hash = ?
           AND (invite_expires_at IS NULL OR invite_expires_at > ?)
           AND (invite_max_uses IS NULL OR invite_uses < invite_max_uses)`,
      )
      .bind(league.id, codeHash, now)
      .run()
    if (getChanges(claimUse) === 0) {
      return jsonResponse({ error: 'Invite code usage limit reached' }, 403)
    }

    await db
      .prepare(
        `INSERT OR IGNORE INTO league_members (league_id, user_id, role, share_coop_stats, joined_at)
         VALUES (?, ?, 'member', 0, ?)`,
      )
      .bind(league.id, session.user.id, now)
      .run()

    return jsonResponse({
      ok: true,
      league: sanitizeLeague(league, { role: 'member', share_coop_stats: 0 }),
    })
  }

  // Join public or global league by slug (invite rooms NEVER discoverable by slug -> uniform 404)
  if (rawSlug === GLOBAL_LEAGUE_SLUG) {
    league = await ensureGlobalLeague(db)
  } else {
    league = await db.prepare('SELECT * FROM leagues WHERE slug = ?').bind(rawSlug).first()
  }
  if (!league || league.visibility === 'invite') {
    return jsonResponse({ error: 'League not found' }, 404)
  }

  const stmts = [
    db
      .prepare(
        `INSERT OR IGNORE INTO league_members (league_id, user_id, role, share_coop_stats, joined_at)
         VALUES (?, ?, 'member', 0, unixepoch())`,
      )
      .bind(league.id, session.user.id),
  ]
  if (league.visibility === 'global') {
    stmts.push(
      db
        .prepare('UPDATE users SET joined_global_league = 1, updated_at = unixepoch() WHERE id = ?')
        .bind(session.user.id),
    )
  }
  await db.batch(stmts)

  const membership = await db
    .prepare('SELECT role, share_coop_stats FROM league_members WHERE league_id = ? AND user_id = ?')
    .bind(league.id, session.user.id)
    .first()

  return jsonResponse({
    ok: true,
    league: sanitizeLeague(league, {
      role: membership?.role || 'member',
      share_coop_stats: Number(membership?.share_coop_stats || 0),
    }),
  })
}

async function handleRotateInvite(request, url, env, leagueId, db, jsonResponse) {
  const session = await authenticateSession(request, db)
  if (!session) return jsonResponse({ error: 'Unauthorized' }, 401)
  const csrf = checkCsrf(request, url, { requireJsonBody: false })
  if (!csrf.ok) return jsonResponse({ error: csrf.error }, csrf.status)

  const league = await db.prepare('SELECT * FROM leagues WHERE id = ?').bind(leagueId).first()
  if (!league) return jsonResponse({ error: 'League not found' }, 404)

  const membership = await db
    .prepare('SELECT role FROM league_members WHERE league_id = ? AND user_id = ?')
    .bind(league.id, session.user.id)
    .first()

  if (league.visibility === 'invite' && !membership) {
    return jsonResponse({ error: 'League not found' }, 404)
  }
  if (league.owner_user_id !== session.user.id && membership?.role !== 'owner') {
    return jsonResponse({ error: 'Only the league owner can rotate invite codes' }, 403)
  }
  if (league.visibility !== 'invite') {
    return jsonResponse({ error: 'Only invite leagues have invite codes' }, 400)
  }

  let body = {}
  const ct = request.headers.get('Content-Type')
  if (ct && isExactJsonContentType(request)) {
    const parsed = await readJsonBody(request, 16_384, { allowEmpty: true })
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status)
    body = parsed.data
  }

  const pepper = getInvitePepper(url, env)
  if (!pepper) {
    return jsonResponse({ error: 'Server invite secret is not configured' }, 500)
  }

  const now = nowSec()
  let nextExpiresAt = league.invite_expires_at ?? null
  if (body.invite_expires_at !== undefined) {
    if (body.invite_expires_at === null) {
      nextExpiresAt = null
    } else if (Number.isInteger(body.invite_expires_at) && body.invite_expires_at > now) {
      nextExpiresAt = body.invite_expires_at
    } else {
      return jsonResponse({ error: 'invite_expires_at must be null or a future unix timestamp' }, 400)
    }
  } else if (body.invite_expires_in_sec !== undefined) {
    if (!Number.isInteger(body.invite_expires_in_sec) || body.invite_expires_in_sec <= 0) {
      return jsonResponse({ error: 'invite_expires_in_sec must be a positive integer' }, 400)
    }
    nextExpiresAt = now + body.invite_expires_in_sec
  }

  let nextMaxUses = league.invite_max_uses ?? null
  if (body.invite_max_uses !== undefined) {
    if (body.invite_max_uses === null) {
      nextMaxUses = null
    } else if (Number.isInteger(body.invite_max_uses) && body.invite_max_uses > 0) {
      nextMaxUses = body.invite_max_uses
    } else {
      return jsonResponse({ error: 'invite_max_uses must be null or a positive integer' }, 400)
    }
  }

  const newInviteCode = randomBase64Url(24)
  const newHash = await hmacSha256Hex(pepper, newInviteCode)

  await db
    .prepare(
      `UPDATE leagues
       SET invite_code_hash = ?,
           invite_rotated_at = ?,
           invite_expires_at = ?,
           invite_max_uses = ?,
           invite_uses = 0
       WHERE id = ?`,
    )
    .bind(newHash, now, nextExpiresAt, nextMaxUses, league.id)
    .run()

  return jsonResponse({
    ok: true,
    league_id: league.id,
    invite_code: newInviteCode,
    rotated_at: now,
    invite_expires_at: nextExpiresAt,
    invite_max_uses: nextMaxUses,
  })
}

async function handlePatchMembership(request, url, leagueId, db, jsonResponse) {
  const session = await authenticateSession(request, db)
  if (!session) return jsonResponse({ error: 'Unauthorized' }, 401)
  const csrf = checkCsrf(request, url, { requireJsonBody: true })
  if (!csrf.ok) return jsonResponse({ error: csrf.error }, csrf.status)

  const league = await db.prepare('SELECT * FROM leagues WHERE id = ?').bind(leagueId).first()
  if (!league) return jsonResponse({ error: 'League not found' }, 404)

  const membership = await db
    .prepare('SELECT role, share_coop_stats FROM league_members WHERE league_id = ? AND user_id = ?')
    .bind(league.id, session.user.id)
    .first()
  if (!membership) return jsonResponse({ error: 'League not found' }, 404)

  const parsed = await readJsonBody(request, 16_384)
  if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status)

  if (![0, 1, true, false].includes(parsed.data.share_coop_stats)) {
    return jsonResponse({ error: 'share_coop_stats must be 0, 1, or boolean' }, 400)
  }
  const flag = parsed.data.share_coop_stats ? 1 : 0
  if (flag === 1 && league.visibility !== 'invite') {
    return jsonResponse({ error: 'Co-op telemetry sharing is only allowed in invite-only leagues' }, 400)
  }

  await db
    .prepare('UPDATE league_members SET share_coop_stats = ? WHERE league_id = ? AND user_id = ?')
    .bind(flag, league.id, session.user.id)
    .run()

  return jsonResponse({
    ok: true,
    league_id: league.id,
    share_coop_stats: flag,
  })
}

async function handleLeaveLeague(request, url, leagueId, db, jsonResponse) {
  const session = await authenticateSession(request, db)
  if (!session) return jsonResponse({ error: 'Unauthorized' }, 401)
  const csrf = checkCsrf(request, url, { requireJsonBody: false })
  if (!csrf.ok) return jsonResponse({ error: csrf.error }, csrf.status)

  const league = await db.prepare('SELECT * FROM leagues WHERE id = ?').bind(leagueId).first()
  if (!league) return jsonResponse({ error: 'League not found' }, 404)

  const membership = await db
    .prepare('SELECT role FROM league_members WHERE league_id = ? AND user_id = ?')
    .bind(league.id, session.user.id)
    .first()
  if (!membership) {
    return jsonResponse({ error: 'League not found' }, 404)
  }
  if (membership.role === 'owner' || league.owner_user_id === session.user.id) {
    return jsonResponse({ error: 'League owner cannot leave without transferring ownership' }, 400)
  }

  const stmts = [
    db
      .prepare('DELETE FROM league_members WHERE league_id = ? AND user_id = ?')
      .bind(league.id, session.user.id),
  ]
  if (league.visibility === 'global') {
    stmts.push(
      db
        .prepare('UPDATE users SET joined_global_league = 0, updated_at = unixepoch() WHERE id = ?')
        .bind(session.user.id),
    )
  }
  await db.batch(stmts)

  return jsonResponse({ ok: true, league_id: league.id, left: true })
}

async function handleRemoveMember(request, url, leagueId, targetUserId, db, jsonResponse) {
  const session = await authenticateSession(request, db)
  if (!session) return jsonResponse({ error: 'Unauthorized' }, 401)
  const csrf = checkCsrf(request, url, { requireJsonBody: false })
  if (!csrf.ok) return jsonResponse({ error: csrf.error }, csrf.status)

  const league = await db.prepare('SELECT * FROM leagues WHERE id = ?').bind(leagueId).first()
  if (!league) return jsonResponse({ error: 'League not found' }, 404)

  const actor = await db
    .prepare('SELECT role FROM league_members WHERE league_id = ? AND user_id = ?')
    .bind(league.id, session.user.id)
    .first()
  if (league.visibility === 'invite' && !actor) {
    return jsonResponse({ error: 'League not found' }, 404)
  }
  if (!actor || (actor.role !== 'owner' && actor.role !== 'admin')) {
    return jsonResponse({ error: 'Forbidden' }, 403)
  }

  const target = await db
    .prepare('SELECT role FROM league_members WHERE league_id = ? AND user_id = ?')
    .bind(league.id, targetUserId)
    .first()
  if (!target) return jsonResponse({ error: 'Member not found' }, 404)
  if (target.role === 'owner') {
    return jsonResponse({ error: 'Cannot remove league owner' }, 400)
  }

  await db
    .prepare('DELETE FROM league_members WHERE league_id = ? AND user_id = ?')
    .bind(league.id, targetUserId)
    .run()

  return jsonResponse({ ok: true, league_id: league.id, removed_user_id: targetUserId })
}

async function handleGetLeagueStandings(request, url, leagueId, db, jsonResponse) {
  const league =
    leagueId === GLOBAL_LEAGUE_ID
      ? await ensureGlobalLeague(db)
      : await db.prepare('SELECT * FROM leagues WHERE id = ?').bind(leagueId).first()

  if (!league) {
    return jsonResponse({ error: 'League not found' }, 404)
  }

  // Uniform 404 isolation for invite-only rooms (identical response for non-members & unauthenticated)
  if (league.visibility === 'invite') {
    const session = await authenticateSession(request, db)
    if (!session) {
      return jsonResponse({ error: 'League not found' }, 404)
    }
    const member = await db
      .prepare('SELECT 1 AS ok FROM league_members WHERE league_id = ? AND user_id = ?')
      .bind(league.id, session.user.id)
      .first()
    if (!member) {
      return jsonResponse({ error: 'League not found' }, 404)
    }
  }

  const requestedDay = url.searchParams.get('day')
  if (requestedDay && !isValidIsoDay(requestedDay)) {
    return jsonResponse({ error: 'Invalid day parameter (expected YYYY-MM-DD)' }, 400)
  }
  const cohortParam = url.searchParams.get('cohort')
  const cohort = cohortParam === 'joined' ? 'joined' : 'all'

  const standingRow = requestedDay
    ? await db
        .prepare('SELECT day, computed_at, data_json FROM league_standings WHERE league_id = ? AND day = ?')
        .bind(league.id, requestedDay)
        .first()
    : await db
        .prepare(
          'SELECT day, computed_at, data_json FROM league_standings WHERE league_id = ? ORDER BY day DESC LIMIT 1',
        )
        .bind(league.id)
        .first()

  let materialized = null
  if (standingRow?.data_json) {
    try {
      materialized = JSON.parse(standingRow.data_json)
    } catch {
      materialized = null
    }
  }

  const effectiveDay = standingRow?.day || requestedDay || utcDateString()
  const baseStandings = materialized
    ? cohort === 'joined'
      ? Array.isArray(materialized.joined)
        ? materialized.joined
        : (materialized.standings || []).filter((e) => e.is_member)
      : materialized.standings || []
    : []

  const verifiedStandings = baseStandings.map((entry) => ({
    ...entry,
    source: 'verified_github',
  }))

  // Dynamically join aggregate co-op telemetry ON READ strictly for invite rooms + live share_coop_stats = 1
  const coop = []
  if (league.visibility === 'invite') {
    const optInRes = await db
      .prepare(
        `SELECT u.id AS user_id, u.github_id, u.github_login, u.display_name, u.avatar_url
         FROM league_members lm
         JOIN users u ON u.id = lm.user_id
         WHERE lm.league_id = ? AND lm.share_coop_stats = 1
         ORDER BY u.github_login ASC`,
      )
      .bind(league.id)
      .all()

    for (const member of optInRes?.results || []) {
      const journeyRes = await db
        .prepare(
          `SELECT day, work_xp, league_bonus, level, streak, direct_streak
           FROM user_journey
           WHERE user_id = ? AND day <= ?
           ORDER BY day ASC`,
        )
        .bind(member.user_id, effectiveDay)
        .all()
      const rows = journeyRes?.results || []
      let totalWork = 0
      let totalBonus = 0
      let maxLevel = 1
      let dayWork = 0
      const activeDays = []
      const directDays = []

      for (const r of rows) {
        const w = Number(r.work_xp || 0)
        const b = Number(r.league_bonus || 0)
        totalWork += w
        totalBonus += b
        if (Number(r.level || 1) > maxLevel) maxLevel = Number(r.level || 1)
        if (r.day === effectiveDay) dayWork = w
        if (w > 0 || b > 0) activeDays.push(r.day)
        if (w > 0) directDays.push(r.day)
      }
      const totalXp = totalWork + totalBonus
      const level = Math.max(maxLevel, 1 + Math.floor(totalXp / 1000))
      const activeRun = computeStreakStats(activeDays, effectiveDay)
      const directRun = computeStreakStats(directDays, effectiveDay)

      coop.push({
        github_id: Number(member.github_id),
        github_login: member.github_login,
        display_name: member.display_name,
        avatar_url: member.avatar_url || '',
        work_xp: totalWork,
        day_work_xp: dayWork,
        league_bonus: totalBonus,
        total_xp: totalXp,
        level,
        streak: activeRun.streak,
        direct_streak: directRun.streak,
        source: 'collector_telemetry',
      })
    }

    coop.sort((a, b) => b.work_xp - a.work_xp || a.github_login.localeCompare(b.github_login))
  }

  return jsonResponse({
    league: sanitizeLeague(league),
    day: effectiveDay,
    cohort,
    asof: materialized?.asof ?? (standingRow ? Number(standingRow.computed_at) : null),
    dates: materialized?.dates ?? [],
    judge: materialized?.judge ?? null,
    source: 'verified_github',
    standings: verifiedStandings,
    rows: materialized?.rows ?? {},
    coop,
  })
}

async function handleRefreshLeague(request, url, env, leagueId, db, jsonResponse) {
  const localDev = isLocalDev(url, env)
  const session = await authenticateSession(request, db)
  if (!session) {
    return jsonResponse({ error: 'Unauthorized' }, 401)
  }
  const csrf = checkCsrf(request, url, { requireJsonBody: false })
  if (!csrf.ok) return jsonResponse({ error: csrf.error }, csrf.status)

  const league =
    leagueId === GLOBAL_LEAGUE_ID
      ? await ensureGlobalLeague(db)
      : await db.prepare('SELECT * FROM leagues WHERE id = ?').bind(leagueId).first()
  if (!league) return jsonResponse({ error: 'League not found' }, 404)

  const membership = await db
    .prepare('SELECT role FROM league_members WHERE league_id = ? AND user_id = ?')
    .bind(league.id, session.user.id)
    .first()
  if (league.visibility === 'invite' && !membership) {
    return jsonResponse({ error: 'League not found' }, 404)
  }
  const isOwner = league.owner_user_id === session.user.id || membership?.role === 'owner'
  // Always require owner on invite rooms; in local dev allow authenticated members to refresh global/public leagues.
  if (!isOwner && !(localDev && league.visibility !== 'invite' && membership)) {
    return jsonResponse({ error: 'Only the league owner can trigger a refresh' }, 403)
  }

  let body = {}
  const ct = request.headers.get('Content-Type')
  if (ct && isExactJsonContentType(request)) {
    const parsed = await readJsonBody(request, 16_384, { allowEmpty: true })
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status)
    body = parsed.data
  }

  const day = body.day !== undefined ? String(body.day) : undefined
  if (day !== undefined && !isValidIsoDay(day)) {
    return jsonResponse({ error: 'Invalid day (expected YYYY-MM-DD)' }, 400)
  }

  const result = await refreshLeague(db, league.id, {
    day,
    forceRefresh: body.force !== false,
    githubToken: env?.GITHUB_TOKEN || env?.GITHUB_APP_TOKEN || '',
    fetchImpl: typeof env?.__FETCH__ === 'function' ? env.__FETCH__ : undefined,
    judgeFn: typeof env?.__JUDGE__ === 'function' ? env.__JUDGE__ : undefined,
  })

  return jsonResponse({ ok: true, standings: result })
}

async function handlePublicCard(rawLogin, db, jsonResponse) {
  let login
  try {
    login = decodeURIComponent(rawLogin).trim().toLowerCase()
  } catch {
    return jsonResponse({ error: 'Profile not found' }, 404)
  }
  if (!login) return jsonResponse({ error: 'Profile not found' }, 404)

  const user = await db
    .prepare(
      `SELECT id, github_id, github_login, display_name, avatar_url, public_profile, joined_global_league, created_at
       FROM users
       WHERE github_login = ? AND public_profile = 1`,
    )
    .bind(login)
    .first()

  if (!user) {
    return jsonResponse({ error: 'Profile not found' }, 404)
  }

  // 1. Server-verified GitHub standing from canonical Global League
  const globalLeague = await db
    .prepare("SELECT id FROM leagues WHERE visibility = 'global' ORDER BY created_at ASC LIMIT 1")
    .first()
  let verifiedGithub = null
  if (globalLeague) {
    const latest = await db
      .prepare('SELECT day, computed_at, data_json FROM league_standings WHERE league_id = ? ORDER BY day DESC LIMIT 1')
      .bind(globalLeague.id)
      .first()
    if (latest?.data_json) {
      try {
        const parsed = JSON.parse(latest.data_json)
        const list = Array.isArray(parsed.standings) ? parsed.standings : []
        const entry = list.find(
          (e) => Number(e.github_id) === Number(user.github_id) || e.github_login === user.github_login,
        )
        if (entry) {
          verifiedGithub = {
            source: 'verified_github',
            label: 'Verified GitHub',
            day: latest.day,
            asof: Number(latest.computed_at),
            rank: entry.rank,
            total_players: list.length,
            points: entry.points,
            beaten: entry.beaten,
            merges_7d: entry.totals?.merges ?? 0,
            external_prs_7d: entry.totals?.external_merges ?? 0,
            commits_7d: entry.totals?.commits ?? 0,
            active_days_7d: entry.totals?.days ?? 0,
          }
        }
      } catch {
        verifiedGithub = null
      }
    }
  }

  // 2. Aggregate self-reported collector telemetry (ZERO private tasks, projects, or text)
  const journeyRes = await db
    .prepare('SELECT day, work_xp, league_bonus, level FROM user_journey WHERE user_id = ? ORDER BY day ASC')
    .bind(user.id)
    .all()
  const rows = journeyRes?.results || []
  const today = utcDateString()
  let totalWork = 0
  let totalBonus = 0
  let maxLevel = 1
  const activeDays = []
  const directDays = []

  for (const r of rows) {
    const w = Number(r.work_xp || 0)
    const b = Number(r.league_bonus || 0)
    totalWork += w
    totalBonus += b
    if (Number(r.level || 1) > maxLevel) maxLevel = Number(r.level || 1)
    if (w > 0 || b > 0) activeDays.push(r.day)
    if (w > 0) directDays.push(r.day)
  }

  const totalXp = totalWork + totalBonus
  const level = Math.max(maxLevel, 1 + Math.floor(totalXp / 1000))
  const activeRun = computeStreakStats(activeDays, today)
  const directRun = computeStreakStats(directDays, today)

  return jsonResponse({
    user: {
      github_id: Number(user.github_id),
      github_login: user.github_login,
      display_name: user.display_name,
      avatar_url: user.avatar_url || '',
    },
    verified_github: verifiedGithub,
    collector_telemetry: {
      source: 'collector_telemetry',
      label: 'Self-reported Collector Telemetry',
      work_xp: totalWork,
      league_bonus: totalBonus,
      total_xp: totalXp,
      level,
      streak: activeRun.streak,
      longest_streak: activeRun.longest,
      direct_streak: directRun.streak,
      active_days: activeRun.count,
    },
  })
}

export async function handleApiV1(request, env, jsonResponse) {
  const db = env?.THREADS
  if (!db) {
    return jsonResponse({ error: 'Database binding unavailable' }, 500)
  }

  const url = new URL(request.url)
  const path = url.pathname
  const method = request.method.toUpperCase()

  // Auth & Account routes
  if (path === '/api/v1/auth/dev-login' && method === 'POST') {
    return handleDevLogin(request, url, env, db, jsonResponse)
  }
  if (path === '/api/v1/auth/github/start' && method === 'GET') {
    return handleGithubStart(request, url, env, db, jsonResponse)
  }
  if (path === '/api/v1/auth/github/callback' && method === 'GET') {
    return handleGithubCallback(request, url, env, db, jsonResponse)
  }
  if (path === '/api/v1/auth/logout' && method === 'POST') {
    return handleLogout(request, url, db, jsonResponse)
  }
  if (path === '/api/v1/me') {
    if (method === 'GET') return handleGetMe(request, db, jsonResponse)
    if (method === 'PATCH') return handlePatchMe(request, url, db, jsonResponse)
    return jsonResponse({ error: 'Method Not Allowed' }, 405)
  }

  // OAuth Device Flow & Device Management
  if (path === '/api/v1/auth/device/start' && method === 'POST') {
    return handleDeviceStart(request, url, db, jsonResponse)
  }
  if (path === '/api/v1/auth/device/approve' && method === 'POST') {
    return handleDeviceApprove(request, url, db, jsonResponse)
  }
  if (path === '/api/v1/auth/device/poll' && method === 'POST') {
    return handleDevicePoll(request, db, jsonResponse)
  }
  const deviceMatch = /^\/api\/v1\/devices\/([^/]+)$/.exec(path)
  if (deviceMatch && method === 'DELETE') {
    const deviceId = safeDecodeSegment(deviceMatch[1])
    if (!deviceId) return jsonResponse({ error: 'Invalid device ID encoding' }, 400)
    return handleRevokeDevice(request, url, deviceId, db, jsonResponse)
  }

  // Write-only Multi-Device Collector Ingestion
  if (path === '/api/v1/publish/device' && method === 'POST') {
    return handlePublishDevice(request, db, jsonResponse)
  }

  // Private User Board Routes
  if (path === '/api/v1/board' && method === 'GET') {
    return handleGetBoard(request, url, db, jsonResponse)
  }
  if (path === '/api/v1/board/review' && method === 'POST') {
    return handleBoardReview(request, url, db, jsonResponse)
  }
  if (path === '/api/v1/board/impact' && method === 'GET') {
    return handleBoardImpact(request, db, jsonResponse)
  }

  // Leagues, Invite Rooms & Public Cards
  if (path === '/api/v1/leagues') {
    if (method === 'GET') return handleListLeagues(request, db, jsonResponse)
    if (method === 'POST') return handleCreateLeague(request, url, env, db, jsonResponse)
    return jsonResponse({ error: 'Method Not Allowed' }, 405)
  }
  if (path === '/api/v1/leagues/join' && method === 'POST') {
    return handleJoinLeague(request, url, env, db, jsonResponse)
  }

  const rotateMatch = /^\/api\/v1\/leagues\/([^/]+)\/invite\/rotate$/.exec(path)
  if (rotateMatch && method === 'POST') {
    const leagueId = safeDecodeSegment(rotateMatch[1])
    if (!leagueId) return jsonResponse({ error: 'Invalid league ID encoding' }, 400)
    return handleRotateInvite(request, url, env, leagueId, db, jsonResponse)
  }

  const membershipMatch = /^\/api\/v1\/leagues\/([^/]+)\/membership$/.exec(path)
  if (membershipMatch && method === 'PATCH') {
    const leagueId = safeDecodeSegment(membershipMatch[1])
    if (!leagueId) return jsonResponse({ error: 'Invalid league ID encoding' }, 400)
    return handlePatchMembership(request, url, leagueId, db, jsonResponse)
  }

  const leaveMatch = /^\/api\/v1\/leagues\/([^/]+)\/leave$/.exec(path)
  if (leaveMatch && method === 'DELETE') {
    const leagueId = safeDecodeSegment(leaveMatch[1])
    if (!leagueId) return jsonResponse({ error: 'Invalid league ID encoding' }, 400)
    return handleLeaveLeague(request, url, leagueId, db, jsonResponse)
  }

  const removeMemberMatch = /^\/api\/v1\/leagues\/([^/]+)\/members\/([^/]+)$/.exec(path)
  if (removeMemberMatch && method === 'DELETE') {
    const leagueId = safeDecodeSegment(removeMemberMatch[1])
    const targetUserId = safeDecodeSegment(removeMemberMatch[2])
    if (!leagueId || !targetUserId) return jsonResponse({ error: 'Invalid path encoding' }, 400)
    return handleRemoveMember(request, url, leagueId, targetUserId, db, jsonResponse)
  }

  const standingsMatch = /^\/api\/v1\/leagues\/([^/]+)\/standings$/.exec(path)
  if (standingsMatch && method === 'GET') {
    const leagueId = safeDecodeSegment(standingsMatch[1])
    if (!leagueId) return jsonResponse({ error: 'Invalid league ID encoding' }, 400)
    return handleGetLeagueStandings(request, url, leagueId, db, jsonResponse)
  }

  const refreshMatch = /^\/api\/v1\/leagues\/([^/]+)\/refresh$/.exec(path)
  if (refreshMatch && method === 'POST') {
    const leagueId = safeDecodeSegment(refreshMatch[1])
    if (!leagueId) return jsonResponse({ error: 'Invalid league ID encoding' }, 400)
    return handleRefreshLeague(request, url, env, leagueId, db, jsonResponse)
  }

  const publicCardMatch = /^\/api\/v1\/u\/([^/]+)$/.exec(path)
  if (publicCardMatch && method === 'GET') {
    return handlePublicCard(publicCardMatch[1], db, jsonResponse)
  }

  return jsonResponse({ error: 'Not found' }, 404)
}
