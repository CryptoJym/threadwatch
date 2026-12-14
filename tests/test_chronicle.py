from contextlib import closing
from datetime import date as Day
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
import sqlite3
from chronicle import build, run
from journey import profile
from ledger import date, prior
from peers import atomic
from evidence import genuine
from signals import meetings


class WorkHistory(TestCase):
    def test_open_day_gap_longest_and_dst(self):
        self.assertEqual(
            run(["2026-03-07", "2026-03-08", "2026-03-09"], Day(2026, 3, 10)), (3, 3, "2026-03-09")
        )
        self.assertEqual(
            run(["2026-03-07", "2026-03-08", "2026-03-09"], Day(2026, 3, 11)), (0, 3, "2026-03-09")
        )
        self.assertEqual(
            run(["2026-11-01", "2026-11-02", "2026-11-04"], Day(2026, 11, 4)), (1, 2, "2026-11-02")
        )

    def test_duplicate_sources_and_signup(self):
        with TemporaryDirectory() as f:
            p = Path(f)
            for side in ["codex", "secondary-codex"]:
                atomic(p / (side + ".json"), {"same": ["2025-12-18", "Codex"]})
            for side in ["git", "secondary-git"]:
                atomic(p / (side + ".json"), {"sha": ["2025-12-18", "local"]})
            atomic(p / "github/account.json", {"created": "2023-01-15T00:00:00Z"})
            atomic(p / "github/days-2023.json", {"days": {"2023-01-15": 1}})
            self.assertEqual(build(p), {"2025-12-18": {"Codex": 1, "local": 1}})

    def test_automation_and_real_input(self):
        for prompt in [
            "[GAS TOWN] status",
            "Polecat dispatched",
            "Agent Inbox wake",
            "Reply exactly: OK",
            "Run `gt hook` to check your assignment",
            "You are the Independent supervisor",
        ]:
            self.assertFalse(genuine(prompt))
        self.assertTrue(genuine("What did the report show?"))

    def test_meeting_activity_needed(self):
        values = meetings(
            [
                ["2026/12/01 23:20:00", "21m 1s", 0, 1],
                ["2026/12/01 23:10:00", "24m 1s", 1, 1],
                ["2026/12/02 09:00:00", "12s", 1, 1],
            ]
        )
        self.assertEqual(values, {"2026-12-02": 1})

    def test_all_signals_no_double_credit(self):
        with TemporaryDirectory() as f, closing(sqlite3.connect(":memory:")) as db:
            root = Path(f)
            atomic(
                root / "past.json",
                {
                    "days": {
                        prior(5): {"edits": 2, "merged": 2},
                        prior(4): {"ChatGPT": 2, "steps": 2},
                        prior(3): {"github": 1, "commits": 1, "local": 1},
                        prior(2): {"sent": 1, "texts": 1},
                        prior(1): {"meet": 1},
                        date(): {"Codex": 99, "steps": 88},
                    }
                },
            )
            atomic(root / "activity.json", {"days": {prior(2): {"sent": 1}, date(): {"sent": 2}}})
            doc = dict(
                day=date(),
                threads=[
                    dict(agent="Codex", asks=[1], tasks=[dict(done=True, steps=[dict(done=True)])])
                ],
            )
            for _ in range(3):
                profile(db, doc, root)
            p = doc["player"]
            self.assertEqual(
                (p["streak"], p["longest"], p["directStreak"], p["activeDays"], p["corroborated"]),
                (5, 5, 3, 5, 1),
            )
            self.assertEqual((p["xp"], p["dayXP"], p["withoutCommits"]), (22, 14, 4))
            self.assertEqual(db.execute("select count(*) from journey").fetchone()[0], 1)
            self.assertNotIn("same", str(doc["archive"]))
            older = dict(day=prior(1), threads=[])
            profile(db, older, root)
            self.assertNotIn("archive", older)
            self.assertEqual(older["player"]["xp"], 8)
