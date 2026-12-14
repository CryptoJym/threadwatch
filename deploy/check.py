"""Compare daily counts to Neon completion receipts without printing message excerpts."""

from collections import Counter
from pathlib import Path
import json, sys
from contextlib import closing

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ledger import connect, daily, date, now


def audit(db):
    day = date()
    rows = daily(db, day)
    tasks = [a for t in rows for a in t["tasks"]]
    steps = [s for t in tasks for s in t["steps"]]
    failures = 0
    for t in rows:
        for a in t["tasks"]:
            for item in [a, *a["steps"]]:
                if not item["done"]:
                    continue
                evidence = db.execute(
                    "select 1 from events where uid=? and seq=? and day=? and ts=? and role in ('reply','progress')",
                    (t["id"], item["proof"], day, item["done"]),
                ).fetchone()
                if not evidence:
                    failures += 1
    hosts = {r["host"]: now() - r["ts"] for r in db.execute("select * from sources")}
    published = (
        db.execute(
            "select v.at, v.fingerprints from published p join verified_publications v using(day,hash) where day=?",
            (day,),
        ).fetchone()
        if db.execute("select 1 from sqlite_master where name='verified_publications'").fetchone()
        else None
    )
    counts = Counter(r["agent"] for r in rows)
    return dict(
        day=day,
        threads=len(rows),
        by_agent=counts,
        direct=sum(bool(t["asks"]) for t in rows),
        interactions=sum(len(t["asks"]) for t in rows),
        classified=sum(t["company"] != "Sorting" for t in rows),
        tasks_done=sum(bool(t["done"]) for t in tasks),
        subtasks_done=sum(bool(t["done"]) for t in steps),
        missing_evidence=failures,
        host_age_seconds=hosts,
        publish_age_seconds=now() - published[0] if published else None,
        verified_on_board=len(json.loads(published[1])) if published else 0,
        pending_updates=sum(t["pending"] for t in rows),
        history_queue=db.execute("select count(*) from jobs where day<?", (day,)).fetchone()[0],
    )


if __name__ == "__main__":
    with closing(connect()) as db:
        print(json.dumps(audit(db), indent=2))
