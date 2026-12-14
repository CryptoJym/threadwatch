# Threadwatch Multiplayer & Competitive Architecture Plan

> **Goal:** Evolve Threadwatch from a single-owner private dashboard into an open-source, multi-user platform where anyone can sign in, compete on a fair live leaderboard, join private friend/team leagues, and privately track their own AI agent tasks, projects, XP, and work streaks—without ever exposing private chats or letting anyone spoof rankings.

---

## 1. Core Architectural Principle: The Two-Track Trust Boundary

Opening a competitive productivity board to the public introduces a fundamental tension:

- **Task tracking & AI sessions are deeply private** (proprietary codebases, client names, personal notes) and live on each builder's own machine.
- **Open-source clients cannot be trusted for competitive rankings**—if leaderboard position depended on client-submitted task counts or local XP, anyone could `POST` forged numbers and claim `#1`.

Threadwatch resolves this cleanly by separating the platform into **two strictly isolated tracks**:

| Track | Visibility | Source of Truth | Purpose |
| :--- | :--- | :--- | :--- |
| **Track 1: Official Competitive Arena** | Public / League-shared | **Server-pulled GitHub GraphQL API** (verified OAuth handle) | Tamper-proof 7-day rolling Builder League standings, Global League, invite-only Rooms, Head-to-Head Duels, Climb Targets, and verified League Bonus XP. |
| **Track 2: Personal Command Center & RPG** | Strictly private (`user_id`-scoped) | **Local-first collector** on each user's machine(s) + pluggable classifier | Overview, Projects, Task/Subtask Checklists, Review Queue, Connected Machines, Work History Calendar, Personal Work XP, and optional self-only asymmetric private GitHub view. |

Optional middle ground for **trusted invite-only rooms** (friends or a company team): members may explicitly opt in (`share_coop_stats = 1`) to share **aggregate** Work XP and streak numbers inside that room only, clearly badged as `Collector Telemetry` alongside `Verified GitHub`. Thread titles, task checklists, projects, and raw messages are **never** shared across users.

---

## 2. System Architecture

```mermaid
flowchart LR
  subgraph Local["Each User's Machine(s) (Local-First, Private)"]
    Harnesses["AI Harnesses\n(Codex, Antigravity, Claude,\nCursor, T3, Grok)"]
    Collector["Local Collector\n(sources.py + redaction)"]
    SQLite["Local SQLite Ledger\n(raw excerpts stay local)"]
    Classifier["Pluggable Classifier\n(Neon / Gemini / Claude /\nOpenAI / Ollama / Heuristic)"]
    Publisher["HTTPS Publisher\n(scoped device token)"]

    Harnesses --> Collector --> SQLite
    SQLite <--> Classifier
    SQLite --> Publisher
  end

  subgraph Cloud["Cloudflare Workers + D1 (Multi-Tenant Platform)"]
    Auth["GitHub OAuth +\nDevice Flow Auth"]
    Ingest["Ingestion API\nPOST /api/v1/publish"]
    BoardAPI["Board & League API\n(strict user_id scoping)"]
    Cron["League Refresh Cron\n(every 30 min)"]
    Judge["Shared Daily Judge\n(anonymous counts only)"]
    D1[("Cloudflare D1\n(schema.multiuser.sql)")]

    Auth --> D1
    Publisher -->|"Derived snapshots only\n(zero raw chat bodies)"| Ingest --> D1
    BoardAPI <--> D1
    Cron --> D1
    Cron --> Judge --> D1
  end

  subgraph External["External Verification"]
    GH["GitHub GraphQL API\n(server-verified public PRs &\ncommit contributions)"]
  end

  Cron <-->|"Verified handles +\nreference cohorts"| GH
  Browser["User Browser (SPA)\nPrivate Tasks + Shared Leagues"] <-->|"HttpOnly Session Cookie"| BoardAPI
```

---

## 3. Gap Analysis: Single-Owner vs. Multi-User

