/**
 * Server-side GitHub public activity fetcher, daily weight validation,
 * deterministic pairwise percentile standings, and D1 league refresh engine.
 *
 * Uses Web Standard APIs only (fetch, URL, crypto) for Cloudflare Workers compatibility.
 */

export const DEFAULT_WEIGHTS = Object.freeze({
  merges: 50,
  commits: 30,
  days: 20,
  why: 'Default balanced weights applied.',
  model: 'fallback',
})

export const BOT_REGEX =
  /(?:\[bot\]|[-_](?:ro)?bot$|^bot[-_]|dependabot|^renovate|^github-actions|^copilot$|^coderabbit|^claude-code$)/i

export const REPO_REGEX = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
export const GITHUB_LOGIN_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i
export const MAX_REFERENCE_REPOS = 10
export const MAX_DAILY_LEAGUE_BONUS = 500
export const DEFAULT_STALE_SECONDS = 1800
const GITHUB_GRAPHQL_URL = 'https://api.github.com/graphql'
const GITHUB_BATCH_SIZE = 6
const MAX_SEARCH_PAGES = 10

export function utcDateString(date = new Date()) {
  return date.toISOString().slice(0, 10)
}

export function isValidIsoDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false
  const parsed = new Date(`${day}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day
}

export function rollingDays(endDay, count = 7) {
  if (!isValidIsoDay(endDay)) throw new Error(`Invalid ISO day: ${endDay}`)
  const endMs = Date.parse(`${endDay}T00:00:00Z`)
  const out = []
  for (let i = count - 1; i >= 0; i--) {
    out.push(new Date(endMs - i * 86400000).toISOString().slice(0, 10))
  }
  return out
}

export function isBotAccount(login, typename = 'User') {
  if (!login || typeof login !== 'string') return true
  if (typename && typename !== 'User') return true
  return BOT_REGEX.test(login.trim())
}

export function validateReferenceRepos(input, { strict = false } = {}) {
  let list = input
  if (typeof input === 'string') {
    try {
      list = JSON.parse(input)
    } catch {
      if (strict) throw new Error('reference_repos must be a valid JSON array')
      return []
    }
  }
  if (list === null || list === undefined) return []
  if (!Array.isArray(list)) {
    if (strict) throw new Error('reference_repos must be an array')
    return []
  }
  if (strict && list.length > MAX_REFERENCE_REPOS) {
    throw new Error(`reference_repos cannot exceed ${MAX_REFERENCE_REPOS} repositories`)
  }
  const seen = new Set()
  const valid = []
  for (const raw of list) {
    const repo = typeof raw === 'string' ? raw.trim() : ''
    if (!REPO_REGEX.test(repo)) {
      if (strict) throw new Error(`Invalid repository syntax: ${String(raw)}`)
      continue
    }
    const lower = repo.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    valid.push(repo)
    if (valid.length >= MAX_REFERENCE_REPOS) break
  }
  return valid
}

/**
 * Validates daily judge weights matching league.py constraints:
 *   merges: 40..65, commits: 20..45, days: 10..25, integer sum = 100, non-empty why.
 * Falls back deterministically to DEFAULT_WEIGHTS when judge is unavailable or invalid
 * (unless strict: true is explicitly requested).
 */
export function validateWeights(choice, { strict = false } = {}) {
  const fail = (reason) => {
    if (strict) throw new Error(reason)
    return { ...DEFAULT_WEIGHTS }
  }
  if (!choice || typeof choice !== 'object') {
    return fail('Missing weight choice')
  }
  const { merges, commits, days, why, model } = choice
  const validIntegers =
    Number.isInteger(merges) &&
    Number.isInteger(commits) &&
    Number.isInteger(days) &&
    merges >= 40 &&
    merges <= 65 &&
    commits >= 20 &&
    commits <= 45 &&
    days >= 10 &&
    days <= 25 &&
    merges + commits + days === 100
  if (!validIntegers) {
    return fail('Invalid weight mix')
  }
  if (typeof why !== 'string' || !why.trim()) {
    return fail('Missing weight explanation')
  }
  return {
    merges,
    commits,
    days,
    why: why.trim().replace(/\s+/g, ' ').slice(0, 300),
    model: typeof model === 'string' && model.trim() ? model.trim().slice(0, 80) : 'judge',
  }
}

function normalizeSeries(series) {
  if (!Array.isArray(series) || series.length !== 7) {
    throw new Error('Seven daily integer counts are required')
  }
  return series.map((n) => {
    if (!Number.isInteger(n) || n < 0) throw new Error('Daily counts must be non-negative integers')
    return n
  })
}

function rowMetrics(merges, commits) {
  let totalMerges = 0
  let totalCommits = 0
  let activeDays = 0
  for (let i = 0; i < 7; i++) {
    totalMerges += merges[i]
    totalCommits += commits[i]
    if (merges[i] > 0 || commits[i] > 0) activeDays++
  }
  return [totalMerges, totalCommits, activeDays]
}

function roundTenth(value) {
  return Math.round((value + Number.EPSILON) * 10) / 10
}

function scoreGroup(items, mix) {
  if (items.length === 0) return []
  const n = items.length - 1
  const scored = items.map((item) => {
    const [m, c, d] = item._metrics
    const hasActivity = m > 0 || c > 0 || d > 0
    if (n === 0) {
      return {
        ...item,
        _units: hasActivity ? 1 : 0,
        wins: [0, 0, 0],
        points: hasActivity ? 100.0 : 0.0,
      }
    }
    const wins = [0, 0, 0]
    for (const other of items) {
      if (other === item) continue
      for (let i = 0; i < 3; i++) {
        if (item._metrics[i] > other._metrics[i]) wins[i] += 2
        else if (item._metrics[i] === other._metrics[i]) wins[i] += 1
      }
    }
    const units = hasActivity ? mix[0] * wins[0] + mix[1] * wins[1] + mix[2] * wins[2] : 0
    return {
      ...item,
      _units: units,
      wins,
      points: roundTenth(units / (2 * n)),
    }
  })

  scored.sort((a, b) => b._units - a._units || a.key.toLowerCase().localeCompare(b.key.toLowerCase()))

  return scored.map((row) => {
    let higher = 0
    let lower = 0
    for (const other of scored) {
      if (other._units > row._units) higher++
      else if (other._units < row._units) lower++
    }
    const { _metrics, _units, ...clean } = row
    return {
      ...clean,
      rank: 1 + higher,
      beaten: lower,
      source: 'verified_github',
    }
  })
}

/**
 * Deterministic pairwise percentile scoring matching league.py:
 *   1 win per strictly lower opponent, 0.5 per tie, divided by opponents * weight,
 *   rounded to 1 decimal; 0 activity gets 0.0; ties share rank; beaten = strictly lower count.
 *
 * Accepts `rows` as either an array of normalized participant objects or a keyed object map.
 */
export function computeStandings(rows, weights, { memberLogins, referenceOrigins } = {}) {
  const validWeights = validateWeights(weights)
  const mix = [validWeights.merges, validWeights.commits, validWeights.days]

  const memberSet = memberLogins
    ? new Set(Array.from(memberLogins, (l) => String(l).trim().toLowerCase()).filter(Boolean))
    : null
  const originsMap = new Map()
  if (referenceOrigins instanceof Map) {
    for (const [k, v] of referenceOrigins.entries()) {
      originsMap.set(String(k).toLowerCase(), Array.isArray(v) ? v : [])
    }
  } else if (referenceOrigins && typeof referenceOrigins === 'object') {
    for (const [k, v] of Object.entries(referenceOrigins)) {
      originsMap.set(String(k).toLowerCase(), Array.isArray(v) ? v : [])
    }
  }

  const rawList = Array.isArray(rows)
    ? rows
    : rows && typeof rows === 'object'
      ? Object.entries(rows).map(([key, value]) => ({ key, ...value }))
      : []

  const normalized = []
  const rowsByKey = Object.create(null)

  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue
    const login = String(raw.github_login || raw.login || raw.key || '')
      .trim()
      .toLowerCase()
    const key = String(raw.key || login)
      .trim()
      .toLowerCase()
    if (!key) continue

    const merges = normalizeSeries(raw.merges)
    const commits = normalizeSeries(raw.commits)
    const externalMergesTotal = Array.isArray(raw.external_merges)
      ? raw.external_merges.reduce((sum, n) => sum + (Number.isInteger(n) && n > 0 ? n : 0), 0)
      : Number.isInteger(raw.external_merges) && raw.external_merges >= 0
        ? raw.external_merges
        : Number.isInteger(raw.external_prs_merged) && raw.external_prs_merged >= 0
          ? raw.external_prs_merged
          : 0

    const [totalMerges, totalCommits, activeDays] = rowMetrics(merges, commits)
    const isMember = memberSet ? memberSet.has(login) : raw.is_member !== false
    const origins = originsMap.get(login) || (Array.isArray(raw.origins) ? raw.origins : [])
    const githubId = Number.isInteger(raw.github_id) && raw.github_id > 0 ? raw.github_id : null
    const displayName =
      typeof raw.display_name === 'string' && raw.display_name.trim() ? raw.display_name.trim() : login
    const avatarUrl = typeof raw.avatar_url === 'string' ? raw.avatar_url : ''

    const entry = {
      key,
      github_id: githubId,
      github_login: login,
      login,
      display_name: displayName,
      avatar_url: avatarUrl,
      is_member: isMember,
      origins,
      merges,
      commits,
      external_merges: externalMergesTotal,
      totals: {
        merges: totalMerges,
        commits: totalCommits,
        days: activeDays,
        external_merges: externalMergesTotal,
      },
      _metrics: [totalMerges, totalCommits, activeDays],
    }

    normalized.push(entry)
    rowsByKey[key] = {
      github_id: githubId,
      login,
      display_name: displayName,
      avatar_url: avatarUrl,
      is_member: isMember,
      origins,
      merges,
      commits,
      external_merges: externalMergesTotal,
    }
  }

  const standings = scoreGroup(normalized, mix)
  const memberItems = memberSet ? normalized.filter((item) => item.is_member) : normalized
  const joined = memberSet ? scoreGroup(memberItems, mix) : standings

  return {
    weights: validWeights,
    standings,
    joined,
    rows: rowsByKey,
  }
}

async function runGraphQL(query, token, fetchImpl) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'Threadwatch/1',
  }
  if (token) headers.Authorization = `Bearer ${token}`

  const res = await fetchImpl(GITHUB_GRAPHQL_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query }),
  })
  if (!res.ok) {
    throw new Error(`GitHub GraphQL error: HTTP ${res.status}`)
  }
  const body = await res.json()
  if (!body || typeof body !== 'object') {
    throw new Error('GitHub GraphQL returned invalid JSON')
  }
  if (!body.data && Array.isArray(body.errors) && body.errors.length > 0) {
    throw new Error(`GitHub GraphQL error: ${body.errors.map((e) => e.message || e.type).join('; ')}`)
  }
  return body.data || {}
}

function isExternalPr(pr, authorLogin) {
  const author = String(pr?.author?.login || authorLogin || '')
    .trim()
    .toLowerCase()
  const mergedBy = pr?.mergedBy?.login ? String(pr.mergedBy.login).trim().toLowerCase() : ''
  if (mergedBy && mergedBy !== author) return true

  const reviews = Array.isArray(pr?.reviews?.nodes)
    ? pr.reviews.nodes
    : Array.isArray(pr?.reviews)
      ? pr.reviews
      : []
  for (const review of reviews) {
    const reviewer = review?.author?.login ? String(review.author.login).trim().toLowerCase() : ''
    const state = review?.state ? String(review.state).toUpperCase() : 'APPROVED'
    if (reviewer && reviewer !== author && state === 'APPROVED') {
      return true
    }
  }
  return false
}

/**
 * Fetches 7-day public GitHub commit contributions and merged public PRs
 * (including external_prs_merged) for a batch of logins using aliased GraphQL queries.
 * Returns normalized rows keyed by immutable `github_id` (skipping non-User / bot accounts).
 */
export async function fetchGitHubBatch(logins, days, token, fetchImpl = fetch) {
  if (!Array.isArray(days) || days.length === 0) {
    throw new Error('days array is required')
  }
  for (const d of days) {
    if (!isValidIsoDay(d)) {
      throw new Error(`Invalid ISO day in fetchGitHubBatch: ${String(d)}`)
    }
  }
  const daySet = new Set(days)
  const startDay = days[0]
  const endDay = days[days.length - 1]

  const cleanLogins = []
  const seenLogin = new Set()
  for (const raw of Array.isArray(logins) ? logins : []) {
    const login = String(raw || '').trim()
    const lower = login.toLowerCase()
    if (!login || !GITHUB_LOGIN_REGEX.test(login) || seenLogin.has(lower) || isBotAccount(login, 'User')) continue
    seenLogin.add(lower)
    cleanLogins.push(login)
  }

  const byGithubId = Object.create(null)
  if (cleanLogins.length === 0) return byGithubId

  for (let offset = 0; offset < cleanLogins.length; offset += GITHUB_BATCH_SIZE) {
    const chunk = cleanLogins.slice(offset, offset + GITHUB_BATCH_SIZE)
    const parts = []
    for (let i = 0; i < chunk.length; i++) {
      const login = chunk[i]
      const searchExpr = `is:pr is:merged is:public author:${login} merged:${startDay}..${endDay}`
      parts.push(
        `u${i}: user(login: ${JSON.stringify(login)}) {` +
          ` __typename databaseId login name avatarUrl` +
          ` contributionsCollection(from: "${startDay}T00:00:00Z", to: "${endDay}T23:59:59Z") {` +
          ` totalCommitContributions` +
          ` commitContributionsByRepository(maxRepositories: 100) {` +
          ` repository { visibility }` +
          ` contributions(first: 100) { nodes { occurredAt commitCount } }` +
          ` } } }`,
      )
      parts.push(
        `s${i}: search(type: ISSUE, query: ${JSON.stringify(searchExpr)}, first: 100) {` +
          ` issueCount pageInfo { hasNextPage endCursor }` +
          ` nodes { ... on PullRequest {` +
          ` id mergedAt repository { visibility }` +
          ` author { __typename login }` +
          ` mergedBy { __typename login }` +
          ` reviews(first: 20, states: APPROVED) { nodes { state author { __typename login } } }` +
          ` } } }`,
      )
    }

    const data = await runGraphQL(`query { ${parts.join(' ')} }`, token, fetchImpl)

    for (let i = 0; i < chunk.length; i++) {
      const user = data[`u${i}`]
      if (!user || typeof user !== 'object') continue
      const typename = user.__typename || 'User'
      const login = String(user.login || chunk[i]).trim().toLowerCase()
      const githubId = Number(user.databaseId)
      if (!Number.isInteger(githubId) || githubId <= 0) continue
      if (isBotAccount(login, typename)) continue

      const dayStats = {}
      for (const d of days) {
        dayStats[d] = { public_prs_merged: 0, external_prs_merged: 0, public_commits: 0 }
      }

      // Public commits ONLY: strictly filter visibility === 'PUBLIC'
      const repoContribs = user.contributionsCollection?.commitContributionsByRepository || []
      for (const repoEntry of repoContribs) {
        if (repoEntry?.repository?.visibility !== 'PUBLIC') continue
        const nodes = repoEntry?.contributions?.nodes || []
        for (const node of nodes) {
          const d = String(node?.occurredAt || '').slice(0, 10)
          const count = Number(node?.commitCount || 0)
          if (daySet.has(d) && Number.isInteger(count) && count > 0) {
            dayStats[d].public_commits += count
          }
        }
      }

      // Merged public PRs + pagination
      const prNodesById = new Map()
      let searchBlock = data[`s${i}`]
      let page = 0
      while (searchBlock && page < MAX_SEARCH_PAGES) {
        const nodes = Array.isArray(searchBlock.nodes) ? searchBlock.nodes : []
        for (const pr of nodes) {
          if (!pr || typeof pr !== 'object') continue
          const prId = pr.id || `${pr.mergedAt || ''}:${prNodesById.size}`
          prNodesById.set(prId, pr)
        }
        if (!searchBlock.pageInfo?.hasNextPage || !searchBlock.pageInfo?.endCursor) break
        page++
        const searchExpr = `is:pr is:merged is:public author:${login} merged:${startDay}..${endDay}`
        const nextData = await runGraphQL(
          `query { search(type: ISSUE, query: ${JSON.stringify(searchExpr)}, first: 100, after: ${JSON.stringify(
            searchBlock.pageInfo.endCursor,
          )}) { issueCount pageInfo { hasNextPage endCursor } nodes { ... on PullRequest { id mergedAt repository { visibility } author { __typename login } mergedBy { __typename login } reviews(first: 20, states: APPROVED) { nodes { state author { __typename login } } } } } } }`,
          token,
          fetchImpl,
        )
        searchBlock = nextData.search
      }

      for (const pr of prNodesById.values()) {
        if (pr.repository?.visibility && pr.repository.visibility !== 'PUBLIC') continue
        if (pr.author && isBotAccount(pr.author.login || login, pr.author.__typename || 'User')) continue
        const d = String(pr.mergedAt || '').slice(0, 10)
        if (!daySet.has(d)) continue
        dayStats[d].public_prs_merged += 1
        if (isExternalPr(pr, login)) {
          dayStats[d].external_prs_merged += 1
        }
      }

      byGithubId[String(githubId)] = {
        github_id: githubId,
        github_login: login,
        display_name: typeof user.name === 'string' && user.name.trim() ? user.name.trim() : login,
        avatar_url: typeof user.avatarUrl === 'string' ? user.avatarUrl : '',
        days: dayStats,
        merges: days.map((d) => dayStats[d].public_prs_merged),
        external_merges: days.map((d) => dayStats[d].external_prs_merged),
        commits: days.map((d) => dayStats[d].public_commits),
      }
    }
  }

  return byGithubId
}

/**
 * Discovers top non-bot human contributors from validated reference repositories.
 */
export async function fetchReferenceCohort(repos, endDay, token, fetchImpl = fetch, limitPerRepo = 5) {
  const validRepos = validateReferenceRepos(repos)
  if (validRepos.length === 0) {
    return { projects: [], originsByLogin: {}, logins: [] }
  }
  const window = rollingDays(endDay, 14)
  const startDay = window[0]
  const stopDay = window[window.length - 1]
  const originsByLogin = Object.create(null)
  const projects = []

  for (const repo of validRepos) {
    const searchExpr = `is:pr is:merged is:public repo:${repo} merged:${startDay}..${stopDay}`
    const data = await runGraphQL(
      `query { search(type: ISSUE, query: ${JSON.stringify(searchExpr)}, first: 100) { issueCount nodes { ... on PullRequest { id author { __typename login } } } } }`,
      token,
      fetchImpl,
    )
    const nodes = Array.isArray(data?.search?.nodes) ? data.search.nodes : []
    const counts = new Map()
    for (const pr of nodes) {
      const author = pr?.author
      if (!author || isBotAccount(author.login, author.__typename)) continue
      const login = author.login.trim().toLowerCase()
      if (!GITHUB_LOGIN_REGEX.test(login)) continue
      counts.set(login, (counts.get(login) || 0) + 1)
    }
    const leaders = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, limitPerRepo)
    for (const [login, merges] of leaders) {
      if (!Object.hasOwn(originsByLogin, login)) originsByLogin[login] = []
      originsByLogin[login].push({ project: repo, merges })
    }
    projects.push({ repo, count: Number(data?.search?.issueCount || nodes.length) })
  }

  return {
    projects,
    originsByLogin,
    logins: Object.keys(originsByLogin).sort(),
  }
}

async function recomputeUserJourneyLevel(db, userId, day) {
  const agg = await db
    .prepare(
      `SELECT COALESCE(SUM(work_xp), 0) AS total_work,
              COALESCE(SUM(league_bonus), 0) AS total_bonus,
              COALESCE(MAX(level), 1) AS max_level
       FROM user_journey
       WHERE user_id = ? AND day <= ?`,
    )
    .bind(userId, day)
    .first()
  const totalXp = Number(agg?.total_work || 0) + Number(agg?.total_bonus || 0)
  const priorLevel = Math.max(1, Number(agg?.max_level || 1))
  const nextLevel = Math.max(priorLevel, 1 + Math.floor(totalXp / 1000))
  await db
    .prepare('UPDATE user_journey SET level = max(level, ?) WHERE user_id = ? AND day = ?')
    .bind(nextLevel, userId, day)
    .run()
  return nextLevel
}

/**
 * Refreshes a single league:
 *  1. Loads league members + validated reference cohort repos (<= 10).
 *  2. Refreshes stale github_daily_stats(github_id, day) deduplicated across leagues.
 *  3. Ensures one daily judgment in league_judgments via INSERT OR IGNORE (anonymous sorted tuples only).
 *  4. Materializes public-only standings into league_standings(league_id, day).
 *  5. For Global League (visibility = 'global'), updates server-verified UTC high-water league_bonus
 *     = min(500, 10 * beaten) in user_journey(user_id, utc_day).
 */
export async function refreshLeague(
  db,
  leagueId,
  { day, githubToken, fetchImpl, judgeFn, staleSeconds = DEFAULT_STALE_SECONDS, forceRefresh = false } = {},
) {
  const league = await db.prepare('SELECT * FROM leagues WHERE id = ?').bind(leagueId).first()
  if (!league) return null

  const utcDay = day && isValidIsoDay(day) ? day : utcDateString()
  const windowDays = rollingDays(utcDay, 7)
  const nowSec = Math.floor(Date.now() / 1000)

  // 1. Load joined league members
  const memberRes = await db
    .prepare(
      `SELECT u.id AS user_id, u.github_id, u.github_login, u.display_name, u.avatar_url, lm.role
       FROM league_members lm
       JOIN users u ON u.id = lm.user_id
       WHERE lm.league_id = ?
       ORDER BY u.github_login ASC`,
    )
    .bind(league.id)
    .all()
  const members = memberRes?.results || []
  const memberByGithubId = new Map(members.map((m) => [Number(m.github_id), m]))
  const memberLogins = new Set(members.map((m) => String(m.github_login).toLowerCase()))

  // Validated reference cohort repos (capped at 10)
  const validatedRepos =
    league.include_reference_cohort === 1 ? validateReferenceRepos(league.reference_repos_json) : []
  let referenceOrigins = Object.create(null)
  let referenceLogins = []
  let referenceProjects = []

  const hasCustomFetch = typeof fetchImpl === 'function' && fetchImpl !== fetch
  const canFetchGitHub = Boolean(githubToken || hasCustomFetch)
  if (validatedRepos.length > 0 && canFetchGitHub) {
    try {
      const ref = await fetchReferenceCohort(validatedRepos, utcDay, githubToken || '', fetchImpl || fetch)
      referenceOrigins = ref.originsByLogin
      referenceProjects = ref.projects
      referenceLogins = ref.logins.filter((l) => !memberLogins.has(l))
    } catch {
      // Do not fail the league refresh if optional reference repo discovery is unavailable.
      referenceOrigins = Object.create(null)
      referenceLogins = []
      referenceProjects = []
    }
  }

  // 2. Determine which participants have stale github_daily_stats
  const staleLogins = []
  const seenStale = new Set()
  const staleCutoff = nowSec - staleSeconds

  for (const member of members) {
    if (forceRefresh) {
      if (!seenStale.has(member.github_login)) {
        seenStale.add(member.github_login)
        staleLogins.push(member.github_login)
      }
      continue
    }
    const freshRow = await db
      .prepare('SELECT fetched_at FROM github_daily_stats WHERE github_id = ? AND day = ?')
      .bind(member.github_id, utcDay)
      .first()
    if (!freshRow || Number(freshRow.fetched_at) < staleCutoff) {
      if (!seenStale.has(member.github_login)) {
        seenStale.add(member.github_login)
        staleLogins.push(member.github_login)
      }
    }
  }

  for (const refLogin of referenceLogins) {
    if (forceRefresh) {
      if (!seenStale.has(refLogin)) {
        seenStale.add(refLogin)
        staleLogins.push(refLogin)
      }
      continue
    }
    const freshRow = await db
      .prepare('SELECT fetched_at FROM github_daily_stats WHERE github_login = ? AND day = ? LIMIT 1')
      .bind(refLogin, utcDay)
      .first()
    if (!freshRow || Number(freshRow.fetched_at) < staleCutoff) {
      if (!seenStale.has(refLogin)) {
        seenStale.add(refLogin)
        staleLogins.push(refLogin)
      }
    }
  }

  // Fetch stale logins from GitHub and persist deduplicated cache keyed by immutable github_id
  const fetchedByGithubId = Object.create(null)
  if (staleLogins.length > 0 && canFetchGitHub) {
    const batch = await fetchGitHubBatch(staleLogins, windowDays, githubToken || '', fetchImpl || fetch)
    Object.assign(fetchedByGithubId, batch)

    const upserts = []
    for (const userStats of Object.values(batch)) {
      for (const d of windowDays) {
        const counts = userStats.days[d] || { public_prs_merged: 0, external_prs_merged: 0, public_commits: 0 }
        upserts.push(
          db
            .prepare(
              `INSERT INTO github_daily_stats (
                 github_id, github_login, day,
                 public_prs_merged, external_prs_merged, public_commits, fetched_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(github_id, day) DO UPDATE SET
                 github_login = excluded.github_login,
                 public_prs_merged = excluded.public_prs_merged,
                 external_prs_merged = excluded.external_prs_merged,
                 public_commits = excluded.public_commits,
                 fetched_at = excluded.fetched_at`,
            )
            .bind(
              userStats.github_id,
              userStats.github_login.toLowerCase(),
              d,
              counts.public_prs_merged,
              counts.external_prs_merged,
              counts.public_commits,
              nowSec,
            ),
        )
      }
    }
    if (upserts.length > 0) {
      await db.batch(upserts)
    }
  }

  // Build participant 7-day rows strictly from server-verified github_daily_stats
  const participants = new Map() // github_id -> participant row

  async function loadSeriesForGithubId(githubId) {
    const res = await db
      .prepare(
        `SELECT day, public_prs_merged, external_prs_merged, public_commits
         FROM github_daily_stats
         WHERE github_id = ? AND day >= ? AND day <= ?`,
      )
      .bind(githubId, windowDays[0], windowDays[windowDays.length - 1])
      .all()
    const byDay = new Map((res?.results || []).map((r) => [r.day, r]))
    return {
      merges: windowDays.map((d) => Number(byDay.get(d)?.public_prs_merged || 0)),
      external_merges: windowDays.map((d) => Number(byDay.get(d)?.external_prs_merged || 0)),
      commits: windowDays.map((d) => Number(byDay.get(d)?.public_commits || 0)),
    }
  }

  for (const member of members) {
    const githubId = Number(member.github_id)
    const series = await loadSeriesForGithubId(githubId)
    participants.set(githubId, {
      user_id: member.user_id,
      github_id: githubId,
      github_login: member.github_login.toLowerCase(),
      display_name: member.display_name,
      avatar_url: member.avatar_url || '',
      is_member: true,
      origins: Object.hasOwn(referenceOrigins, member.github_login.toLowerCase())
        ? referenceOrigins[member.github_login.toLowerCase()]
        : [],
      ...series,
    })
  }

  for (const refLogin of referenceLogins) {
    const cachedRef = await db
      .prepare(
        `SELECT github_id, github_login
         FROM github_daily_stats
         WHERE github_login = ? AND day >= ? AND day <= ?
         ORDER BY fetched_at DESC LIMIT 1`,
      )
      .bind(refLogin.toLowerCase(), windowDays[0], windowDays[windowDays.length - 1])
      .first()
    if (!cachedRef) continue
    const githubId = Number(cachedRef.github_id)
    if (participants.has(githubId)) continue
    const fetched = fetchedByGithubId[String(githubId)]
    const series = await loadSeriesForGithubId(githubId)
    participants.set(githubId, {
      user_id: null,
      github_id: githubId,
      github_login: cachedRef.github_login.toLowerCase(),
      display_name: fetched?.display_name || cachedRef.github_login.toLowerCase(),
      avatar_url: fetched?.avatar_url || '',
      is_member: false,
      origins: Object.hasOwn(referenceOrigins, refLogin.toLowerCase())
        ? referenceOrigins[refLogin.toLowerCase()]
        : [],
      ...series,
    })
  }

  const participantList = Array.from(participants.values())

  // 3. Ensure one daily judgment in league_judgments using INSERT OR IGNORE
  let judgment = await db
    .prepare('SELECT * FROM league_judgments WHERE league_id = ? AND day = ?')
    .bind(league.id, utcDay)
    .first()

  if (!judgment) {
    // Strictly sorted anonymous [merges, commits, active_days] tuples — zero handles or private data
    const anonymousTuples = participantList
      .map((p) => rowMetrics(p.merges, p.commits))
      .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])

    let chosen = null
    if (typeof judgeFn === 'function') {
      try {
        chosen = await judgeFn(anonymousTuples, { leagueId: league.id, day: utcDay })
      } catch {
        chosen = null
      }
    }
    const validChoice = validateWeights(chosen)

    await db
      .prepare(
        `INSERT OR IGNORE INTO league_judgments (
           league_id, day, merges_weight, commits_weight, days_weight, why, model, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        league.id,
        utcDay,
        validChoice.merges,
        validChoice.commits,
        validChoice.days,
        validChoice.why,
        validChoice.model,
        nowSec,
      )
      .run()

    judgment = await db
      .prepare('SELECT * FROM league_judgments WHERE league_id = ? AND day = ?')
      .bind(league.id, utcDay)
      .first()
  }

  const weights = validateWeights({
    merges: Number(judgment.merges_weight),
    commits: Number(judgment.commits_weight),
    days: Number(judgment.days_weight),
    why: judgment.why,
    model: judgment.model,
  })

  // 4. Compute and materialize PUBLIC-ONLY standings (never storing private GitHub counts or co-op telemetry)
  const computed = computeStandings(participantList, weights, {
    memberLogins,
    referenceOrigins,
  })

  const materialized = {
    league_id: league.id,
    slug: league.slug,
    name: league.name,
    visibility: league.visibility,
    day: utcDay,
    dates: windowDays,
    asof: nowSec,
    period: {
      start: windowDays[0],
      end: windowDays[windowDays.length - 1],
      projects: referenceProjects,
    },
    judge: {
      merges: weights.merges,
      commits: weights.commits,
      days: weights.days,
      why: weights.why,
      model: weights.model,
      day: utcDay,
      at: Number(judgment.created_at),
    },
    reference_repos: validatedRepos,
    standings: computed.standings,
    joined: computed.joined,
    rows: computed.rows,
  }

  await db
    .prepare(
      `INSERT INTO league_standings (league_id, day, computed_at, data_json)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(league_id, day) DO UPDATE SET
         computed_at = excluded.computed_at,
         data_json = excluded.data_json`,
    )
    .bind(league.id, utcDay, nowSec, JSON.stringify(materialized))
    .run()

  // 5. Canonical Global League server-verified UTC daily high-water league_bonus
  if (league.visibility === 'global') {
    for (const entry of computed.standings) {
      if (!entry.is_member || !entry.github_id) continue
      const member = memberByGithubId.get(Number(entry.github_id))
      if (!member) continue
      const dailyBonus = Math.min(MAX_DAILY_LEAGUE_BONUS, 10 * Number(entry.beaten || 0))
      await db
        .prepare(
          `INSERT INTO user_journey (user_id, day, work_xp, league_bonus, level, streak, direct_streak)
           VALUES (?, ?, 0, ?, 1, 0, 0)
           ON CONFLICT(user_id, day) DO UPDATE SET
             league_bonus = max(user_journey.league_bonus, excluded.league_bonus)`,
        )
        .bind(member.user_id, utcDay, dailyBonus)
        .run()
      await recomputeUserJourneyLevel(db, member.user_id, utcDay)
    }
  }

  return materialized
}
