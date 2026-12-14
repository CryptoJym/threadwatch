import { threadwatch } from './board-api.mjs'

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://avatars.githubusercontent.com https://github.com; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
}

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

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const path = url.pathname
    const isLocalDev = url.hostname === '127.0.0.1' || url.hostname === 'localhost'

    if (path === '/healthz') {
      return jsonResponse({
        ok: true,
        service: 'threadwatch',
        d1_bound: Boolean(env.THREADS),
      })
    }

    if (!isLocalDev) {
      const allowed = allowedEmails(env)
      const actorEmail = (
        request.headers.get('Cf-Access-Authenticated-User-Email') ||
        request.headers.get('cf-access-authenticated-user-email') ||
        ''
      )
        .trim()
        .toLowerCase()
      const hasJwt = Boolean(
        request.headers.get('Cf-Access-Jwt-Assertion') ||
          request.headers.get('cf-access-jwt-assertion'),
      )
      if (!hasJwt || (allowed.size > 0 && !allowed.has(actorEmail))) {
        return jsonResponse({ ok: false, error: 'Unauthorized' }, 403)
      }
    }

    if (path === '/' || path === '/index.html') {
      return Response.redirect(new URL('/threads/', url.origin), 302)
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
