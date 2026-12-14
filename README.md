# Threadwatch

**Local-first AI builder activity tracker, task board, XP progression, and verifiable GitHub competitive leaderboard.**

Threadwatch watches your local AI coding agents (Codex, Antigravity, Claude Code, Cursor, T3, Grok), summarizes daily threads into structured projects and proof-anchored task checklists, tracks your multi-source work streaks and XP levels, and ranks your shipping velocity in a rolling 7-day **Builder League**.

> **Roadmap to Multi-User Competition:** Read [`docs/MULTIPLAYER_PLAN.md`](docs/MULTIPLAYER_PLAN.md) and [`deploy/schema.multiuser.sql`](deploy/schema.multiuser.sql) for the full architecture plan enabling anyone to join via GitHub OAuth, compete in Global & Invite-Only Leagues, and track their own tasks privately with tamper-proof rankings.

---

## Key Features

- **Overview & Daily XP:** Live 15-minute interaction cadence chart, active thread stream, and daily XP (`+1` interaction, `+10` completed task, `+3` completed subtask, plus `+10` league bonus per strictly outranked public opponent). Every `1,000` cumulative XP unlocks a permanent level (`Founder -> Pilot -> Captain -> Commander`).
- **Proof-Anchored Task Tracking:** Local classifier extracts concise thread titles, projects, and task/subtask checklists. A task or subtask can only close when backed by an actual reply or progress event timestamp from that day.
- **Review Queue:** Surfaces finished work, errors, blockers, and threads quiet for 45+ minutes (carrying over unreviewed outcomes from the prior two days).
- **Builder League:** Compares 7-day rolling GitHub activity (`merged PRs`, `commit contributions`, `active days`) against leading open-source builders using an anonymized daily weight judge (`40–65%` merges, `20–45%` commits, `10–25%` active days) and deterministic pairwise percentile scoring. Includes head-to-head duels and a next-rank climb calculator.
- **Work History & Streaks:** SPACE-inspired calendar separating activity, direct work, multi-source corroboration, and game score, with CSV export.
- **12-Week Impact Comparison (`/threads/impact/`):** Frozen 12-week cohort audit separating public PRs, external reviews/approvals, private commits, local Git digests, and optional production deployment lead times.
- **Privacy-First by Construction:** Raw conversation transcripts, URLs, emails, and secrets are redacted locally and **never** uploaded to Cloudflare.

---

## Architecture Overview

```text
Local Machine(s)                          Cloudflare Edge (Standalone)
────────────────                          ────────────────────────────
AI Agent Logs                             deploy/sync.mjs (HMAC-SHA256 write-only)
  └─► sources.py (read-only tail)               │
        └─► ledger.py (local SQLite)            ▼
              ├─► neon.py (local classifier)  Cloudflare D1 (deploy/schema.sql)
              ├─► league.py + peers.py          │
              └─► publish.py ───────────────────┘
                    (derived JSON only)         ▼
                                          deploy/worker.mjs + web/* SPA
```

---

## Quick Start (Self-Host or Local Dev)

### Requirements
- **Node.js 20+**
- **Python 3.11+** (standard library only for the core collector and ledger)
- **GitHub CLI (`gh`)** signed in (`gh auth login`) for Builder League refreshes
- **Cloudflare Wrangler** (optional, for local D1 preview or Cloudflare deployment)

### 1. Install & Verify

```sh
git clone https://github.com/CryptoJym/threadwatch.git
cd threadwatch
npm ci
npm test
npm run build
```

### 2. Configure Your Profile

Copy `config.example.json` to `~/.config/threadwatch/config.json` and customize your GitHub handle, display name, timezone, and optional organization names:

```sh
mkdir -p ~/.config/threadwatch
cp config.example.json ~/.config/threadwatch/config.json
```

All settings can also be supplied via `THREADWATCH_*` environment variables (see [`config.py`](config.py)).

### 3. Run Locally

Run one collection pass into your local SQLite ledger (`~/.local/share/threadwatch/local.sqlite`):

```sh
python3 sync.py local --once
python3 deploy/check.py
```

Run a Builder League refresh (uses your authenticated `gh` CLI):

```sh
python3 league.py --once
```

Preview the built dashboard immediately with synthetic fixture data (zero Cloudflare account or Wrangler required) on `http://127.0.0.1:6195/threads/`:

```sh
npm run preview
```

Or run against a local Wrangler D1 replica:

```sh
npx wrangler@latest d1 execute threadwatch --config dist/local.jsonc --local --file=deploy/schema.sql
npm run dev
```

### 4. Deploy to Cloudflare Workers + D1 (Single-Owner Mode)

> **Single-Tenant Notice:** The current standalone schema (`deploy/schema.sql`) is **strictly single-owner**. `deploy/worker.mjs` cryptographically verifies Cloudflare Access JWTs (`CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD`) and refuses empty allowlists or multiple emails in `ALLOWED_EMAILS` unless `ALLOW_SHARED_SINGLE_TENANT=1` is explicitly set. For multi-user deployments with isolated per-user boards, see [`docs/MULTIPLAYER_PLAN.md`](docs/MULTIPLAYER_PLAN.md) and [`deploy/schema.multiuser.sql`](deploy/schema.multiuser.sql).

1. Copy `deploy/wrangler.example.jsonc` to `deploy/wrangler.jsonc` and `deploy/wrangler.sync.example.jsonc` to `deploy/wrangler.sync.jsonc`. Fill in your Cloudflare account ID, D1 ID, custom domain behind Cloudflare Access, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, and your single email in `ALLOWED_EMAILS`.
2. Create a D1 database (`npx wrangler@latest d1 create threadwatch`) and apply the schema:
   ```sh
   npx wrangler@latest d1 execute threadwatch --config deploy/wrangler.jsonc --remote --file=deploy/schema.sql
   ```
3. Set a random HMAC signing secret (`SYNC_KEY`) on the sync Worker and save the same secret to `~/.local/share/threadwatch/key` (`chmod 600`).
4. Build with your local Wrangler config explicitly (`npm run build` always uses the sanitized example config by default so local IDs never leak into `dist/`) and deploy both Workers:
   ```sh
   node deploy/build.mjs --config deploy/wrangler.jsonc
   npx wrangler@latest deploy --config dist/wrangler.jsonc
   npx wrangler@latest deploy --config deploy/wrangler.sync.jsonc
   ```
5. Start the background collector and publisher daemons (macOS helper in `deploy/service.py`, or run `sync.py`, `neon.py`, `league.py`, `publish.py` under your preferred supervisor).

---

## Project Layout

| Path | Role |
| :--- | :--- |
| [`docs/MULTIPLAYER_PLAN.md`](docs/MULTIPLAYER_PLAN.md) | Full multi-user, GitHub OAuth, private-room, anti-gaming, and scaling architecture plan |
| [`deploy/schema.multiuser.sql`](deploy/schema.multiuser.sql) | Target multi-tenant D1 SQL schema |
| [`config.py`](config.py) / [`config.example.json`](config.example.json) | Portable env/file configuration loader |
| [`sources.py`](sources.py) | Read-only local collectors for Codex, Antigravity, Claude Code, Cursor, T3, and Grok + secret redaction |
| [`ledger.py`](ledger.py) | Local SQLite event store, job queue, and daily projection builder |
| [`neon.py`](neon.py) | Local AI thread classifier with proof-anchored completion validation |
| [`peers.py`](peers.py) / [`league.py`](league.py) | Rolling 7-day GitHub cohort collection, anonymized daily judge, and pairwise percentile ranking |
| [`journey.py`](journey.py) / [`chronicle.py`](chronicle.py) | Cumulative XP, league bonus high-water marks, permanent avatar levels, and work history streaks |
| [`benchmark.py`](benchmark.py) / [`impact_report.py`](impact_report.py) | Frozen 12-week cohort audit and CSV/HTML report generator |
| [`web/`](web/) | React 19 SPA (Overview, Projects, Review, Builder League, Work History, Impact Comparison) |
| [`deploy/`](deploy/) | Standalone Cloudflare Worker, HMAC sync receiver, esbuild bundler, D1 schemas, and health checks |
| [`tests/`](tests/) | Node.js and Python unit test suites |

---

## Privacy & License

- See [`SECURITY.md`](SECURITY.md) for the privacy boundary and vulnerability reporting.
- See [`CONTRIBUTING.md`](CONTRIBUTING.md) to help build the multi-user platform, new harness adapters, or classifier backends.
- Licensed under the [MIT License](LICENSE). Bundled fonts (Plus Jakarta Sans & IBM Plex Mono) carry their respective SIL Open Font License notices (`LICENSE-JAKARTA.txt`, `LICENSE-PLEX.txt`).
