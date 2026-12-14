# Security & Privacy Policy

## Privacy Boundary (Core Invariant)

Threadwatch is designed around a strict local-first privacy boundary:

1. **Raw conversation transcripts never leave your machine.** Local collectors (`sources.py`) read harness logs on disk, strip secrets/tokens/URLs/emails, and write excerpts only to your local SQLite ledger (`~/.local/share/threadwatch/local.sqlite`, mode `0700`).
2. **Only derived daily projections are published.** Published snapshots contain short summaries, task/subtask checklists, timestamps, counts, and hashed IDs—never raw prompts, code diffs, private repository names, or secrets.
3. **Public leaderboard data is strictly separated from private work.** In multi-user mode (see [`docs/MULTIPLAYER_PLAN.md`](docs/MULTIPLAYER_PLAN.md)), official league standings are computed solely from server-verified public GitHub activity so private workspace data is never exposed and rankings cannot be spoofed by tampered clients.

## Reporting a Vulnerability

If you discover a security issue, privacy leak, or authentication bypass:

- Please open a GitHub Security Advisory on this repository rather than filing a public issue with exploit details.
- Include reproduction steps, affected files, and impact scope.
- Do not commit real credentials, tokens, personal data, or production Cloudflare IDs in pull requests.
