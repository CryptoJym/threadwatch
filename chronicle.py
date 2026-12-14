"""Combine date-level evidence without crossing the thread ledger's live cutover."""

from collections import Counter, defaultdict
from datetime import date as Day
from functools import lru_cache
import json
import os

from ledger import date

AGENTS = ("Codex", "ChatGPT", "Claude", "Antigravity", "Cursor", "T3", "Grok")
EXTRA = ("starts", "sent", "texts", "meet", "edits", "github", "commits", "merged", "local")
FIELDS = (*AGENTS, *EXTRA, "asks", "tasks", "steps", "xp", "bonus", "active", "direct", "proof")


def read(path):
    return json.loads(path.read_text())


def build(root):
    # These files are local maps of native deduplication keys to [local day, source].
    byday = defaultdict(Counter)
    unique = {}
    for name in (
        "agents",
        "secondary-agents",
        "codex",
        "secondary-codex",
        "gpt",
        "cursor",
        "git",
        "git-fast",
        "secondary-git",
        "starts",
        "secondary-starts",
    ):
        f = root / (name + ".json")
        if f.exists():
            unique.update(read(f))
    for d, source in unique.values():
        byday[d]["steps" if source == "step" else source] += 1
    for d, counts in byday.items():
        # Missing logs leave only a start receipt. Never add it to the conversation count.
        counts["starts"] = max(0, counts["starts"] - counts["Codex"])
    for name, field in [
        ("texts", "texts"),
        ("secondary-texts", "texts"),
        ("work-texts", "texts"),
        ("meet", "meet"),
        ("edits", "edits"),
        ("sent", "sent"),
    ]:
        file = root / (name + ".json")
        if file.exists():
            for d, n in read(file).items():
                byday[d][field] = max(byday[d][field], n)
    for field, values in github(root / "github").items():
        for d, n in values.items():
            byday[d][field] = n
    return {
        d: {k: n for k, n in counts.items() if n > 0}
        for d, counts in sorted(byday.items())
        if any(counts.values())
    }


def github(folder):
    result = defaultdict(Counter)
    created_day = os.environ.get("THREADWATCH_GITHUB_CREATED_DATE", "").strip()
    meta = folder / "account.json"
    if not created_day and meta.exists():
        created_day = str(read(meta).get("created", ""))[:10]
    for field, name in [("github", "days"), ("commits", "commits"), ("merged", "merged")]:
        for file in sorted(folder.glob(name + "-*.json")):
            data = read(file)
            result[field].update(data.get("days", data))
    # GitHub records account creation as 1 contribution on the profile calendar.
    if created_day and result["github"].get(created_day) == 1 and not result["commits"].get(created_day):
        del result["github"][created_day]
    return result


def run(days, today):
    """A day remains open until local midnight. Unknown dates never fill a gap."""
    best = previous = None
    record = streak = 0
    for stamp in sorted(days):
        d = Day.fromisoformat(stamp)
        if d > today:
            continue
        streak = streak + 1 if previous and (d - previous).days == 1 else 1
        previous = d
        if streak >= record:
            record, best = streak, stamp
    if previous and (today - previous).days > 1:
        streak = 0
    return streak, record, best


@lru_cache(maxsize=8)
def loaded(path, mtime):
    return read(path)


def load(root, day):
    data = defaultdict(Counter)
    timestamps = {}
    for name in ("past", "github", "activity"):
        path = root / (name + ".json")
        if not path.exists():
            continue
        pack = loaded(path, path.stat().st_mtime_ns)
        timestamps.update(pack.get("sync", {}))
        for d, values in pack["days"].items():
            if d > day:
                continue
            for key, n in values.items():
                if key in FIELDS and isinstance(n, int) and n > 0:
                    data[d][key] = max(data[d][key], n)
    return data, timestamps


def metrics(threads):
    stats = Counter()
    for t in threads:
        agent = t.get("agent", "Codex").split(" · ")[0]
        if agent not in AGENTS:
            agent = "Codex"
        stats[agent] += len(t["asks"])
        for task in t["tasks"]:
            stats["tasks"] += int(bool(task["done"]))
            stats["steps"] += sum(bool(step["done"]) for step in task["steps"])
    return dict(stats)


def evidence(db, doc, root):
    day = doc["day"]
    today = Day.fromisoformat(day)
    db.execute("create table if not exists activity_breakdown(day text primary key,counts text)")
    db.execute(
        """insert into activity_breakdown values(?,?) on conflict(day) do update set
       counts=excluded.counts where activity_breakdown.counts!=excluded.counts""",
        (day, json.dumps(metrics(doc["threads"]), sort_keys=True)),
    )
    data, sync = load(root, day)
    first = db.execute("select min(day) from journey").fetchone()[0]
    for d, xp, bonus, raw in db.execute(
        "select day,xp,bonus,counts from journey left join activity_breakdown using(day) where day<=?",
        (day,),
    ):
        row = data[d]
        for field in (*AGENTS, "starts", "steps", "tasks"):
            row.pop(field, None)
        if raw:
            row.update(json.loads(raw))
        row["xp"] = xp
        row["bonus"] = bonus
    for d, row in data.items():
        row["asks"] = sum(row[k] for k in AGENTS)
        if "xp" not in row:
            row["xp"] = row["asks"] + 3 * row["steps"]
        # Commits and profile entries may represent the same change (one evidence family).
        direct = (row["asks"] or row["starts"], row["sent"] or row["texts"], row["meet"])
        output = row["github"] or row["commits"] or row["local"]
        row["direct"] = int(any(direct))
        row["proof"] = sum(bool(v) for v in (*direct, output))
        row["active"] = int(row["proof"] > 0)
    active = [d for d, row in data.items() if row["active"]]
    direct = [d for d, row in data.items() if row["direct"]]
    current, longest, end = run(active, today)
    direct_run, _, _ = run(direct, today)
    total = sum(r["xp"] for r in data.values())
    earned = sum(r["bonus"] for r in data.values())
    summary = dict(
        work=total,
        bonus=earned,
        xp=total + earned,
        dayBonus=data[day]["bonus"],
        dayXP=data[day]["xp"],
        first=min((d for d, r in data.items() if r["xp"]), default=day),
        streak=current,
        longest=longest,
        bestEnd=end,
        activeDays=len(active),
        directDays=len(direct),
        directStreak=direct_run,
        withoutCommits=sum(not (data[d]["commits"] or data[d]["local"]) for d in active),
        corroborated=sum(r["proof"] >= 2 for r in data.values()),
        last=max(active, default=None),
    )
    if day == date():
        doc["archive"] = dict(
            columns=FIELDS,
            rows=[[d, *(r[k] for k in FIELDS)] for d, r in sorted(data.items())],
            tracking=first,
            sync=sync,
        )
    return summary