| Layer | Current Single-User Design | Target Multi-User Design |
| :--- | :--- | :--- |
| **Authentication** | Cloudflare Access email allowlist (`ALLOWED_EMAILS`) | GitHub OAuth 2.0 + signed `HttpOnly` session cookies in D1 (`sessions`), tying every user to a verified `github_id` and `github_login`. |
| **Collector Pairing** | Single global `SYNC_KEY` HMAC secret copied manually | Per-device scoped tokens (`device_tokens`, hashed SHA-256) issued via **OAuth Device Flow** (`threadwatch login`, like `gh auth login`) and revocable per device in the UI. |
| **Multi-Machine Sync** | MacBook forwards over SSH to a hardcoded second Mac (`hub_host`) | Every device pushes directly over HTTPS with its own `device_id`. The Worker stores `user_device_pulses` and materializes a merged daily projection per `(user_id, day)`. |
| **Database Schema** | 3 global tables (`days`, `seen`, `impact_reviews`) | 13 tenant-scoped and league-scoped tables in [`deploy/schema.multiuser.sql`](../deploy/schema.multiuser.sql) with composite primary keys `(user_id, ...)`. |
| **Leaderboard Data** | Local `peers.py` polls GitHub for 1 owner + 7 hardcoded AI repos | Server-side Cloudflare Cron refreshes `github_daily_stats` once per active GitHub handle (deduplicated across all rooms), ranking **real joined builders** alongside optional **Reference Cohorts**. |
| **Daily Weight Judge** | Local `league.py` calls Antigravity CLI once per day | Shared server-side daily judge runs **once per league per UTC day** on anonymous `[merges, commits, days]` tuples, with deterministic fallback (`50 / 30 / 20`). |
| **AI Task Classifier** | Hardcoded Antigravity CLI (`gemini-4-neon`) | Pluggable `Classifier` interface: Antigravity CLI, Gemini API, Anthropic, OpenAI, local Ollama, or zero-LLM `heuristic` mode. |
| **Profile & Timezone** | Single configured profile + `America/Denver` | Stored per user in `users` (`display_name`, `avatar_url`, `timezone`) and rendered dynamically in the SPA. |

---

## 4. User Journeys

### Journey A — Join & Compete in 30 Seconds (Zero Local Install)
1. Visitor opens the hosted board and clicks **Sign in with GitHub**.
2. GitHub OAuth verifies `github_id`, `github_login`, `display_name`, and `avatar_url` using minimal `read:user` scope.
3. User confirms timezone and chooses whether to join the **Global Builder League** (on by default) or enter an invite link (`/join/<code>`).
4. Backend enqueues an immediate GitHub GraphQL fetch for the user's 7-day public activity (`merged PRs`, `commit contributions`, `active days`) and recomputes their league standings.
5. Within seconds, the user sees their live rank against real builders (and optional reference cohorts), head-to-head duels, and exact `"N more merged PRs to reach #K"` climb targets—without installing anything locally.

### Journey B — Enable Private Task Tracking & Work XP (Local Collector)
1. From the **Overview** or **Settings -> Connect a machine** tab, the user runs:
   ```sh
   threadwatch login
   ```
2. The CLI starts an OAuth Device Flow (`POST /api/v1/auth/device/start`), prints a short code (`ABCD-1234`), and opens the browser approval page.
3. Once approved, the CLI receives a device-scoped token (`tw_dev_...`) stored with mode `0600` in `~/.config/threadwatch/credentials.json`.
4. The user picks a classifier backend (`heuristic` for zero-config instant start, `ollama` for offline local LLM, `antigravity`, or BYO API key) and runs `threadwatch up` (or installs the background service).
5. The collector reads local harness logs, strips secrets/URLs/emails locally, classifies tasks on-device, and pushes **only derived daily snapshots** over HTTPS. Raw chats never leave the machine.

