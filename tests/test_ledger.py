import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import ledger
import neon
import publish
import sources


class Ledger(unittest.TestCase):
    def setUp(self):
        sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        root = patch.object(ledger, "ROOT", Path(sandbox.name))
        root.start()
        self.addCleanup(root.stop)
        self.today = "2026-12-13"
        self.clock = ledger.start(self.today) + 36000
        t = patch.object(ledger, "now", side_effect=lambda: self.clock)
        t.start()
        self.addCleanup(t.stop)
        ledger.init()
        self.db = ledger.connect()
        self.addCleanup(self.db.close)

    def send(self, *roles, host="MacBook", shift=0):
        packet = dict(
            at=self.clock,
            health={"Codex": "ok"},
            pulses={},
            events=[
                dict(
                    uid="u",
                    id=sources.key(role, shift, n),
                    role=role,
                    ts=self.clock + n + shift,
                    body="PRIVATE VERBATIM TEXT",
                    agent="Codex",
                    title="Sample work",
                    link="",
                )
                for n, role in enumerate(roles)
            ],
        )
        return ledger.accept(packet, host)

    def plan(self, proof, step):
        return dict(
            title="Deliver work",
            company="Personal",
            project="House",
            personal=True,
            status="done",
            summary="One update.",
            tasks=[dict(name="Create plan", proof=proof, steps=[dict(name="Verify", proof=step)])],
        )

    def row(self):
        return ledger.daily(self.db, self.today)[0]

    def job(self):
        return self.db.execute("select * from jobs where uid='u'").fetchone()

    def test_dedup_after_replay_and_machine_mirror(self):
        self.assertEqual(self.send("ask", "progress", "reply"), 1)
        self.assertEqual(self.send("ask", "progress", "reply", host="Workstation"), 0)
        view = self.row()
        self.assertEqual(len(view["asks"]), 1)
        self.assertEqual(view["replies"], 1)
        self.assertEqual(len(self.db.execute("select * from jobs").fetchall()), 1)
        self.assertNotIn("PRIVATE VERBATIM TEXT", json.dumps(publish.snapshot(self.db, self.today)))

    def test_closed_work_requires_evidence_not_a_request(self):
        self.send("ask", "progress", "reply")
        p = neon.validate(self.db, self.job(), self.plan(3, 1))
        self.assertEqual(p["status"], "working")
        self.assertEqual(p["tasks"][0]["done"], 0)
        self.assertFalse(neon.validate(self.db, self.job(), self.plan(10454, 2))["tasks"][0]["done"])
        ledger.save(self.db, self.job(), neon.validate(self.db, self.job(), self.plan(3, 2)))
        self.assertEqual(self.row()["status"], "done")
        self.assertEqual(self.row()["tasks"][0]["steps"][0]["done"], self.clock + 1)
        self.assertFalse(self.row()["pending"])

    def test_new_ask_during_classification_stays_queued(self):
        self.send("ask", "reply")
        job = self.job()
        self.send("ask", shift=70)
        ledger.save(self.db, job, neon.validate(self.db, job, self.plan(2, 2)))
        self.assertEqual(self.job()["version"], 3)
        self.assertEqual(len(self.row()["asks"]), 2)
        self.assertTrue(self.row()["pending"])
        self.assertEqual(self.row()["status"], "active")

    def test_stopped_review_expires_on_new_activity(self):
        self.send("ask")
        self.clock += 2699
        self.assertEqual(self.row()["status"], "working")
        self.clock += 1
        self.assertEqual(self.row()["status"], "stopped")
        old = self.row()["review"]
        self.send("ask", shift=1)
        self.assertEqual(self.row()["status"], "active")
        self.send("blocked", shift=2)
        self.assertEqual(self.row()["status"], "stopped")
        self.assertNotEqual(old, self.row()["review"])

    def test_daily_split_and_overnight_work(self):
        self.send("ask", shift=-36001)
        self.send("reply")
        self.clock += 4
        self.assertEqual(len(ledger.ready(self.db)), 1)
        self.assertEqual(len(ledger.ready(self.db, history=True)), 1)
        self.assertEqual(self.row()["asks"], [])
        self.assertEqual(ledger.daily(self.db, "2026-12-12")[0]["asks"], [self.clock - 36005])
        from zoneinfo import ZoneInfo

        with patch.object(ledger, "TZ", ZoneInfo("America/Denver")):
            self.assertEqual(ledger.date(ledger.start("2026-03-09") - 1), "2026-03-08")
            self.assertEqual(ledger.start("2026-03-09") - ledger.start("2026-03-08"), 23 * 3600)

    def test_noninteractive_orphan_does_not_earn_credit(self):
        self.send("progress", "reply")
        self.assertEqual(ledger.daily(self.db, self.today), [])
        self.assertFalse(self.job())

    def test_error_retries_do_not_score_or_create_threads(self):
        self.send("ask", "blocked", "blocked", "blocked")
        self.assertEqual(len(self.row()["asks"]), 1)
        self.assertEqual(len(self.row()["tasks"]), 0)
        self.assertEqual(self.row()["status"], "stopped")
        self.assertEqual(self.row()["replies"], 0)

    def test_same_day_reclassification_never_drops_proven_done_tasks(self):
        self.send("ask", "progress", "reply")
        first_job = self.job()
        first_plan = dict(
            title="Ship dashboard",
            company="Acme",
            project="Board",
            personal=False,
            status="done",
            summary="Shipped two verified tasks.",
            tasks=[
                dict(name="Build API", proof=2, done=self.clock + 1, steps=[]),
                dict(name="Deploy live", proof=3, done=self.clock + 2, steps=[]),
            ],
        )
        ledger.save(self.db, first_job, first_plan)
        self.db.commit()
        self.assertEqual(sum(1 for t in self.row()["tasks"] if t["done"]), 2)

        # Follow-up ask arrives and Neon consolidates / reopens into 1 unfinished task -> proven done tasks stay monotonic!
        self.send("ask", shift=20)
        second_job = self.job()
        shrunk_plan = dict(
            first_plan,
            status="working",
            tasks=[dict(name="Build API", proof=0, done=0, steps=[dict(name="Follow-up polish", proof=0, done=0)])],
        )
        ledger.save(self.db, second_job, shrunk_plan)
        self.db.commit()
        done_tasks = [t for t in self.row()["tasks"] if t["done"]]
        self.assertEqual(len(done_tasks), 2)


