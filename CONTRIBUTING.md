# Contributing to Threadwatch

Contributions are welcome! Threadwatch is transitioning from a single-user local-first tracker and leaderboard into an open, multi-user competitive builder board (see [`docs/MULTIPLAYER_PLAN.md`](docs/MULTIPLAYER_PLAN.md)).

## Development Setup

```sh
npm ci
npm test
npm run build
```

Requirements:
- Node.js 20+
- Python 3.11+ (stdlib only for the core collector and ledger)
- Optional: GitHub CLI (`gh`) for live Builder League refreshes
- Optional: Wrangler (`npx wrangler`) for local Cloudflare Worker + D1 testing

## High-Impact Areas to Contribute

1. **Multi-user backend & GitHub OAuth** — Implementing the multi-tenant D1 schema (`deploy/schema.multiuser.sql`), per-user device tokens, and invite-only leagues from `docs/MULTIPLAYER_PLAN.md`.
2. **Pluggable classifiers** — Adding adapters alongside Antigravity CLI (`neon.py`) for Gemini API, Anthropic, OpenAI, Ollama, and zero-LLM heuristic classification.
3. **Agent harness collectors** — Adding read-only local history readers in `sources.py` (e.g., OpenCode, Windsurf, Aider, Goose, Cline).
4. **Cross-platform background runners** — Packaging Linux `systemd` units and Windows Task Scheduler / tray runners alongside macOS LaunchAgents.

## Guidelines

- Keep the local-first privacy boundary intact: raw conversation contents and secrets must never be uploaded to Cloudflare or exposed to other users.
- Keep dependencies minimal; Python modules should stay stdlib-only where practical.
- Add or update unit tests in `tests/` and verify `npm test` and `npm run build` pass before opening a pull request.
