import { threadwatch } from './board-api.mjs'

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://avatars.githubusercontent.com https://github.com; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
}

const jwksCache = new Map()
const JWKS_TTL_MS = 10 * 60 * 1000

function withSecurityHeaders(response, extra = {}) {
  const headers = new Headers(response.headers)
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v)
  for (const [k, v] of Object.entries(extra)) {
    if (v !== null && v !== undefined) headers.set(k, String(v))
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

function jsonResponse(obj, status = 200, extra = {}) {
  return withSecurityHeaders(
    new Response(JSON.stringify(obj), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    }),
    { 'Cache-Control': 'no-store', ...extra },
  )
}

function allowedEmails(env) {
  return new Set(
    String(env.ALLOWED_EMAILS || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  )
}

function base64UrlToBytes(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4)
  const binary = atob(padded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

function decodeJwtPart(part) {
  return JSON.parse(new TextDecoder().decode(base64UrlToBytes(part)))
}

async function loadJwks(env, teamOrigin) {
  if (env.CF_ACCESS_JWKS_JSON) {
    try {
      const parsed = JSON.parse(env.CF_ACCESS_JWKS_JSON)
      return Array.isArray(parsed?.keys) ? parsed.keys : []
    } catch {
      return []
    }
  }
  const cached = jwksCache.get(teamOrigin)
  if (cached && Date.now() - cached.at < JWKS_TTL_MS) return cached.keys
  const res = await fetch(`${teamOrigin}/cdn-cgi/access/certs`, { cf: { cacheTtl: 300 } })
  if (!res.ok) return []
  const body = await res.json().catch(() => null)
  const keys = Array.isArray(body?.keys) ? body.keys : []
  if (keys.length) jwksCache.set(teamOrigin, { at: Date.now(), keys })
  return keys
}

async function verifyAccessJwt(token, env) {
  if (!token || typeof token !== 'string') return null
  const team = String(env.CF_ACCESS_TEAM_DOMAIN || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '')
  const aud = String(env.CF_ACCESS_AUD || '').trim()
  if (!team || !aud) return null

  const parts = token.split('.')
  if (parts.length !== 3 || parts.some((p) => !p)) return null

  let header, payload
  try {
    header = decodeJwtPart(parts[0])
    payload = decodeJwtPart(parts[1])
  } catch {
    return null
  }
  if (header?.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) return null

  const teamOrigin = `https://${team}`
  const nowSec = Math.floor(Date.now() / 1000)
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
  if (!audiences.includes(aud)) return null
  if (payload.iss !== teamOrigin) return null
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null
  if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 60) return null
  if (typeof payload.email !== 'string' || !payload.email.trim()) return null

  let keys = await loadJwks(env, teamOrigin)
  let jwk = keys.find((k) => k.kid === header.kid && k.kty === 'RSA')
  if (!jwk && !env.CF_ACCESS_JWKS_JSON) {
    jwksCache.delete(teamOrigin)
    keys = await loadJwks(env, teamOrigin)
    jwk = keys.find((k) => k.kid === header.kid && k.kty === 'RSA')
  }
  if (!jwk) return null

  try {
    const key = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    )
    const data = new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
    const sig = base64UrlToBytes(parts[2])
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, data)
    return ok ? payload : null
  } catch {
    return null
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const path = url.pathname
    // Local dev bypass requires an explicit dev-only env flag never set in production config.
    const isLocalDev =
      env.ALLOW_LOCAL_DEV === '1' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')

    if (path === '/healthz') {
      return jsonResponse({
        ok: true,
        service: 'threadwatch',
        d1_bound: Boolean(env.THREADS),
      })
    }

    if (!isLocalDev) {
      const allowed = allowedEmails(env)
      // Fail closed if allowlist is empty, or if multiple users are configured on single-tenant schema without explicit opt-in.
      if (allowed.size === 0) {
        return jsonResponse({ ok: false, error: 'Unauthorized' }, 403)
      }
      if (allowed.size > 1 && env.ALLOW_SHARED_SINGLE_TENANT !== '1') {
        return jsonResponse(
          {
            ok: false,
            error:
              'Single-tenant schema does not isolate multiple users. See docs/MULTIPLAYER_PLAN.md or set ALLOW_SHARED_SINGLE_TENANT=1 for an explicitly shared board.',
          },
          403,
        )
      }

      const rawJwt =
        request.headers.get('Cf-Access-Jwt-Assertion') ||
        request.headers.get('cf-access-jwt-assertion') ||
        ''
      const verified = await verifyAccessJwt(rawJwt.trim(), env)
      if (!verified) {
        return jsonResponse({ ok: false, error: 'Unauthorized' }, 403)
      }

      const jwtEmail = verified.email.trim().toLowerCase()
      const headerEmail = (
        request.headers.get('Cf-Access-Authenticated-User-Email') ||
        request.headers.get('cf-access-authenticated-user-email') ||
        ''
      )
        .trim()
        .toLowerCase()
      if ((headerEmail && headerEmail !== jwtEmail) || !allowed.has(jwtEmail)) {
        return jsonResponse({ ok: false, error: 'Unauthorized' }, 403)
      }
    }

    if (path === '/' || path === '/index.html') {
      return withSecurityHeaders(
        new Response(null, {
          status: 302,
          headers: { Location: new URL('/threads/', url.origin).toString() },
        }),
        { 'Cache-Control': 'no-store' },
      )
    }

    if (path === '/api/threads' || path.startsWith('/api/threads/')) {
      return threadwatch(request, env.THREADS, jsonResponse)
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return withSecurityHeaders(new Response('Method Not Allowed', { status: 405 }), {
        Allow: 'GET, HEAD',
        'Cache-Control': 'no-store',
      })
    }

    if (env.ASSETS) {
      const assetRes = await env.ASSETS.fetch(request)
      return withSecurityHeaders(assetRes, {
        'Cache-Control':
          path.startsWith('/threads') && (path.endsWith('/') || path.endsWith('.html'))
            ? 'private, max-age=0, must-revalidate'
            : 'private, max-age=300',
      })
    }

    return withSecurityHeaders(new Response('Not Found', { status: 404 }), { 'Cache-Control': 'no-store' })
  },
}
