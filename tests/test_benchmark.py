import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import patch

import audit_git
import benchmark
from audit_git import stamp
from benchmark import account, collect, prinfo
from impact_report import evidence_bucket, summarize
from release_evidence import summarize as delivered
from release_timing import timing, trace


def user(name):
    return {"__typename": "User", "login": name}


def record(author="me", merger="me", approval=None, when="2026-10-01T08:10:00Z", public=True):
    return prinfo(
        dict(
            author=user(author),
            mergedBy=user(merger),
            mergedAt="2026-10-01T08:20:00Z",
            createdAt="2026-10-01T08:00:00Z",
            repository={"id": "node-1", "visibility": "PUBLIC" if public else "PRIVATE"},
            reviews=dict(
                totalCount=1 if approval else 0,
                nodes=[{"author": user(approval), "submittedAt": when}] if approval else [],
            ),
        )
    )


class BenchmarkTests(unittest.TestCase):
    def test_actor_qualification_and_cutoff(self):
        self.assertEqual(account(user("alex")), "alex")
        self.assertIsNone(account(dict(__typename="Bot", login="alex")))
        for row in [
            record(),
            record(approval="me"),
            record(merger="updater[bot]"),
            record(approval="someone", when="2026-10-01T09:00:00Z"),
        ]:
            self.assertFalse(row["other"])
        self.assertTrue(record(merger="other")["other"])
        self.assertTrue(record(approval="other")["other"])
        self.assertTrue(record(approval="other")["selfMerged"])
        self.assertNotIn("node-1", str(record()))

    def test_same_day_multiple_signals_and_visibility(self):
        pulls = [record(merger="sam", approval="sam"), record(), record(approval="new", public=False)]
        commits = [["2026-10-01", "node", 1, 2], ["2026-10-02", "node", 0, 5]]
        for public, count, active, n, outside in [(True, 2, 1, 2, 1), (False, 3, 2, 7, 2)]:
            s = summarize(pulls, commits, "2026-10-01", "2026-10-03", public, {"prs": count, "help": 1})
            self.assertEqual(
                [s[x] for x in ("pr", "days", "peak", "active", "commits", "outside", "outsideDays")],
                [count, 1, count, active, n, outside, 1],
            )
        with self.assertRaises(ValueError):
            summarize(pulls, commits, "2026-10-01", "2026-10-03", True, {"prs": 3, "help": 1})

    def test_cross_repository_deploys_and_subday_limit(self):
        def readq(q, fields, cursor, limit):
            count, offset = 1001, 0
            if "T00:00:00Z" in q:
                self.assertIn("T11:59:59Z", q)
                count = 700
            elif "T12:00:00Z" in q:
                self.assertIn("T23:59:59Z", q)
                count, offset = 301, 700
            return {
                "issueCount": count,
                "nodes": [{"id": str(x + 1)} for x in range(offset, count + offset)],
                "pageInfo": {"hasNextPage": False},
            }

        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(benchmark, "FOLDER", Path(tmp)),
            patch.object(benchmark, "prquery", readq),
        ):
            day = date(2026, 12, 10)
            self.assertEqual(len(collect("author:a", "mergedAt", day, day, lambda row: True)), 1001)

    def test_unknowns_are_not_local_only(self):
        refs = {"a": [1, 1, 0], "b": [1, 1, 1], "c": [1, 0, 1], "d": [0, 0, 1], "e": [0, 0, 0]}
        self.assertEqual(
            [evidence_bucket(k, {"a"}, refs) for k in "abcdef"],
            ["indexed", "trunk", "remote", "localBranch", "unresolved", "unresolved"],
        )
        from zoneinfo import ZoneInfo

        with patch.object(audit_git, "TZ", ZoneInfo("America/Denver")):
            self.assertEqual(stamp("2026-11-02T06:59:00Z"), "2026-11-01")

    def test_release_trace_baseline_repeats_merges_and_failure(self):
        baseline = {"created": "2026-09-19T23:58:00Z", "success": "2026-09-19T23:59:00Z", "sha": "base"}

        def deploy(sha, clock):
            return dict(
                created="2026-09-20T00:02:00Z", success=clock, sha=sha, owner=True, failed=not clock
            )

        rows = [
            baseline,
            deploy("b", None),
            deploy("m", "2026-09-20T00:04:00Z"),
            deploy("m", "2026-09-20T00:08:00Z"),
        ]
        from datetime import datetime

        start = int(datetime.fromisoformat("2026-09-20T00:00:00Z").timestamp())
        git = {
            "base": [start - 150, []],
            "a": [start, ["base"]],
            "b": [start + 10, ["a"]],
            "m": [start + 20, ["base", "b"]],
        }
        st = "2026-09-20"
        out = trace(git, rows, st, st)
        self.assertEqual(sorted(s for d, s, h in out), [230, 240])
        self.assertEqual(timing(out, rows, st, st)["medianSeconds"], 235)
        totals = delivered(rows, {"m"}, set(), st, st)
        self.assertEqual(
            [totals[k] for k in ("attempts", "success", "unique", "days", "ownerNoMerge", "failed")],
            [3, 2, 1, 1, 1, 1],
        )
        with self.assertRaises(ValueError):
            trace({}, rows, st, st)
        with self.assertRaises(ValueError):
            trace(git, rows[1:], st, st)
