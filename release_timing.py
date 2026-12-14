"""Reconcile a service's production head commits with its local Git graph."""

from __future__ import annotations

import json
import math
import os
import statistics
import subprocess
import sys
from collections import Counter
from datetime import datetime

from sources import key


def graph(path):
    data = subprocess.check_output(
        ["git", "-C", str(path), "rev-list", "--all", "--timestamp", "--parents"],
        env={
            **os.environ,
            "GIT_NO_LAZY_FETCH": "1",
            "GIT_OPTIONAL_LOCKS": "0",
            "GIT_TERMINAL_PROMPT": "0",
        },
        timeout=80,
    ).decode()
    out = {}
    for line in data.splitlines():
        ts, head, *parents = line.split()
        out[key("git", head)] = [int(ts), [key("git", v) for v in parents]]
    return out


def trace(graph, rows, first, last):
    successful = sorted(
        (r["success"], r["sha"])
        for r in rows
        if r["success"] and r["sha"] and r["success"][:10] <= last and r["created"][:10] <= last
    )
    if not successful or successful[0][0][:10] >= first:
        raise ValueError("Need a successful baseline before the period")
    seen = set()
    changes = []
    gaps = []
    released = set()
    for stamp, head in successful:
        if head not in graph:
            gaps.append(stamp)
            continue
        ts = datetime.fromisoformat(stamp).timestamp()
        if stamp[:10] >= first:
            released.add(head)
        todo = [head]
        while todo:
            h = todo.pop()
            if h in seen:
                continue
            seen.add(h)
            if h not in graph:
                raise ValueError("Git graph incomplete")
            created, parents = graph[h]
            todo.extend(parents)
            if stamp[:10] < first or len(parents) > 1:
                continue
            if created > ts:
                raise ValueError("Negative change lead time")
            changes.append([stamp[:10], int(ts - created), h])
    if gaps:
        raise ValueError("Missing " + str(len(gaps)) + " production heads " + str(gaps[:4]))
    return changes


def timing(changes, rows, start, end):
    values = sorted(s for d, s, _ in changes if start <= d <= end)
    success = {}
    for row in sorted((r for r in rows if r["success"] and r["sha"]), key=lambda r: r["success"]):
        if start <= row["created"][:10] and row["success"][:10] <= end:
            success.setdefault(row["sha"], row["success"][:10])
    days = Counter(success.values())
    return dict(
        changes=len(values),
        medianSeconds=statistics.median(values) if values else None,
        p90Seconds=values[math.ceil(0.9 * len(values)) - 1] if values else None,
        withinDay=sum(d < 86400 for d in values),
        withinHour=sum(d < 3600 for d in values),
        multiDays=sum(n >= 2 for n in days.values()),
    )


if __name__ == "__main__":
    os.umask(0o077)
    if sys.argv[1] == "graph":
        print(json.dumps(graph(sys.argv[2]), separators=(",", ":")))
    else:
        from benchmark import FIRST, FOLDER, LAST, anon
        from peers import atomic
        from release_evidence import SITES
        from review_checks import SPANS

        rows = json.loads((FOLDER / "release-pages" / (anon(SITES[0][1]) + ".json")).read_text())
        g = json.loads((FOLDER / "graph.json").read_text())
        changes = trace(g, rows, str(FIRST), str(LAST))
        periods = [timing(changes, rows, str(a), str(b)) for a, b in SPANS]
        print("timings", periods)
        atomic(FOLDER / "timing.json", periods)
