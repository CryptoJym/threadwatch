# Threadwatch

**Local-first AI builder focus & efficiency tracker, long-standing Neon `xhigh` manager, proof-anchored task board, and verifiable multi-user competitive leaderboard.**

Threadwatch watches your local AI coding agents (Codex, Antigravity, Claude Code, Cursor, T3, Grok), organizes work into strategic buckets and multi-day project progression, surfaces verified daily improvements across projects, evaluates your **Efficiency**, **Work Quality**, and **Focus Alignment** with customizable personal self-metrics, and lets builders compete fairly in **Global** and **Invite-Only Builder Leagues** backed by server-verified GitHub data.

> **Multi-User Architecture Reference:** Read [`docs/MULTIPLAYER_PLAN.md`](docs/MULTIPLAYER_PLAN.md) and [`deploy/schema.multiuser.sql`](deploy/schema.multiuser.sql) for the full design behind per-user isolated boards, GitHub OAuth + CLI Device Flow, anti-gaming public leaderboards, and invite-only rooms.

---

## Key Features

- **Long-Standing Gemini 4 Neon (`xhigh`) Manager (`manager.py` + Focus Tab):** Persistent standing manager session across cycles that tracks:
  - **Ownership & Buckets:** What entity/company each thread belongs to and which strategic bucket it lands in (`Core Shipping`, `Revenue & Clients`, `Infrastructure & Leverage`, `Strategy & Research`, `Ops & Maintenance`, `Personal`, or your custom `focus_buckets`).
  - **Multi-Day Project Progression:** Persistent SQLite progression ledger (`advancing`, `shipped`, `blocked`, `stalled`, `maintaining`), momentum (`0–100`), trajectory notes, and open blockers.
  - **Proof-Anchored Daily Improvements:** Structured per-project improvements shipped each day (`feature`, `quality`, `reliability`, `speed`, `leverage`, `cleanup`, `strategy` + `high`/`medium`/`low` impact), strictly tied to real thread IDs from that day.
  - **Customizable Personal Self-Metrics:** Measure yourself on what matters most to *you*—blend **Work Quality**, **Focus Alignment**, **Efficiency**, **Daily Improvements**, **Task Completion**, **GitHub Velocity**, and **Streak Consistency** interactively in the **Focus** tab (`Customize my metrics`) or via `self_metrics` in `config.json`. Includes an instant zero-LLM deterministic baseline fallback (`python3 manager.py --baseline`).
- **Overview & Daily XP:** Live 15-minute interaction cadence chart, active thread stream, Neon Manager summary strip, and daily XP (`+1` interaction, `+10` completed task, `+3` completed subtask, plus server-verified `+10` league bonus per strictly outranked public opponent). Every `1,000` cumulative XP unlocks a permanent level (`Founder -> Pilot -> Captain -> Commander`).
- **Proof-Anchored Task Tracking & Review Queue:** Local classifier extracts concise thread titles, projects, and task/subtask checklists backed by real event timestamps, while surfacing finished work, errors, blockers, and quiet threads (`45m+`) for quick review.
- **Multi-User Competitive Builder Leagues (`/api/v1/*` + League Tab):**
  - **Two-Track Isolation:** Private threads, tasks, buckets, and manager scorecards live in strictly `user_id`-scoped tables—never visible to other participants.
  - **Server-Verified Public Rankings:** Official Global and Room standings pull 7-day public GitHub activity (`merged PRs`, `commit contributions`, `active days`) server-side via GitHub GraphQL with an anonymized daily weight judge (`40–65%` merges, `20–45%` commits, `10–25%` active days) and deterministic pairwise percentile scoring.
  - **Global + Invite-Only Rooms:** Create public or invite-only rooms (cryptographic one-time invite codes, owner rotation, uniform `404` non-member guard) with optional opt-in aggregate Co-op XP & streak overlays inside private rooms only.
  - **Zero-Secret CLI Device Flow:** Pair laptops/workstations with write-only revocable Bearer tokens (`POST /api/v1/auth/device/start -> approve -> poll`) and safe concurrent multi-device CAS merging (`POST /api/v1/publish/device`).
- **Work History & 12-Week Impact Comparison (`/threads/impact/`):** SPACE-inspired calendar with CSV export plus a frozen 12-week cohort audit separating public PRs, external reviews, private commits, local Git digests, and optional production release lead times.
- **Privacy-First by Construction:** Raw conversation transcripts, URLs, emails, and secrets are redacted locally and **never** uploaded to Cloudflare.

---

## Architecture Overview

```text
Local Machine(s)                          Cloudflare Edge (Standalone / Multi-User)
────────────────                          ─────────────────────────────────────────
AI Agent Logs                             /api/v1/publish/device (Bearer device token)
  └─► sources.py (read-only tail)           or deploy/sync.mjs (HMAC-SHA256 single-owner)
        └─► ledger.py (local SQLite)              │
              ├─► neon.py (thread classifier)     ▼
              ├─► manager.py (standing xhigh) Cloudflare D1 (schema.multiuser.sql / schema.sql)
              ├─► league.py + peers.py            ├─► deploy/league-engine.mjs (GitHub GraphQL cron)
              └─► publish.py ─────────────────────┤
                    (derived JSON only)           ▼
                                          deploy/worker.mjs + deploy/api-v1.mjs + web/* SPA
```

---

## Quick Start (Self-Host or Local Dev)

### Requirements
- **Node.js 22+** (uses built-in `node:sqlite` for multi-user tests & zero-Cloudflare local preview)
- **Python 3.11+** (standard library only for the core collector, ledger, and manager)
- **GitHub CLI (`gh`)** signed in (`gh auth login`) for local Builder League refreshes
- **Cloudflare Wrangler** (optional, for Cloudflare Workers + D1 deployment)

