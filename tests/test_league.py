from contextlib import closing
from datetime import date
import sqlite3, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
from journey import profile
import peers, league


def stats(pulls, commits):
    return dict(merges=[0] * 6 + [pulls], commits=[0] * 6 + [commits])


def dataset():
    return dict(
        dates=peers.dates(date(2026, 12, 13)),
        rows=dict(public=stats(2, 2), full=stats(3, 90), p1=stats(2, 2), p2=stats(5, 1), p3=stats(0, 0)),
    )


mix = dict(merges=55, commits=30, days=15, why="Test")


class Ranking(unittest.TestCase):
    def test_tie_and_same_size_in_both_views(self):
        result = league.standings(dataset(), mix)["boards"]
        self.assertEqual([len(x) for x in result.values()], [4, 4])
        pub = {r["key"]: r for r in result["public"]}
        self.assertNotIn("full", pub)
        self.assertEqual(pub["public"]["rank"], pub["p1"]["rank"])
        self.assertEqual(pub["p3"]["points"], 0)
        self.assertEqual(pub["public"]["beaten"], 1)
        self.assertEqual(result["full"][0]["key"], "full")

    def test_model_mix_affects_order_and_invalid_mix_fails(self):
        rows = dataset()["rows"]
        a = league.order(rows, [55, 30, 15], "public")
        b = league.order(rows, [40, 45, 15], "public")
        self.assertNotEqual(a[0]["key"], b[0]["key"])
        with self.assertRaises(ValueError):
            league.weights(dict(mix, commits=29))
        with self.assertRaises(ValueError):
            league.weights(dict(mix, commits=80, merges=5))

    def test_public_excludes_private_repositories(self):
        def repo(vis, n):
            return dict(
                repository=dict(visibility=vis),
                contributions=dict(nodes=[dict(occurredAt="2026-12-13T16:00:00Z", commitCount=n)]),
            )

        mocked = dict(
            p0=dict(
                contributionsCollection=dict(
                    totalCommitContributions=22,
                    commitContributionsByRepository=[repo("PUBLIC", 2), repo("PRIVATE", 20)],
                )
            )
        )
        with patch.object(peers, "gql", return_value=mocked):
            pub, full = peers.commits(["a"], ["2026-12-13"])["a"]
        self.assertEqual((sum(pub.values()), sum(full.values())), (2, 22))

    def test_bots_ineligible(self):
        self.assertEqual(
            peers.select(
                [
                    None,
                    dict(login="copyberry", __typename="Bot"),
                    dict(login="worker-robot", __typename="User"),
                    dict(login="person", __typename="User"),
                ]
            ),
            [("person", 1)],
        )

    def test_replay_bonus_and_new_day(self):
        with tempfile.TemporaryDirectory() as d, closing(sqlite3.connect(":memory:")) as db:
            root = Path(d)
            report = league.standings(dataset(), mix)
            path = root / "league/2026-12-13.json"
            peers.atomic(path, report)
            doc = dict(
                day="2026-12-13", threads=[dict(tasks=[dict(done=1, steps=[dict(done=1)])], asks=[3])]
            )
            for _ in range(3):
                profile(db, doc, root)
            self.assertEqual(doc["player"]["xp"], 24)
            second = dict(day="2026-12-14", threads=[dict(tasks=[], asks=list(range(1000)))])
            profile(db, second, root)
            self.assertEqual(second["player"]["level"], 2)
            self.assertEqual(second["player"]["streak"], 2)
            self.assertNotIn("league", second)
            second["threads"] = []
            profile(db, second, root)
            self.assertEqual(second["player"]["level"], 2)
            self.assertEqual(second["player"]["bonus"], 10)
            profile(db, doc, root)
            self.assertEqual(doc["player"]["level"], 1)

    def test_neon_receives_no_handles(self):
        raw = dataset()
        with (
            tempfile.TemporaryDirectory() as d,
            patch.object(league, "ROOT", Path(d)),
            patch.object(league.neon, "ask_array", return_value=[mix]) as ask,
        ):
            first = league.judge(raw)
            self.assertEqual(first, league.judge(raw))
            self.assertEqual(ask.call_count, 1)
            self.assertNotIn('"p1"', ask.call_args[0][0])
            self.assertNotIn("90", ask.call_args[0][0])

    def test_private_search_is_idempotent(self):
        rows = dataset()["rows"]
        with patch.object(peers, "private_commits", return_value=4):
            for _ in range(2):
                peers.add_private(rows, dataset()["dates"])
        self.assertEqual(sum(rows["full"]["commits"]), 30)
        self.assertEqual(sum(rows["public"]["commits"]), 2)

    def test_private_search_retries_incomplete_results(self):
        from types import SimpleNamespace

        result = lambda value: SimpleNamespace(returncode=0, stdout=value)
        with (
            patch.object(peers, "OWNER", "builder"),
            patch.object(
                peers.subprocess, "run", side_effect=[result("[130,true]"), result("[142,false]")]
            ) as gh,
            patch.object(peers.time, "sleep"),
        ):
            self.assertEqual(peers.private_commits("2026-12-12"), 142)
            self.assertEqual(gh.call_count, 2)
