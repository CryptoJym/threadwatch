-- Target multi-tenant Cloudflare D1 (SQLite) schema for Threadwatch Multiplayer.
-- See docs/MULTIPLAYER_PLAN.md for the full architecture, auth flow, security invariants, and migration plan.

PRAGMA foreign_keys = ON;

-- 1. Verified user identity (GitHub OAuth, minimal read:user scope; no repo tokens stored in D1)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  github_id INTEGER UNIQUE NOT NULL CHECK (github_id > 0),
  github_login TEXT UNIQUE NOT NULL COLLATE NOCASE CHECK (github_login = lower(github_login) AND length(github_login) BETWEEN 1 AND 39),
  display_name TEXT NOT NULL CHECK (length(trim(display_name)) > 0),
  avatar_url TEXT NOT NULL DEFAULT '',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  public_profile INTEGER NOT NULL DEFAULT 0 CHECK (public_profile IN (0, 1)),         -- 0 = private, 1 = opt-in /api/v1/u/:login card
  joined_global_league INTEGER NOT NULL DEFAULT 1 CHECK (joined_global_league IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 2. Browser sessions (HttpOnly cookie -> SHA-256 hash stored here)
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

-- 3. Short-lived OAuth state & PKCE verifiers (CSRF protection for GitHub OAuth callback)
CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  redirect_to TEXT NOT NULL DEFAULT '/threads/',
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oauth_states_expires ON oauth_states(expires_at);

-- 4. Short-lived OAuth Device Flow codes for CLI pairing (TTL <= 10 minutes, single-use)
CREATE TABLE IF NOT EXISTS device_auth_codes (
  device_code_hash TEXT PRIMARY KEY,
  user_code_hash TEXT UNIQUE NOT NULL,
  device_name TEXT NOT NULL,
  approved_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  approved_at INTEGER,
  consumed_at INTEGER,
  poll_interval_sec INTEGER NOT NULL DEFAULT 5 CHECK (poll_interval_sec >= 5),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_device_auth_codes_expires ON device_auth_codes(expires_at);

-- 5. Scoped per-device collector tokens (paired via OAuth Device Flow; soft-revoked to preserve pulse history)
CREATE TABLE IF NOT EXISTS device_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_name TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  scope TEXT NOT NULL DEFAULT 'publish:write' CHECK (scope IN ('publish:write')),
  expires_at INTEGER,
  last_seen_at INTEGER,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_device_tokens_user ON device_tokens(user_id);

-- 6. Private per-user daily snapshots (derived task/project summaries only; never raw chat logs)
--    `version` supports optimistic compare-and-swap (CAS) merges across concurrent device uploads.
CREATE TABLE IF NOT EXISTS user_days (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL CHECK (length(day) = 10 AND day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
  updated_at INTEGER NOT NULL,
  snapshot_hash TEXT NOT NULL,
  data_json TEXT NOT NULL,
  PRIMARY KEY (user_id, day)
);

-- 7. Per-device partial pulses (enables cloud multi-machine merge without SSH; composite FK prevents cross-tenant device_id binding)
CREATE TABLE IF NOT EXISTS user_device_pulses (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  day TEXT NOT NULL CHECK (length(day) = 10 AND day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  updated_at INTEGER NOT NULL,
  threads_json TEXT NOT NULL,
  health_json TEXT NOT NULL,
  PRIMARY KEY (user_id, device_id, day),
  FOREIGN KEY (user_id, device_id) REFERENCES device_tokens(user_id, id) ON DELETE RESTRICT
);

-- 8. Private per-user review acknowledgments
CREATE TABLE IF NOT EXISTS user_seen (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  review_id TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, review_id)
);
CREATE INDEX IF NOT EXISTS idx_user_seen_user_at ON user_seen(user_id, seen_at);

-- 9. Per-user RPG progression (Work XP from collector, verified League Bonus from canonical Global League UTC day)
CREATE TABLE IF NOT EXISTS user_journey (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL CHECK (length(day) = 10 AND day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  work_xp INTEGER NOT NULL DEFAULT 0 CHECK (work_xp >= 0),
  league_bonus INTEGER NOT NULL DEFAULT 0 CHECK (league_bonus >= 0),
  level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
  streak INTEGER NOT NULL DEFAULT 0 CHECK (streak >= 0),
  direct_streak INTEGER NOT NULL DEFAULT 0 CHECK (direct_streak >= 0),
  PRIMARY KEY (user_id, day)
);

-- 10. Private per-user 12-week impact reviews
CREATE TABLE IF NOT EXISTS user_impact_reviews (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  end_day TEXT NOT NULL CHECK (length(end_day) = 10 AND end_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  data_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, end_day)
);

-- 10b. Private per-user preferences (custom self-metric weights, UI preferences)
CREATE TABLE IF NOT EXISTS user_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  prefs_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL
);

-- 11. Competitive leagues & invite-only rooms
CREATE TABLE IF NOT EXISTS leagues (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL COLLATE NOCASE,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  description TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL CHECK (visibility IN ('global', 'public', 'invite')),
  invite_code_hash TEXT,                              -- Peppered HMAC-SHA256 of >=128-bit CSPRNG invite code
  invite_expires_at INTEGER,
  invite_rotated_at INTEGER,
  invite_max_uses INTEGER CHECK (invite_max_uses IS NULL OR invite_max_uses > 0),
  invite_uses INTEGER NOT NULL DEFAULT 0 CHECK (invite_uses >= 0),
  owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  scoring_mode TEXT NOT NULL DEFAULT 'github_verified' CHECK (scoring_mode IN ('github_verified', 'coop_xp')),
  include_reference_cohort INTEGER NOT NULL DEFAULT 1 CHECK (include_reference_cohort IN (0, 1)),
  reference_repos_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  CHECK (visibility != 'invite' OR invite_code_hash IS NOT NULL),
  CHECK (scoring_mode != 'coop_xp' OR visibility = 'invite')
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_leagues_invite_code ON leagues(invite_code_hash) WHERE invite_code_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS league_members (
  league_id TEXT NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
  share_coop_stats INTEGER NOT NULL DEFAULT 0 CHECK (share_coop_stats IN (0, 1)),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (league_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_league_members_user ON league_members(user_id);

-- 12. Server-verified public GitHub daily cache keyed by immutable github_id (prevents rename hijacking)
CREATE TABLE IF NOT EXISTS github_daily_stats (
  github_id INTEGER NOT NULL CHECK (github_id > 0),
  github_login TEXT NOT NULL COLLATE NOCASE CHECK (github_login = lower(github_login)),
  day TEXT NOT NULL CHECK (length(day) = 10 AND day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  public_prs_merged INTEGER NOT NULL DEFAULT 0 CHECK (public_prs_merged >= 0),
  external_prs_merged INTEGER NOT NULL DEFAULT 0 CHECK (external_prs_merged >= 0),
  public_commits INTEGER NOT NULL DEFAULT 0 CHECK (public_commits >= 0),
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (github_id, day)
);
CREATE INDEX IF NOT EXISTS idx_github_daily_stats_login ON github_daily_stats(github_login, day);

-- 13. Shared daily anonymized judge weights (computed once per league per UTC day via INSERT OR IGNORE)
CREATE TABLE IF NOT EXISTS league_judgments (
  league_id TEXT NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
  day TEXT NOT NULL CHECK (length(day) = 10 AND day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  merges_weight INTEGER NOT NULL CHECK (merges_weight BETWEEN 40 AND 65),
  commits_weight INTEGER NOT NULL CHECK (commits_weight BETWEEN 20 AND 45),
  days_weight INTEGER NOT NULL CHECK (days_weight BETWEEN 10 AND 25),
  why TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (league_id, day),
  CHECK (merges_weight + commits_weight + days_weight = 100)
);

-- 14. Materialized public-only league standings snapshot for O(1) board reads
--     NEVER stores private GitHub totals or share_coop_stats telemetry (merged dynamically on read).
CREATE TABLE IF NOT EXISTS league_standings (
  league_id TEXT NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
  day TEXT NOT NULL CHECK (length(day) = 10 AND day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  computed_at INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  PRIMARY KEY (league_id, day)
);