class Sources(unittest.TestCase):
    def msg(self, kind, body):
        return sources.codex(
            dict(
                type="response_item",
                timestamp="2026-12-13T09:00:00Z",
                payload={
                    "type": "message",
                    "role": "user",
                    "content": [{"type": "input_text", "text": body}],
                    "internal_chat_message_metadata_passthrough": {"content_item_kinds": [kind]},
                },
            )
        )

    def test_scaffold_and_human_input(self):
        self.assertIsNone(self.msg("agents_md.instructions", "Do something."))
        self.assertEqual(self.msg("user.text", "Start now")[1:3], ("ask", "Start now"))
        form = '<send_user_message_question_reply>[{"question":"Which?","answer":"Blue"}]</send_user_message_question_reply>'
        self.assertIn("Blue", self.msg("user.text", form)[2])
        self.assertIsNone(self.msg("agent.notification", form))
        self.assertFalse(sources.claude({"isMeta": True, "type": "user"}))
        self.assertFalse(sources.claude({"type": "user", "toolUseResult": {"ok": True}}))
        self.assertTrue(sources.synthetic("Reply exactly: OK"))
        self.assertFalse(sources.synthetic("Build a project watcher"))

    def test_gravity_extracts_explicit_request(self):
        e = {
            "type": "USER_INPUT",
            "source": "USER_EXPLICIT",
            "step_index": 0,
            "created_at": "2026-12-12T16:01:00Z",
            "content": "<USER_REQUEST>Find a plan</USER_REQUEST><ADDITIONAL_METADATA>extra stuff</ADDITIONAL_METADATA>",
        }
        self.assertEqual(sources.gravity(e)[2], "Find a plan")
        self.assertIsNone(sources.gravity(dict(e, source="SYSTEM")))
        self.assertIsNone(sources.gravity(dict(e, type="GENERIC")))

    def test_redaction(self):
        s = sources.clean("hello a@company.org password=abcde https://example.org/private/key 123456")
        for forbidden in ["company.org", "abcde", "example.org", "123456"]:
            self.assertNotIn(forbidden, s)

    def test_partial_line_no_repeat_and_truncation(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "events.jsonl"

            def row(n):
                return json.dumps(dict(timestamp=ledger.now(), id=n)).encode() + b"\n"

            def parse(x):
                return x["timestamp"], "ask", "Answer", x["id"]

            c = sources.Collector(Path(d))
            c.collect()

            def tail():
                c.tail("Other", "sid", "Name", path, parse)
                return len(c.events)

            path.write_bytes(row(1) + row(2)[:10])
            self.assertEqual(tail(), 1)
            with path.open("ab") as f:
                f.write(row(2)[10:])
            self.assertEqual(tail(), 2)
            self.assertEqual(tail(), 2)
            path.write_bytes(row(3))
            self.assertEqual(tail(), 3)


if __name__ == "__main__":
    unittest.main()