### 1. Install & Verify

```sh
git clone https://github.com/CryptoJym/threadwatch.git
cd threadwatch
npm ci
npm test
npm run build
```

### 2. Configure Your Profile, Buckets & Self-Metrics

Copy `config.example.json` to `~/.config/threadwatch/config.json` and customize your handle, timezone, companies, `focus_buckets`, `priority_projects`, and `self_metrics`:

```sh
mkdir -p ~/.config/threadwatch
cp config.example.json ~/.config/threadwatch/config.json
```

All settings can also be supplied via `THREADWATCH_*` environment variables (see [`config.py`](config.py)).

### 3. Run Locally

Collect local agent threads and run a personal efficiency/progression review:

```sh
python3 sync.py local --once
python3 manager.py --baseline     # instant zero-LLM baseline review
python3 manager.py --once         # long-standing Gemini 4 Neon (xhigh) manager cycle
python3 deploy/check.py
```

Preview the full multi-user & Focus dashboard locally with synthetic participants (`Aria Lin` & `Devon Park`, isolated boards, invite room, and Neon Manager scorecards—zero Cloudflare account required) at `http://127.0.0.1:6195/threads/`:

```sh
npm run preview
```

### 4. Deploy to Cloudflare Workers + D1

#### Multi-User Competitive Mode (`MULTIUSER=1`)
1. Copy `deploy/wrangler.example.jsonc` to `deploy/wrangler.jsonc`, create a D1 database (`npx wrangler@latest d1 create threadwatch`), and apply [`deploy/schema.multiuser.sql`](deploy/schema.multiuser.sql).
2. Configure GitHub OAuth app credentials (`GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, scope `read:user` only), `SESSION_SECRET`, `INVITE_PEPPER`, optional `GITHUB_GRAPHQL_TOKEN`, and set `MULTIUSER = "1"`.
3. Build with your Wrangler config and deploy:
   ```sh
   node deploy/build.mjs --config deploy/wrangler.jsonc
   npx wrangler@latest deploy --config dist/wrangler.jsonc
   ```
4. Users sign in with GitHub, pair their local collector via OAuth Device Flow (`publish_endpoint: https://<your-host>/api/v1/publish/device`), and compete in Global & Invite-Only Leagues while keeping all tasks and Focus scorecards strictly private.

#### Single-Owner Mode (Cloudflare Access)
- Keep `MULTIUSER` unset, apply [`deploy/schema.sql`](deploy/schema.sql), and configure `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, and your single email in `ALLOWED_EMAILS`. `deploy/worker.mjs` cryptographically verifies Cloudflare Access RS256 JWTs and fails closed on empty or multi-email allowlists unless `ALLOW_SHARED_SINGLE_TENANT=1` is explicitly set.
- macOS background services can be installed via `python3 deploy/service.py start local neon manager league publish`.

---

## Project Layout

| Path | Role |
| :--- | :--- |
| [`docs/MULTIPLAYER_PLAN.md`](docs/MULTIPLAYER_PLAN.md) | Multi-user, GitHub OAuth, invite-room, anti-gaming, and scaling architecture |
| [`deploy/schema.multiuser.sql`](deploy/schema.multiuser.sql) | Multi-tenant D1 SQL schema with composite FK isolation & league constraints |
| [`config.py`](config.py) / [`config.example.json`](config.example.json) | Portable config loader for profile, `focus_buckets`, `priority_projects`, and `self_metrics` |
| [`sources.py`](sources.py) | Read-only local collectors for Codex, Antigravity, Claude Code, Cursor, T3, and Grok + redaction |
| [`ledger.py`](ledger.py) | Local SQLite event store, job queue, and durable manager memory tables |
| [`neon.py`](neon.py) | Local AI thread classifier with proof-anchored completion validation |
| [`manager.py`](manager.py) | Long-standing Gemini 4 Neon (`xhigh`) Manager daemon: buckets, project progression, daily improvements, and efficiency/quality/focus scorecards |
| [`peers.py`](peers.py) / [`league.py`](league.py) | Rolling 7-day GitHub cohort collection, anonymized daily judge, and pairwise percentile ranking |
| [`deploy/api-v1.mjs`](deploy/api-v1.mjs) / [`deploy/league-engine.mjs`](deploy/league-engine.mjs) | Multi-tenant `/api/v1/*` API, GitHub OAuth + PKCE, OAuth Device Flow, CAS multi-device publish, invite rooms, and server-side GraphQL league engine |
| [`web/`](web/) | React 19 SPA (Overview, Focus & Efficiency, Projects, Review, Builder League, Work History, Impact Comparison) |
| [`deploy/`](deploy/) | Cloudflare Worker, HMAC sync receiver, esbuild bundler, D1 schemas, local preview, and LaunchAgent helper |
| [`tests/`](tests/) | Node.js (dashboard + multi-user isolation) and Python (ledger, league, manager) unit test suites |

---

## Privacy & License

- See [`SECURITY.md`](SECURITY.md) for the privacy boundary and vulnerability reporting.
- See [`CONTRIBUTING.md`](CONTRIBUTING.md) to contribute new adapters, scoring metrics, or multi-user improvements.
- Licensed under the [MIT License](LICENSE). Bundled fonts (Plus Jakarta Sans & IBM Plex Mono) carry their respective SIL Open Font License notices (`LICENSE-JAKARTA.txt`, `LICENSE-PLEX.txt`).
