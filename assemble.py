"""Assemble a small, inspectable calendar from local archive inputs. Input keys never leave disk."""

import os, sys, time, sqlite3
from pathlib import Path
from chronicle import build
from ledger import date, prior
from peers import atomic
from journey import profile


def assemble(root, cut):
    data = build(root)
    for d, row in data.items():
        if d >= cut:
            for k in (
                "Codex",
                "ChatGPT",
                "Claude",
                "Antigravity",
                "Cursor",
                "Grok",
                "T3",
                "steps",
                "starts",
            ):
                row.pop(k, None)
    atomic(root / "past.json", dict(days=data, sync={"rebuild": int(time.time())}))
    with sqlite3.connect(":memory:") as db:
        profile(db, dict(day=cut, threads=[]), root)
        doc = dict(day=date(), threads=[])
        profile(db, doc, root)
    arch = doc["archive"]
    print(doc["player"])
    rows = {d: dict(zip(arch["columns"], nums)) for d, *nums in arch["rows"]}
    for year in ["2024", "2025", "2026"]:
        days = [v for d, v in rows.items() if d.startswith(year)]
        print(
            year,
            {
                k: sum(v[k] for v in days)
                for k in ["asks", "steps", "github", "commits", "merged", "direct", "active", "xp"]
            },
        )
    for key in ["direct", "active"]:
        gaps = [prior(i) for i in range(8, 365) if not rows.get(prior(i), {}).get(key)]
        print(key, len(gaps), gaps[:14])


if __name__ == "__main__":
    os.umask(0o077)
    assemble(Path(sys.argv[1]), sys.argv[2])
