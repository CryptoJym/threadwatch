"""An anonymized Neon judge sets the daily mix. Deterministic scoring handles order and ties."""

from datetime import date as Date
import json, os, time, sys
from ledger import ROOT, now, date, dump
import neon
import peers

FACTORS = ("merges", "commits", "days")
BRIEF = """Threadwatch manager. Judge a private daily shipping competition. Only return a one-element JSON array. No tools or actions. No prose outside JSON. You see anonymous seven-date GitHub activity from leading contributors in public AI coding projects. Each row contains [total authored pull requests merged, total GitHub commit contributions, number of dates with either]. The final date can still be in progress. Decide how much each of these three measures should count today, based on the distribution and its outliers. Every measure is scored by percentile within this group. Use the same weights for everyone. Merges give strong evidence of an accepted change. Commits represent direct shipping too, but can be split into very small chunks. Value repeated delivery across days. Choose integer percent weights summing to 100. Give merges 40 to 65, commits 20 to 45, and days 10 to 25. Include a brief two-sentence explanation under 210 characters in plain English. Mention one true pattern in the numbers and why you chose the mix. No invented facts, standings, identities or claims about quality. Return exactly [{"merges":50,"commits":30,"days":20,"why":"Your reasoning here."}] with your own choices. Anonymous rows follow. """


def metrics(record):
    m, c = record["merges"], record["commits"]
    if len(m) != 7 or len(c) != 7 or any(type(n) != int or n < 0 for n in [*m, *c]):
        raise ValueError("Seven GitHub days required")
    return [sum(m), sum(c), sum(bool(a or b) for a, b in zip(m, c))]


def weights(value):
    result = [value[k] for k in FACTORS]
    if (
        not all(
            type(v) == int and lo <= v <= hi
            for v, (lo, hi) in zip(result, [(40, 65), (20, 45), (10, 25)])
        )
        or sum(result) != 100
    ):
        raise ValueError("Invalid weight mix")
    if not isinstance(value.get("why"), str) or not value["why"].strip():
        raise ValueError("Missing reason")
    return result


def judge(data):
    stamp = data["dates"][-1]
    path = ROOT / "mix.json"
    if path.exists():
        saved = json.loads(path.read_text())
        if saved["day"] == stamp:
            weights(saved)
            return saved
    records = sorted(
        metrics(row) for name, row in data["rows"].items() if name not in ("public", "full")
    )
    value = neon.ask_array(BRIEF + dump(records))[0]
    factors = weights(value)
    choice = dict(
        zip(FACTORS, factors),
        why=neon.clean(value["why"], 300),
        day=stamp,
        at=now(),
        model=neon.MODEL,
        effort=neon.EFFORT,
    )
    peers.atomic(path, choice)
    return choice


def order(records, mix, scope):
    keys = [scope] + [key for key in records if key not in ("full", "public")]
    scores = {k: metrics(records[k]) for k in keys}
    n = len(keys) - 1
    if n < 1:
        raise ValueError("No peer data")
    results = []
    for k, values in scores.items():
        # Twice the number of wins. Each tied head-to-head result counts half.
        wins = [
            sum((2 if x > other[i] else int(x == other[i])) for key, other in scores.items() if key != k)
            for i, x in enumerate(values)
        ]
        units = sum(w * v for w, v in zip(mix, wins)) if any(values) else 0
        results.append(dict(key=k, points=round(units / (2 * n), 1), wins=wins, units=units))
    results.sort(key=lambda v: (-v["units"], v["key"].lower()))
    for row in results:
        row["rank"] = 1 + sum(a["units"] > row["units"] for a in results)
        row["beaten"] = sum(a["units"] < row["units"] for a in results)
    for row in results:
        row.pop("units")
    return results


def standings(data, choice):
    mix = weights(choice)
    return dict(data, judge=choice, boards={k: order(data["rows"], mix, k) for k in ("full", "public")})


def run():
    data = peers.collect(Date.fromisoformat(date()))
    choice = judge(data)
    report = standings(data, choice)
    peers.atomic(ROOT / "league" / (choice["day"] + ".json"), report)
    print("ranked", choice["day"], len(data["rows"]) - 2, "peers", now(), flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    while True:
        try:
            run()
        except Exception as exc:
            print("Ranking refresh", type(exc).__name__, now(), flush=True)
            if "--once" in sys.argv:
                raise
            time.sleep(300)
        else:
            if "--once" in sys.argv:
                break
            time.sleep(1800)
