"""Daily records for the builder profile. Keep XP and league awards independent of filters."""

import json

import config
from chronicle import evidence
from ledger import ROOT


def work_points(threads):
    tasks = [a for t in threads for a in t["tasks"]]
    return (
        sum(len(t["asks"]) for t in threads)
        + 10 * sum(bool(t["done"]) for t in tasks)
        + 3 * sum(bool(s["done"]) for t in tasks for s in t["steps"])
    )


def profile(db, doc, root=None):
    root = root or ROOT
    day = doc["day"]
    score = work_points(doc["threads"])
    league_path = root / "league" / (day + ".json")
    entry = None
    if league_path.exists():
        try:
            data = json.loads(league_path.read_text())
            if data["dates"][-1] == day:
                entry = next(r for r in data["boards"]["public"] if r["key"] == "public")
                doc["league"] = data
        except (OSError, ValueError, StopIteration, TypeError, KeyError, IndexError):
            pass
    bonus = 10 * entry["beaten"] if entry else 0
    db.execute(
        """CREATE TABLE IF NOT EXISTS journey(day TEXT PRIMARY KEY, xp INTEGER, bonus INTEGER, level INTEGER)"""
    )
    db.execute(
        """INSERT INTO journey VALUES(?,?,?,1) ON CONFLICT(day) DO UPDATE SET xp=excluded.xp,
                  bonus=max(journey.bonus,excluded.bonus) WHERE journey.xp!=excluded.xp OR journey.bonus<excluded.bonus""",
        (day, score, bonus),
    )
    player = evidence(db, doc, root)
    record = db.execute("select max(level) from journey where day<=?", (day,)).fetchone()[0]
    level = max(record, 1 + player["xp"] // 1000)
    db.execute("update journey set level=? where day=? and level<?", (level, day, level))
    doc["player"] = dict(
        player,
        level=level,
        name=config.display_name(),
        login=config.owner_login(),
        avatar=config.avatar_url(),
    )