### Journey C — Create an Invite-Only League / Team Room
1. Any signed-in user clicks **Create League**, sets a name (e.g., *"Weekend Shippers"* or *"Acme Engineering"*), visibility (`invite` or `public`), and toggles:
   - **Reference Cohort** (on/off, plus optional custom GitHub repos to benchmark the group against).
   - **Friendly Co-op Mode** (optional opt-in tab showing members' aggregate Work XP, level, and streak badges—always separated from the official GitHub standings).
2. The server generates a high-entropy invite code (stored hashed in `leagues.invite_code_hash`) and shareable `/join/<code>` link.
3. Members can switch between **Global League** and any joined **Room** from a league switcher at the top of the League tab.

### Journey D — Self-Host or Run 100% Local
- **Self-Hosted (Free Tier):** Clone this repo, run `wrangler d1 create threadwatch`, apply `deploy/schema.multiuser.sql`, create a GitHub OAuth App, set secrets (`GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `SESSION_SECRET`), and run `wrangler deploy`.
- **100% Local-Only:** Run the collector and `npm run dev` on `127.0.0.1:6195` with zero cloud account or external uploads.

---

## 5. Multi-Tenant Data Model

The full target DDL lives in [`deploy/schema.multiuser.sql`](../deploy/schema.multiuser.sql). Key tables and isolation boundaries:

- **Identity & Auth:** `users`, `sessions`, `device_tokens`
- **Private Per-User Workspace (strictly `WHERE user_id = :actor`):**
  - `user_days(user_id, day, updated_at, snapshot_hash, data_json)`
  - `user_device_pulses(user_id, device_id, day, updated_at, threads_json, health_json)`
  - `user_seen(user_id, review_id, seen_at)`
  - `user_journey(user_id, day, work_xp, league_bonus, level, streak, direct_streak)`
  - `user_impact_reviews(user_id, end_day, data_json, created_at)`
- **Shared Competitive Arena (public / league-scoped only):**
  - `leagues(id, slug, name, visibility, invite_code_hash, owner_user_id, scoring_mode, include_reference_cohort, reference_repos_json)`
  - `league_members(league_id, user_id, role, share_coop_stats, joined_at)`
  - `github_daily_stats(github_login, day, public_prs_merged, public_commits, fetched_at)`
  - `league_judgments(league_id, day, merges_weight, commits_weight, days_weight, why, model, created_at)`
  - `league_standings(league_id, day, computed_at, data_json)`

### Multi-Device Merge Rule (Replacing SSH Hub Sync)
When a user runs collectors on multiple machines (e.g., laptop + workstation):
1. Each machine publishes its local `threads[]` and adapter `health` to `POST /api/v1/publish/device` with its `device_id`.
2. The server upserts `user_device_pulses(user_id, device_id, day)` and merges all devices for `(user_id, day)`:
   - Same `thread.id` across devices merges `hosts` (set union), unions `asks` timestamps, takes the max `active`/`last` timestamp, and selects the latest classified `tasks`/`summary` by `classified_at`.
   - `sources[]` becomes the array of all active devices for that user.
3. Result: **zero SSH configuration**, works seamlessly across macOS, Linux, and Windows, and preserves the exact single-machine UX for solo-laptop users.

---

## 6. Fair Competition, Anti-Gaming & Scaling

### 6.1 Preventing Leaderboard Spoofing
1. **Verified Identity:** Every competitor row is keyed by `users.github_login` from GitHub OAuth—users cannot type arbitrary GitHub handles.
2. **Server-Side Verification:** Official standings read exclusively from `github_daily_stats`, populated by the server directly from GitHub's GraphQL API. Client collectors have **no write route** to league tables.
3. **Asymmetric Private Toggle Stays Private:** If a user opts in to compare their private GitHub activity ("Include my private GitHub"), those numbers are computed only for their own browser view, labeled asymmetric, never stored in shared league tables, and never grant League Bonus XP.
4. **Bot & Automation Guardrails:** Retain `peers.py`'s `__typename == "User"` check and bot username filter when selecting reference cohorts; flag anomalous bursts (e.g., >500 commits/day) transparently on the detail drawer without silently altering raw GitHub facts.
5. **Verified League Bonus XP:** `user_journey.league_bonus` (`10 × strictly_outranked_accounts` on the user's primary public league, daily high-water mark) is written by the server Cron job—never trusted from client uploads.

### 6.2 Scaling GitHub API Rate Limits
- **Deduplicated Handle Cache:** `github_daily_stats` caches counts per `(github_login, day)` globally across all leagues. A handle appearing in 50 rooms is fetched once per 30-minute window.
- **Batched GraphQL Queries:** Mirror `peers.py`'s aliased query pattern (`p0: user(login: ...) p1: user(login: ...)`) to fetch 5–10 builders per GraphQL call.
- **Linear Rate-Limit Scaling:**
  - *Small scale (<100 users):* One GitHub App installation token (5,000 GraphQL points/hr) refreshes 100 active users + 35 reference peers every 30 minutes using <10% of quota.
  - *Community scale (100–10,000+ users):* Refresh each active user using their own encrypted OAuth token (5,000 pts/hr per user!) or split refresh jobs across Cloudflare Queues so each Worker invocation handles a small batch well within CPU limits.
- **Shared Daily Judge:** One anonymized judge prompt per league per UTC day (input: sorted anonymous `[merges, commits, active_days]` rows; output: bounded integer weights `40–65 / 20–45 / 10–25` summing to 100 + plain-English explanation). Cost is negligible (~1 short LLM call/league/day), with deterministic fallback weights (`50 / 30 / 20`) if the judge endpoint errors.

---

## 7. API Surface

### Auth & Account
- `GET  /api/v1/auth/github/start` — Begin GitHub OAuth flow (CSRF `state` + PKCE).
- `GET  /api/v1/auth/github/callback` — Upsert `users`, mint `HttpOnly` session cookie.
- `POST /api/v1/auth/logout` — Revoke current session.
- `GET  /api/v1/me` — Return signed-in user's profile, timezone, connected devices, and joined leagues.
- `PATCH /api/v1/me` — Update display name, timezone, `public_profile`, `joined_global_league`.
- `POST /api/v1/auth/device/start` — Begin OAuth Device Flow for local CLI pairing.
- `POST /api/v1/auth/device/approve` — Authenticated browser confirms device code.
- `POST /api/v1/auth/device/poll` — CLI exchanges approved code for `tw_dev_...` token.
- `DELETE /api/v1/devices/:id` — Revoke a device token immediately.

### Private Workspace (`Authorization: Cookie` — strictly `user_id`-scoped)
- `GET  /api/v1/board?day=YYYY-MM-DD` — Fetch user's daily threads, projects, devices, XP/level, and work history archive.
- `POST /api/v1/board/review` — Mark/unmark a thread outcome reviewed (`user_seen`).
- `GET  /api/v1/board/impact` — Fetch user's latest 12-week impact snapshot.

### Collector Ingestion (`Authorization: Bearer tw_dev_...` — write-only, no read)
- `POST /api/v1/publish/device` — Upload derived daily device pulse + optional archive summary; returns SHA-256 readback header (`X-Threadwatch-SHA256`).

### Competitive Leagues & Rooms
- `GET  /api/v1/leagues` — List user's joined leagues + Global League summary.
- `POST /api/v1/leagues` — Create a new public or invite-only league/room.
- `POST /api/v1/leagues/join` — Join by `slug` (if public) or `invite_code` (if invite-only).
- `DELETE /api/v1/leagues/:id/leave` — Leave a league.
- `GET  /api/v1/leagues/:id/standings?day=YYYY-MM-DD&cohort=joined|all` — Return materialized standings, daily judge weights, and head-to-head comparison data (filterable by *Joined Builders Only* vs. *Joined + Reference Cohort*).
- `GET  /api/v1/u/:login` — Opt-in public builder card (404 unless `users.public_profile = 1`; exposes only public GitHub rank, level tier, streak badge, and public league medals).

---

## 8. Pluggable Local Collector & Classifier

To make Threadwatch effortless for any developer (not tied to one AI CLI or OS):

1. **Pluggable `Classifier` Providers** (`~/.config/threadwatch/config.json`):
   - `heuristic` — **Zero-LLM default**: extracts thread titles, timestamps, interaction counts, and coarse completion status purely from local harness events so new users get a working private board in 60 seconds with zero API keys.
   - `ollama` — Local models (`qwen2.5`, `llama3.3`, etc.) over `http://127.0.0.1:11434` for 100% offline structured task extraction.
   - `antigravity` — Antigravity CLI (`agy --model gemini-4-neon --effort xhigh`, current engine).
   - `gemini` / `openai` / `anthropic` — Direct BYO API keys using strict JSON schema structured outputs.
2. **Modular Harness Adapters (`sources.py`)**:
   - Shipped today: Codex, Antigravity, Claude Code, Cursor, T3, Grok.
   - Easy community adapter contract: `read(home, since_ts) -> Iterable[Event]` with automatic secret/URL/email redaction before SQLite persistence.
3. **Cross-Platform Packaging**:
   - Distribute CLI as `pipx install threadwatch` / `uvx threadwatch` with built-in `threadwatch login`, `threadwatch up`, `threadwatch status`, and OS daemon installers (`launchd` on macOS, `systemd --user` on Linux, Task Scheduler on Windows).

---

## 9. Phased Delivery Roadmap & Migration Plan

### Phase 0 — Clean Open-Source Foundation *(Completed in this repository)*
- Standalone Threadwatch codebase scrubbed of all personal data, private client lists, private portraits, and hardcoded host/account IDs.
- Configurable via `~/.config/threadwatch/config.json` and `THREADWATCH_*` environment variables.
- Standalone Cloudflare Worker + D1 build (`npm run build`), MIT license, passing JS + Python unit tests, and target multi-tenant D1 schema (`deploy/schema.multiuser.sql`).

### Phase 1 — Multi-Tenant Auth & Private Per-User Boards *(~1–2 weeks)*
- Deploy `schema.multiuser.sql` to D1.
- Implement GitHub OAuth login + `HttpOnly` session cookies + `/api/v1/me` settings UI (display name, timezone, avatar).
- Implement OAuth Device Flow + `device_tokens` + `POST /api/v1/publish/device` with server-side multi-device merging.
- Scope all board reads (`user_days`, `user_seen`, `user_journey`, `user_impact_reviews`) strictly to `session.user_id`.
- **Verification:** Two test accounts sign in concurrently, push distinct local task snapshots, and automated tests verify zero cross-tenant data leakage (`403`/`404` on cross-user access).

### Phase 2 — Shared Competitive Leagues & Invite Rooms *(~1–2 weeks)*
- Implement Cloudflare Cron Trigger for `github_daily_stats` (batched GraphQL refresh for joined users + reference cohorts).
- Implement shared daily anonymized judge (`league_judgments`) + deterministic `league_standings` materializer + server-computed `league_bonus`.
- Ship Global League, Create/Join Room UI (`/join/<code>`), League Switcher, *"Joined Players"* vs. *"All + Reference Cohort"* toggle, and real-player Head-to-Head Duels.
- **Verification:** End-to-end test with 3 real/mocked GitHub users across Global League and an invite-only room confirms identical daily weights, accurate pairwise tie-breaking, and tamper-proof rankings.

### Phase 3 — Pluggable Classifiers, CLI Installer & Co-op Badges *(~1–2 weeks)*
- Extract `Classifier` provider interface (`heuristic`, `ollama`, `gemini`, `openai`, `anthropic`, `antigravity`).
- Package CLI (`pyproject.toml`, `threadwatch login / up / status / service install`) for macOS, Linux, and Windows.
- Add optional trusted-room Co-op XP/streak view (explicitly opt-in & badged `Collector Telemetry`) and opt-in `/u/:login` public builder cards + embeddable SVG badges.

### Phase 4 — Self-Service 12-Week Impact Reviews
- Allow any signed-in user to trigger or upload a frozen 12-week cohort comparison (`user_impact_reviews`) directly from their dashboard and compare against their room's peers or curated OSS cohorts.

### Zero-Downtime Migration for Existing Personal Board
1. Keep any separate personal habit tracker completely separate and private on its own route/Worker.
2. When deploying multi-user Threadwatch, sign in with the founder's GitHub account first (`user_id = u_founder`).
3. Run a one-time idempotent migration script copying existing single-tenant D1 rows (`days`, `seen`, `impact_reviews`) and local SQLite `journey` + `past.json` history into `user_days`, `user_seen`, `user_journey`, and `user_impact_reviews` under `u_founder`.
4. Preserve 100% of existing cumulative XP, avatar level, and multi-year work streak while immediately opening the Global League and invite rooms to other builders.
