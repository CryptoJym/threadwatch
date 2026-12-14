-- Target multi-tenant Cloudflare D1 (SQLite) schema for Threadwatch Multiplayer.
-- See docs/MULTIPLAYER_PLAN.md for the full architecture, auth flow, and migration plan.

PRAGMA foreign_keys = ON;

-- 1. Verified user identity (GitHub OAuth)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  github_id INTEGER UNIQUE NOT NULL,
  github_login TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  avatar_url TEXT NOT NULL DEFAULT '',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  public_profile INTEGER NOT NULL DEFAULT 0,          -- 0 = private, 1 = opt-in /u/:login card
  joined_global_league INTEGER NOT NULL DEFAULT 1,    -- 1 = participates in Global Builder League
  github_token_enc TEXT,                              -- Optional encrypted OAuth token for rate-limit scaling & self-only private counts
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

-- 3. Scoped per-device collector tokens (paired via OAuth Device Flow; zero shared SYNC_KEY)
CREATE TABLE IF NOT EXISTS device_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_name TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  last_seen_at INTEGER,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_device_tokens_user ON device_tokens(user_id);

-- 4. Private per-user daily snapshots (derived task/project summaries only; never raw chat logs)
CREATE TABLE IF NOT EXISTS user_days (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,                                  -- YYYY-MM-DD in user's configured timezone
  updated_at INTEGER NOT NULL,
  snapshot_hash TEXT NOT NULL,
  data_json TEXT NOT NULL,
  PRIMARY KEY (user_id, day)
);

-- 5. Optional per-device partial pulses (enables multi-machine merge in the cloud without SSH)
CREATE TABLE IF NOT EXISTS user_device_pulses (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES device_tokens(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  threads_json TEXT NOT NULL,
  health_json TEXT NOT NULL,
  PRIMARY KEY (user_id, device_id, day)
);

-- 6. Private per-user review acknowledgments
CREATE TABLE IF NOT EXISTS user_seen (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  review_id TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, review_id)
);

-- 7. Per-user RPG progression (Work XP, verified League Bonus high-water mark, monotonic Level & streaks)
CREATE TABLE IF NOT EXISTS user_journey (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  work_xp INTEGER NOT NULL DEFAULT 0,
  league_bonus INTEGER NOT NULL DEFAULT 0,            -- Verified server-side from official public standings
  level INTEGER NOT NULL DEFAULT 1,
  streak INTEGER NOT NULL DEFAULT 0,
  direct_streak INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

-- 8. Private per-user 12-week impact reviews
CREATE TABLE IF NOT EXISTS user_impact_reviews (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  end_day TEXT NOT NULL,
  data_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, end_day)
);

-- 9. Competitive leagues & invite-only rooms
CREATE TABLE IF NOT EXISTS leagues (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL CHECK (visibility IN ('global', 'public', 'invite')),
  invite_code_hash TEXT,                              -- Required when visibility = 'invite'
  owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  scoring_mode TEXT NOT NULL DEFAULT 'github_verified' CHECK (scoring_mode IN ('github_verified', 'coop_xp')),
  include_reference_cohort INTEGER NOT NULL DEFAULT 1,
  reference_repos_json TEXT NOT NULL DEFAULT '[]',    -- Optional custom GitHub repos for ghost/reference peers
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS league_members (
  league_id TEXT NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
  share_coop_stats INTEGER NOT NULL DEFAULT 0,        -- Opt-in aggregate XP/streak sharing inside trusted rooms
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (league_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_league_members_user ON league_members(user_id);

-- 10. Server-verified public GitHub daily cache (deduplicated across all leagues; tamper-proof!)
CREATE TABLE IF NOT EXISTS github_daily_stats (
  github_login TEXT NOT NULL,
  day TEXT NOT NULL,                                  -- YYYY-MM-DD (GitHub UTC date)
  public_prs_merged INTEGER NOT NULL DEFAULT 0,
  public_commits INTEGER NOT NULL DEFAULT 0,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (github_login, day)
);

-- 11. Shared daily anonymized judge weights (computed once per league per UTC day)
CREATE TABLE IF NOT EXISTS league_judgments (
  league_id TEXT NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  merges_weight INTEGER NOT NULL CHECK (merges_weight BETWEEN 40 AND 65),
  commits_weight INTEGER NOT NULL CHECK (commits_weight BETWEEN 20 AND 45),
  days_weight INTEGER NOT NULL CHECK (days_weight BETWEEN 10 AND 25),
  why TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (league_id, day),
  CHECK (merges_weight + commits_weight + days_weight = 100)
);

-- 12. Materialized league standings snapshot for O(1) board reads
CREATE TABLE IF NOT EXISTS league_standings (
  league_id TEXT NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  computed_at INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  PRIMARY KEY (league_id, day)
);
