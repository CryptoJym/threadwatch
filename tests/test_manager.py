import hashlib
import hmac
import io
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

import config
import ledger
import manager
import neon
import publish
import sources


class _FakeHTTPResponse:
    def __init__(self, status=204, headers=None):
        self.status = status
        self.headers = headers or {}

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class ManagerEngineTests(unittest.TestCase):
    def setUp(self):
        sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        self.sandbox = Path(sandbox.name)

        self.cfg_dir = self.sandbox / "cfg"
        self.cfg_dir.mkdir(parents=True, exist_ok=True)
        self.cfg_path = self.cfg_dir / "config.json"
        self.cfg_path.write_text("{}", encoding="utf-8")

        self.env_patch = patch.dict(
            os.environ,
            {
                "THREADWATCH_CONFIG": str(self.cfg_path),
                "THREADWATCH_CREDENTIALS": str(self.cfg_dir / "credentials.json"),
                "THREADWATCH_DEVICE_TOKEN": "",
                "THREADWATCH_MANAGER_MODEL": "",
                "THREADWATCH_MANAGER_EFFORT": "",
                "THREADWATCH_CLASSIFIER_MODEL": "",
                "THREADWATCH_CLASSIFIER_EFFORT": "",
                "THREADWATCH_PRIORITY_PROJECTS": "",
                "THREADWATCH_AGY_BIN": str(self.sandbox / "missing-agy"),
            },
            clear=False,
        )
        self.env_patch.start()
        self.addCleanup(self.env_patch.stop)

        self.root_patch = patch.object(ledger, "ROOT", self.sandbox / "data")
        self.root_patch.start()
        self.addCleanup(self.root_patch.stop)

        self.pub_root_patch = patch.object(publish, "ROOT", self.sandbox / "data")
        self.pub_root_patch.start()
        self.addCleanup(self.pub_root_patch.stop)

        self.today = "2026-12-13"
        self.clock = ledger.start(self.today) + 36000
        self.now_patch = patch.object(ledger, "now", side_effect=lambda: self.clock)
        self.now_patch.start()
        self.addCleanup(self.now_patch.stop)

        self.pub_now_patch = patch.object(publish, "now", side_effect=lambda: self.clock)
        self.pub_now_patch.start()
        self.addCleanup(self.pub_now_patch.stop)

        ledger.init()
        self.db = ledger.connect()
        self.addCleanup(self.db.close)

    def write_config(self, obj: dict):
        self.cfg_path.write_text(json.dumps(obj), encoding="utf-8")

    def add_thread(
        self,
        uid: str,
        roles=("ask", "progress", "reply"),
        *,
        day: str | None = None,
        title: str = "Build billing engine",
        company: str = "Acme",
        project: str = "Billing",
        personal: bool = False,
        status: str = "done",
        summary: str = "Shipped retry guard and verified tests.",
        tasks: list[dict] | None = None,
        body: str = "PRIVATE VERBATIM TEXT sk-live-secret999999999999",
        shift: int = 0,
        classify: bool = True,
    ):
        target_day = day or self.today
        base_ts = ledger.start(target_day) + 36000 + shift
        packet = dict(
            at=base_ts,
            health={"Codex": "ok"},
            pulses={},
            events=[
                dict(
                    uid=uid,
                    id=sources.key(uid, target_day, role, shift, n),
                    role=role,
                    ts=base_ts + n,
                    body=body,
                    agent="Codex",
                    title=title,
                    link="",
                )
                for n, role in enumerate(roles)
            ],
        )
        ledger.accept(packet, "Workstation")
        if classify:
            job = self.db.execute(
                "select * from jobs where uid=? and day=?", (uid, target_day)
            ).fetchone()
            self.assertIsNotNone(job)
            seqs = [
                r["seq"]
                for r in self.db.execute(
                    "select seq, role from events where uid=? and day=? and role in ('progress','reply') order by seq",
                    (uid, target_day),
                )
            ]
            proof_seq = seqs[-1] if seqs else 0
            step_seq = seqs[0] if seqs else 0
            if tasks is None:
                tasks = [
                    dict(
                        name="Add idempotent billing retry",
                        proof=proof_seq,
                        steps=[dict(name="Run unit tests", proof=step_seq)],
                    )
                ]
            raw_plan = dict(
                title=title,
                company=company,
                project=project,
                personal=personal,
                status=status,
                summary=summary,
                tasks=tasks,
            )
            plan = neon.validate(self.db, job, raw_plan)
            with self.db:
                ledger.save(self.db, job, plan)

    def sample_briefing(self, uid: str, *, company="Acme", project="Billing", bucket="core_shipping"):
        return {
            "assignments": [
                {"uid": uid, "company": company, "project": project, "bucket_id": bucket}
            ],
            "projects": [
                {
                    "company": company,
                    "project": project,
                    "bucket_id": bucket,
                    "status": "advancing",
                    "momentum": 84,
                    "summary": "Core billing retries verified with tests.",
                    "blockers": [],
                    "trajectory": "Up from 70 to 84 after shipping retry tests.",
                }
            ],
            "improvements": [
                {
                    "company": company,
                    "project": project,
                    "bucket_id": bucket,
                    "title": "Added idempotent billing retry",
                    "detail": "Prevents duplicate charge writes on network retries.",
                    "category": "reliability",
                    "impact": "high",
                    "proof_uid": uid,
                }
            ],
            "scores": {"efficiency": 85, "quality": 90, "focus": 80, "composite": 1},
            "what_moved_needle": ["Shipped verified billing retry protection."],
            "friction_notes": [],
            "next_focus": ["Finish webhook replay verification."],
            "rationale": "Strong high-leverage execution with verified proof.",
            "state_summary": "Acme Billing advancing cleanly at momentum 84.",
        }

    # 1. Schema idempotency, existing compatibility, and portable config getters
    def test_schema_idempotent_and_config_getters(self):
        ledger.init()
        with self.db:
            ledger.ensure_manager_tables(self.db)
            ledger.ensure_manager_tables(self.db)

        tables = {
            r[0]
            for r in self.db.execute("select name from sqlite_master where type='table'")
        }
        for expected in (
            "sources",
            "topics",
            "events",
            "jobs",
            "plans",
            "receipts",
            "published",
            "manager_state",
            "buckets",
            "project_registry",
            "daily_improvements",
            "daily_scorecards",
        ):
            self.assertIn(expected, tables)

        # CHECK (id = 1) enforced on manager_state
        with self.assertRaises(sqlite3.IntegrityError):
            with self.db:
                self.db.execute(
                    "insert into manager_state(id, cycle_count) values(2, 1)"
                )

        # Existing publish.snapshot omits 'manager' when no manager run exists
        self.add_thread("t1")
        snap = publish.snapshot(self.db, self.today)
        self.assertNotIn("manager", snap)
        self.assertEqual(len(snap["threads"]), 1)

        # Default config getters
        buckets = config.focus_buckets()
        self.assertEqual(
            [b["id"] for b in buckets],
            [
                "core_shipping",
                "revenue_clients",
                "infra_leverage",
                "strategy_research",
                "ops_maintenance",
                "personal",
            ],
        )
        self.assertEqual(
            config.self_metric_weights(),
            {"quality": 30, "focus": 30, "efficiency": 25, "improvements": 15},
        )
        self.assertEqual(config.priority_projects(), [])
        self.assertEqual(config.manager_model(), "gemini-4-neon")
        self.assertEqual(config.manager_effort(), "xhigh")
        self.assertEqual(config.device_token(), "")

        # Config overrides + credentials.json fallback
        self.write_config(
            {
                "priority_projects": ["Billing", "Core Engine"],
                "self_metrics": {"quality": 50, "focus": 20, "tasks": 30},
                "focus_buckets": [
                    {
                        "id": "deep_build",
                        "name": "Deep Build",
                        "description": "Core engineering",
                        "high_leverage": True,
                        "target_share": 0.7,
                    },
                    {
                        "id": "admin",
                        "name": "Admin",
                        "description": "Routine chores",
                        "high_leverage": False,
                        "target_share": 0.3,
                    },
                ],
                "manager_model": "gemini-4-neon",
                "manager_effort": "xhigh",
            }
        )
        (self.cfg_dir / "credentials.json").write_text(
            json.dumps({"device_token": "tok_from_creds"}), encoding="utf-8"
        )
        self.assertEqual(config.priority_projects(), ["Billing", "Core Engine"])
        self.assertEqual(config.self_metric_weights(), {"quality": 50, "focus": 20, "tasks": 30})
        self.assertEqual([b["id"] for b in config.focus_buckets()], ["deep_build", "admin"])
        self.assertEqual(config.device_token(), "tok_from_creds")

        with patch.dict(os.environ, {"THREADWATCH_DEVICE_TOKEN": "tok_from_env"}):
            self.assertEqual(config.device_token(), "tok_from_env")

    # 2. Strict grounded validation, redaction, and deterministic composite recomputation
    def test_validate_briefing_rejects_hallucinations_and_invalid_values(self):
        self.add_thread("t_ok")
        self.add_thread(
            "t_err",
            roles=("ask", "blocked"),
            title="Broken run",
            status="stopped",
            summary="Command failed repeatedly.",
            tasks=[dict(name="Fix crash", proof=0, steps=[])],
            shift=20,
        )
        valid_ids = {b["id"] for b in config.focus_buckets()}

        # Hallucinated proof_uid rejected
        bad_proof = self.sample_briefing("t_ok")
        bad_proof["improvements"][0]["proof_uid"] = "nonexistent-uid"
        with self.assertRaises(ValueError):
            manager.validate_briefing(self.db, self.today, bad_proof, valid_ids)

        # Error-only thread with zero completions/replies rejected as improvement proof
        err_proof = self.sample_briefing("t_ok")
        err_proof["improvements"][0]["proof_uid"] = "t_err"
        with self.assertRaises(ValueError):
            manager.validate_briefing(self.db, self.today, err_proof, valid_ids)

        # Invalid bucket_id rejected (assignments, projects, improvements)
        bad_bucket = self.sample_briefing("t_ok")
        bad_bucket["assignments"][0]["bucket_id"] = "made_up_bucket"
        with self.assertRaises(ValueError):
            manager.validate_briefing(self.db, self.today, bad_bucket, valid_ids)

        bad_proj_bucket = self.sample_briefing("t_ok")
        bad_proj_bucket["projects"][0]["bucket_id"] = "made_up_bucket"
        with self.assertRaises(ValueError):
            manager.validate_briefing(self.db, self.today, bad_proj_bucket, valid_ids)

        bad_imp_bucket = self.sample_briefing("t_ok")
        bad_imp_bucket["improvements"][0]["bucket_id"] = "made_up_bucket"
        with self.assertRaises(ValueError):
            manager.validate_briefing(self.db, self.today, bad_imp_bucket, valid_ids)

        # Out-of-range scores and booleans rejected
        for bad_val in (-1, 101, True, "85", None):
            bad_score = self.sample_briefing("t_ok")
            bad_score["scores"]["quality"] = bad_val
            with self.assertRaises(ValueError):
                manager.validate_briefing(self.db, self.today, bad_score, valid_ids)

        bad_mom = self.sample_briefing("t_ok")
        bad_mom["projects"][0]["momentum"] = 120
        with self.assertRaises(ValueError):
            manager.validate_briefing(self.db, self.today, bad_mom, valid_ids)

        # Invalid status / category / impact rejected
        bad_status = self.sample_briefing("t_ok")
        bad_status["projects"][0]["status"] = "exploding"
        with self.assertRaises(ValueError):
            manager.validate_briefing(self.db, self.today, bad_status, valid_ids)

        bad_cat = self.sample_briefing("t_ok")
        bad_cat["improvements"][0]["category"] = "magic"
        with self.assertRaises(ValueError):
            manager.validate_briefing(self.db, self.today, bad_cat, valid_ids)

        bad_imp = self.sample_briefing("t_ok")
        bad_imp["improvements"][0]["impact"] = "mega"
        with self.assertRaises(ValueError):
            manager.validate_briefing(self.db, self.today, bad_imp, valid_ids)

    def test_validate_briefing_redacts_secrets_and_recomputes_composite(self):
        self.add_thread("t_ok")
        valid_ids = {b["id"] for b in config.focus_buckets()}

        brief = self.sample_briefing("t_ok")
        brief["improvements"][0]["detail"] = (
            "Rotated api_key=supersecret123 for alice@acme.org at https://internal.acme.test/admin 987654"
        )
        brief["rationale"] = "Shipped token=ghp_1234567890abcdef cleanly."
        brief["projects"][0]["blockers"] = ["Waiting on bob@vendor.io password=letmein"]
        brief["scores"] = {"efficiency": 80, "quality": 90, "focus": 70, "composite": 99}

        # Default weights: quality=30, focus=30, efficiency=25, improvements=15
        # 1 high-impact improvement -> improvements_score = 35
        # composite = round((90*30 + 70*30 + 80*25 + 35*15) / 100) = round(7325 / 100) = 73
        v_default = manager.validate_briefing(self.db, self.today, brief, valid_ids)
        self.assertEqual(v_default["scores"]["composite"], 73)

        serialized = json.dumps(v_default)
        for leaked in (
            "supersecret123",
            "alice@acme.org",
            "internal.acme.test",
            "987654",
            "ghp_1234567890abcdef",
            "bob@vendor.io",
            "letmein",
        ):
            self.assertNotIn(leaked, serialized)

        # Custom self_metrics weights deterministically change composite
        self.write_config({"self_metrics": {"quality": 80, "focus": 10, "efficiency": 10}})
        # round((90*80 + 70*10 + 80*10) / 100) = 87
        v_custom = manager.validate_briefing(self.db, self.today, brief, valid_ids)
        self.assertEqual(v_custom["scores"]["composite"], 87)

        # Custom self_metrics including streak and tasks
        self.write_config({"self_metrics": {"quality": 50, "tasks": 25, "streak": 25}})
        # 1 done task + 1 done step -> tasks_score = 15 + 5 = 20; 1-day streak -> streak_score = 15
        # round((90*50 + 20*25 + 15*25) / 100) = round(5375 / 100) = 54
        v_extended = manager.validate_briefing(self.db, self.today, brief, valid_ids)
        self.assertEqual(v_extended["scores"]["composite"], 54)

    # 3. Long-standing session continuity, rollover, resume failure recovery, and model check
    def _mock_agy_runner(self, responses: list[dict]):
        calls = []

        def fake_run(cmd, env=None, stdin=None, stdout=None, stderr=None, timeout=None, cwd=None):
            stdin.seek(0)
            frame = json.loads(stdin.read().decode("utf-8"))
            prompt_text = frame["message"]["content"][0]["text"]
            calls.append({"cmd": list(cmd), "prompt": prompt_text})
            spec = responses[len(calls) - 1]
            rc = spec.get("returncode", 0)
            if "result" in spec:
                line = json.dumps({"event": "result", "result": spec["result"]}) + "\n"
                stdout.write(line.encode("utf-8"))
            return type("Proc", (), {"returncode": rc})()

        return calls, fake_run

    def test_standing_session_continuity_and_rollover(self):
        self.add_thread("t_day1", day=self.today, company="Acme", project="Billing")
        day2 = "2026-12-14"
        self.add_thread(
            "t_day2",
            day=day2,
            company="Acme",
            project="Search",
            title="Build fast index",
            summary="Indexed 10k docs cleanly.",
            tasks=[dict(name="Ship search index", proof=0, steps=[])],
            classify=False,
        )
        # Classify t_day2 properly with proof
        job2 = self.db.execute("select * from jobs where uid='t_day2' and day=?", (day2,)).fetchone()
        seqs2 = [
            r["seq"]
            for r in self.db.execute(
                "select seq from events where uid='t_day2' and day=? and role in ('progress','reply') order by seq",
                (day2,),
            )
        ]
        plan2 = neon.validate(
            self.db,
            job2,
            dict(
                title="Build fast index",
                company="Acme",
                project="Search",
                personal=False,
                status="done",
                summary="Indexed documents cleanly.",
                tasks=[dict(name="Ship search index", proof=seqs2[-1], steps=[])],
            ),
        )
        with self.db:
            ledger.save(self.db, job2, plan2)

        b1 = self.sample_briefing("t_day1", company="Acme", project="Billing")
        b1["state_summary"] = "DAY1_MEMORY_TOKEN Billing retry shipped at momentum 84."
        b2 = self.sample_briefing("t_day1", company="Acme", project="Billing")
        b2["projects"][0]["momentum"] = 88
        b2["state_summary"] = "DAY1_CYCLE2_MEMORY Billing momentum rose to 88."
        b3 = self.sample_briefing("t_day2", company="Acme", project="Search")
        b3["state_summary"] = "DAY2_FRESH_SESSION Search shipped; Billing carried forward."

        calls, fake_run = self._mock_agy_runner(
            [
                {
                    "result": {
                        "status": "SUCCESS",
                        "conversation_id": "conv-standing-1",
                        "response": json.dumps(b1),
                    }
                },
                {
                    "result": {
                        "status": "SUCCESS",
                        "conversation_id": "conv-standing-1",
                        "response": json.dumps(b2),
                    }
                },
                {
                    "result": {
                        "status": "SUCCESS",
                        "conversation_id": "conv-standing-2",
                        "response": json.dumps(b3),
                    }
                },
            ]
        )

        with patch.object(manager.subprocess, "run", side_effect=fake_run):
            # Cycle 1: starts fresh session, persists conv_id + cycle_count=1
            res1 = manager.run_once(self.db, day=self.today, rollover_cycles=2)
            self.assertEqual(res1["conversation_id"], "conv-standing-1")
            self.assertEqual(res1["cycle_count"], 1)
            self.assertNotIn("--resume", calls[0]["cmd"])
            self.assertIn("--model", calls[0]["cmd"])
            self.assertIn("gemini-4-neon", calls[0]["cmd"])
            self.assertIn("--effort", calls[0]["cmd"])
            self.assertIn("xhigh", calls[0]["cmd"])
            self.assertIn("--disable-slash-commands", calls[0]["cmd"])
            self.assertIn("--sandbox", calls[0]["cmd"])
            self.assertIn("--print-timeout", calls[0]["cmd"])
            self.assertIn("600s", calls[0]["cmd"])
            self.assertTrue(calls[0]["prompt"].startswith("Threadwatch manager"))

            st1 = manager.get_manager_state(self.db)
            self.assertEqual(st1["conversation_id"], "conv-standing-1")
            self.assertEqual(st1["cycle_count"], 1)

            # Cycle 2: resumes standing session with --resume conv-standing-1, cycle_count=2
            res2 = manager.run_once(self.db, day=self.today, rollover_cycles=2)
            self.assertEqual(res2["conversation_id"], "conv-standing-1")
            self.assertEqual(res2["cycle_count"], 2)
            idx = calls[1]["cmd"].index("--resume")
            self.assertEqual(calls[1]["cmd"][idx + 1], "conv-standing-1")

            st2 = manager.get_manager_state(self.db)
            self.assertEqual(st2["cycle_count"], 2)

            # Cycle 3 (rollover threshold reached: 2 >= 2): fresh seeded session, history preserved
            self.clock = ledger.start(day2) + 40000
            res3 = manager.run_once(self.db, day=day2, rollover_cycles=2)
            self.assertEqual(res3["conversation_id"], "conv-standing-2")
            self.assertEqual(res3["cycle_count"], 1)
            self.assertNotIn("--resume", calls[2]["cmd"])
            self.assertIn("SeedMemory", calls[2]["prompt"])
            self.assertIn("DAY1_CYCLE2_MEMORY", calls[2]["prompt"])
            self.assertIn("Acme · Billing", calls[2]["prompt"])

            # Both day 1 and day 2 projects persist in project_registry
            proj_keys = {
                r["project_key"]
                for r in self.db.execute("select project_key from project_registry")
            }
            self.assertEqual(proj_keys, {"Acme · Billing", "Acme · Search"})

            proj = manager.projection(self.db, day2)
            self.assertTrue(proj["agent"]["standingSession"])
            self.assertEqual(proj["agent"]["cycleCount"], 1)
            self.assertEqual({p["key"] for p in proj["projects"]}, {"Acme · Billing", "Acme · Search"})

    def test_resume_failure_recovers_with_seeded_fresh_session(self):
        self.add_thread("t_rec", company="Acme", project="Ledger")
        # Seed existing state + project history
        with self.db:
            self.db.execute(
                """insert into project_registry(
                    project_key, company, project, bucket_id, status, momentum,
                    summary, blockers_json, trajectory, last_day, updated_at
                ) values(?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    "Acme · LegacyProj",
                    "Acme",
                    "LegacyProj",
                    "infra_leverage",
                    "maintaining",
                    62,
                    "Stable daemon.",
                    "[]",
                    "Steady.",
                    "2026-12-12",
                    self.clock - 86400,
                ),
            )
            self.db.execute(
                "insert into manager_state(id, conversation_id, cycle_count, last_run_at, state_summary) values(1,?,?,?,?)",
                ("conv-expired", 5, self.clock - 3600, "PRIOR_STATE_SUMMARY_42"),
            )

        b_ok = self.sample_briefing("t_rec", company="Acme", project="Ledger")
        calls, fake_run = self._mock_agy_runner(
            [
                {"returncode": 1, "result": {"status": "ERROR"}},
                {
                    "returncode": 0,
                    "result": {
                        "status": "SUCCESS",
                        "conversation_id": "conv-fresh-99",
                        "response": json.dumps(b_ok),
                    },
                },
            ]
        )
        with patch.object(manager.subprocess, "run", side_effect=fake_run):
            res = manager.run_once(self.db, day=self.today, rollover_cycles=24)

        self.assertEqual(len(calls), 2)
        self.assertIn("--resume", calls[0]["cmd"])
        self.assertNotIn("--resume", calls[1]["cmd"])
        self.assertIn("PRIOR_STATE_SUMMARY_42", calls[1]["prompt"])
        self.assertIn("Acme · LegacyProj", calls[1]["prompt"])
        self.assertEqual(res["conversation_id"], "conv-fresh-99")
        self.assertEqual(res["cycle_count"], 1)

        proj_keys = {
            r["project_key"]
            for r in self.db.execute("select project_key from project_registry")
        }
        self.assertIn("Acme · LegacyProj", proj_keys)
        self.assertIn("Acme · Ledger", proj_keys)

    def test_transcript_model_verification(self):
        self.add_thread("t_mod")
        brief = self.sample_briefing("t_mod")
        log_file = self.sandbox / "transcript.jsonl"
        log_file.write_text(json.dumps({"model": "gemini-4-flash-low"}) + "\n", encoding="utf-8")

        _, fake_run = self._mock_agy_runner(
            [
                {
                    "result": {
                        "status": "SUCCESS",
                        "conversation_id": "conv-wrong-model",
                        "response": json.dumps(brief),
                    }
                }
            ]
        )
        with (
            patch.object(manager.subprocess, "run", side_effect=fake_run),
            patch.object(manager, "transcript_log_path", return_value=log_file),
        ):
            with self.assertRaises(manager.ModelMismatchError):
                manager.run_once(self.db, day=self.today)

        # Matching transcript model succeeds
        log_file.write_text(json.dumps({"model": "gemini-4-neon-xhigh"}) + "\n", encoding="utf-8")
        _, fake_run_ok = self._mock_agy_runner(
            [
                {
                    "result": {
                        "status": "SUCCESS",
                        "conversation_id": "conv-right-model",
                        "response": json.dumps(brief),
                    }
                }
            ]
        )
        with (
            patch.object(manager.subprocess, "run", side_effect=fake_run_ok),
            patch.object(manager, "transcript_log_path", return_value=log_file),
        ):
            res = manager.run_once(self.db, day=self.today)
        self.assertEqual(res["conversation_id"], "conv-right-model")

    # 4. Zero-LLM deterministic baseline review and daemon cooldown mechanics
    def test_baseline_review_zero_agy_and_preserves_standing_session(self):
        self.write_config({"priority_projects": ["Billing"]})
        self.add_thread("t_bill", company="Acme", project="Billing", title="Ship Stripe checkout")
        self.add_thread(
            "t_infra",
            company="Acme",
            project="CI Pipeline",
            title="Automate sqlite migration tests",
            summary="Automated CI harness for database checks.",
            shift=30,
        )
        self.add_thread(
            "t_home",
            company="Personal",
            project="House",
            personal=True,
            title="Book home inspection",
            summary="Scheduled roof inspection.",
            shift=60,
        )

        # Ensure baseline works with missing agy binary and zero subprocess invocations
        with patch.object(manager.subprocess, "run", side_effect=AssertionError("agy must not be called")):
            result = manager.baseline_review(self.db, self.today, config.focus_buckets())

        self.assertEqual(result["source"], "baseline")
        self.assertGreater(result["scores"]["efficiency"], 0)
        self.assertGreater(result["scores"]["quality"], 0)
        self.assertGreater(result["scores"]["focus"], 0)
        self.assertGreater(result["scores"]["composite"], 0)
        self.assertTrue(len(result["improvements"]) >= 2)
        self.assertTrue(all(i["proof_uid"] in {"t_bill", "t_infra", "t_home"} for i in result["improvements"]))

        proj = manager.projection(self.db, self.today)
        self.assertIsNotNone(proj)
        self.assertEqual(proj["scorecard"]["source"], "baseline")
        self.assertEqual(len(proj["buckets"]), 6)
        self.assertEqual(len(proj["projects"]), 3)
        self.assertFalse(proj["agent"]["standingSession"])
        bucket_by_id = {b["id"]: b for b in proj["buckets"]}
        self.assertEqual(bucket_by_id["personal"]["threads"], 1)
        self.assertEqual(bucket_by_id["infra_leverage"]["threads"], 1)
        self.assertAlmostEqual(sum(b["actualShare"] for b in proj["buckets"]), 1.0, places=2)

        # Active Neon standing session must NOT be clobbered by a later baseline run
        with self.db:
            self.db.execute(
                "update manager_state set conversation_id='conv-keep', cycle_count=7 where id=1"
            )
        manager.baseline_review(self.db, self.today, config.focus_buckets())
        st = manager.get_manager_state(self.db)
        self.assertEqual(st["conversation_id"], "conv-keep")
        self.assertEqual(st["cycle_count"], 7)

    def test_daemon_tick_fingerprint_and_cooldown_and_cli_baseline(self):
        self.add_thread("t_d1")
        with patch.object(ledger, "date", return_value=self.today):
            fp1, eval1, ran1 = manager.daemon_tick(
                self.db, last_fingerprint=None, last_eval_at=0, cooldown=300, baseline=True
            )
            self.assertTrue(ran1)
            self.assertIsNotNone(fp1)

            # Same fingerprint -> does not rerun even after cooldown
            self.clock += 400
            fp2, eval2, ran2 = manager.daemon_tick(
                self.db, last_fingerprint=fp1, last_eval_at=eval1, cooldown=300, baseline=True
            )
            self.assertFalse(ran2)
            self.assertEqual(fp2, fp1)

            # New activity within cooldown -> waits
            self.add_thread("t_d2", project="Ops", title="Rotate backup key", shift=500)
            self.clock = eval1 + 100
            fp3, eval3, ran3 = manager.daemon_tick(
                self.db, last_fingerprint=fp2, last_eval_at=eval1, cooldown=300, baseline=True
            )
            self.assertFalse(ran3)

            # After cooldown elapses -> triggers review
            self.clock = eval1 + 305
            fp4, eval4, ran4 = manager.daemon_tick(
                self.db, last_fingerprint=fp3, last_eval_at=eval3, cooldown=300, baseline=True
            )
            self.assertTrue(ran4)
            self.assertNotEqual(fp4, fp1)

        # CLI --baseline --json works cleanly
        buf = io.StringIO()
        with patch("sys.stdout", buf):
            rc = manager.main(["--baseline", "--day", self.today, "--json"])
        self.assertEqual(rc, 0)
        cli_out = json.loads(buf.getvalue())
        self.assertEqual(cli_out["scorecard"]["source"], "baseline")

    # 5. publish.snapshot privacy and v1 Bearer vs legacy HMAC publishing
    def test_publish_snapshot_includes_manager_with_zero_private_leakage(self):
        self.add_thread(
            "t_priv",
            body="PRIVATE VERBATIM TEXT token=ghp_supersecret9876543210 user@private.test",
            title="Harden publish pipeline",
            summary="Verified zero raw bodies in snapshot payload.",
        )
        manager.baseline_review(self.db, self.today, config.focus_buckets())
        doc = publish.snapshot(self.db, self.today)
        self.assertIn("manager", doc)
        mgr = doc["manager"]
        self.assertEqual(
            set(mgr.keys()),
            {"scorecard", "buckets", "projects", "improvements", "agent", "memory"},
        )
        for field in (
            "efficiency",
            "quality",
            "focus",
            "composite",
            "weights",
            "rationale",
            "whatMovedNeedle",
            "frictionNotes",
            "nextFocus",
            "source",
            "model",
            "effort",
            "evaluatedAt",
        ):
            self.assertIn(field, mgr["scorecard"])
        for field in ("model", "effort", "cycleCount", "lastRunAt", "standingSession"):
            self.assertIn(field, mgr["agent"])

        wire_json = json.dumps(doc)
        self.assertNotIn("PRIVATE VERBATIM TEXT", wire_json)
        self.assertNotIn("ghp_supersecret9876543210", wire_json)
        self.assertNotIn("user@private.test", wire_json)

    def test_publish_bearer_v1_and_legacy_hmac_paths(self):
        doc = {"day": self.today, "threads": []}

        # 1) v1 multi-user device endpoint with Bearer token (no HMAC key file needed)
        captured = []

        def fake_urlopen(req, timeout=15):
            captured.append(req)
            wire = hashlib.sha256(req.data).hexdigest()
            return _FakeHTTPResponse(status=204, headers={"X-Threadwatch-SHA256": wire})

        with (
            patch.object(publish, "ENDPOINT", "https://api.example/api/v1/publish/device"),
            patch.dict(os.environ, {"THREADWATCH_DEVICE_TOKEN": "dev_tok_abc123"}),
            patch.object(publish.urllib.request, "urlopen", side_effect=fake_urlopen),
        ):
            ts, wire = publish.publish(doc)

        self.assertEqual(ts, self.clock)
        self.assertEqual(len(captured), 1)
        req_headers = {k.lower(): v for k, v in captured[0].header_items()}
        self.assertEqual(req_headers.get("authorization"), "Bearer dev_tok_abc123")
        self.assertNotIn("x-signature", req_headers)

        # 2) Legacy /publish endpoint keeps HMAC-SHA256 intact
        key_path = ledger.ROOT / "key"
        key_path.write_bytes(b"hmac-secret-key")
        captured.clear()
        with (
            patch.object(publish, "ENDPOINT", "https://sync.example/publish"),
            patch.dict(os.environ, {"THREADWATCH_DEVICE_TOKEN": "dev_tok_abc123"}),
            patch.object(publish.urllib.request, "urlopen", side_effect=fake_urlopen),
        ):
            ts2, wire2 = publish.publish(doc)

        self.assertEqual(ts2, self.clock)
        req2_headers = {k.lower(): v for k, v in captured[0].header_items()}
        self.assertNotIn("authorization", req2_headers)
        expected_sig = hmac.new(
            b"hmac-secret-key",
            str(self.clock).encode() + b"." + captured[0].data,
            "sha256",
        ).hexdigest()
        self.assertEqual(req2_headers.get("x-signature"), expected_sig)

    def test_extract_day_signals_metrics_history_and_empty_day(self):
        # Empty day works cleanly with baseline_review and zero signals
        empty_signals = manager.extract_day_signals(self.db, self.today)
        self.assertEqual(empty_signals["metrics"]["thread_count"], 0)
        self.assertEqual(empty_signals["metrics"]["completion_ratio"], 0.0)
        empty_res = manager.baseline_review(self.db, self.today)
        self.assertEqual(empty_res["scores"]["composite"], 0)
        self.assertEqual(manager.projection(self.db, self.today)["scorecard"]["composite"], 0)

        # Seed yesterday carryover (working thread not touched today) + prior scorecard
        yesterday = "2026-12-12"
        self.add_thread(
            "t_carry",
            day=yesterday,
            roles=("ask", "progress"),
            company="Acme",
            project="Carryover",
            status="working",
            summary="Still waiting on load test.",
            tasks=[dict(name="Run load test", proof=0, steps=[])],
        )
        manager.baseline_review(self.db, yesterday)

        # Today: 2 projects with chronological switches + 1 error thread
        self.add_thread("t_a", company="Acme", project="Alpha", shift=0)
        self.add_thread("t_b", company="Acme", project="Beta", shift=10)
        self.add_thread(
            "t_a2",
            company="Acme",
            project="Alpha",
            roles=("ask", "blocked"),
            status="stopped",
            summary="Build failed on lint.",
            tasks=[dict(name="Fix lint", proof=0, steps=[])],
            shift=20,
        )

        sig = manager.extract_day_signals(self.db, self.today)
        m = sig["metrics"]
        self.assertEqual(m["thread_count"], 3)
        self.assertEqual(m["distinct_projects"], 2)
        self.assertEqual(m["project_switches"], 2)
        self.assertEqual(m["blocked_events"], 1)
        self.assertGreater(m["blocked_error_ratio"], 0.0)
        self.assertEqual(m["carryover_backlog"], 1)
        self.assertEqual(m["streak_days"], 2)
        self.assertEqual(len(sig["history"]["scorecards"]), 1)
        self.assertEqual(sig["history"]["scorecards"][0]["day"], yesterday)
        self.assertNotIn("PRIVATE VERBATIM TEXT", json.dumps(sig))

    def test_custom_buckets_and_legacy_db_without_manager_tables(self):
        self.add_thread("t_custom", company="Acme", project="Growth", title="Launch growth funnel")
        custom_buckets = [
            {
                "id": "growth_bets",
                "name": "Growth Bets",
                "description": "Growth funnel experiments and conversion",
                "high_leverage": True,
                "target_share": 0.65,
            },
            {
                "id": "chores",
                "name": "Chores",
                "description": "Routine admin",
                "high_leverage": False,
                "target_share": 0.35,
            },
        ]
        manager.baseline_review(self.db, self.today, custom_buckets)
        proj = manager.projection(self.db, self.today)
        self.assertEqual([b["id"] for b in proj["buckets"]], ["growth_bets", "chores"])
        self.assertEqual(proj["buckets"][0]["name"], "Growth Bets")
        self.assertEqual(proj["buckets"][0]["targetShare"], 0.65)
        self.assertEqual(proj["buckets"][0]["threads"], 1)

        # Legacy DB without manager tables still snapshots cleanly
        legacy_db = sqlite3.connect(":memory:")
        legacy_db.row_factory = sqlite3.Row
        self.addCleanup(legacy_db.close)
        legacy_db.executescript(
            """
            create table sources(host primary key, ts int, health);
            create table topics(uid primary key, agent, title, link, active int);
            create table events(seq integer primary key, id text unique, uid, host, ts int, day, role, body);
            create table jobs(uid,day,version int,urgent int,due int,attempts int default 0,primary key(uid,day));
            create table plans(uid,day,through int,at int,plan,primary key(uid,day));
            create table receipts(at int, model, effort, count int, secs real, error);
            create table published(day primary key, hash, at int);
            """
        )
        snap = publish.snapshot(legacy_db, self.today)
        self.assertNotIn("manager", snap)

    def test_real_subprocess_fake_agy_end_to_end(self):
        self.add_thread("t_real", company="Acme", project="Billing")
        brief = self.sample_briefing("t_real", company="Acme", project="Billing")
        args_log = self.sandbox / "agy-args.jsonl"
        fake_agy = self.sandbox / "fake-agy.py"
        fake_agy.write_text(
            "#!/usr/bin/env python3\n"
            "import json, sys\n"
            f"log_path = {str(args_log)!r}\n"
            f"payload = {json.dumps(brief)!r}\n"
            "line = sys.stdin.readline()\n"
            "frame = json.loads(line)\n"
            "with open(log_path, 'a', encoding='utf-8') as fh:\n"
            "    fh.write(json.dumps({'argv': sys.argv[1:], 'prompt_len': len(frame['message']['content'][0]['text'])}) + '\\n')\n"
            "res = {'event': 'result', 'result': {'status': 'SUCCESS', 'conversation_id': 'conv-subproc-1', 'response': payload}}\n"
            "sys.stdout.write(json.dumps(res) + '\\n')\n",
            encoding="utf-8",
        )
        fake_agy.chmod(0o755)

        with patch.dict(os.environ, {"THREADWATCH_AGY_BIN": str(fake_agy)}):
            r1 = manager.run_once(self.db, day=self.today, rollover_cycles=24)
            r2 = manager.run_once(self.db, day=self.today, rollover_cycles=24)

        self.assertEqual(r1["conversation_id"], "conv-subproc-1")
        self.assertEqual(r1["cycle_count"], 1)
        self.assertEqual(r2["conversation_id"], "conv-subproc-1")
        self.assertEqual(r2["cycle_count"], 2)

        logged = [json.loads(x) for x in args_log.read_text(encoding="utf-8").splitlines()]
        self.assertEqual(len(logged), 2)
        self.assertNotIn("--resume", logged[0]["argv"])
        self.assertIn("--resume", logged[1]["argv"])
        self.assertEqual(logged[1]["argv"][logged[1]["argv"].index("--resume") + 1], "conv-subproc-1")

    def test_critic_p2_redaction_nan_weights_and_empty_done_evidence(self):
        # P2-5: AWS AKIA, GitLab glpat-, npm_, tw_dev_, and PEM private key headers must be redacted
        for secret in (
            "AKIAIOSFODNN7EXAMPLE",
            "glpat-1234567890abcdefghij",
            "npm_1234567890abcdefghijklmnopqrstuvwxyz",
            "tw_dev_1234567890abcdefghij",
            "-----BEGIN RSA PRIVATE KEY-----",
        ):
            cleaned = sources.clean(f"leaked {secret} here")
            self.assertNotIn(secret, cleaned)
            self.assertIn("[private]", cleaned)

        # P2-6a: JSON NaN/Infinity weights in config.json must not raise ValueError
        self.cfg_path.write_text('{"self_metrics": {"quality": NaN, "focus": 40, "efficiency": Infinity}}', encoding="utf-8")
        weights = config.self_metric_weights()
        self.assertEqual(weights, {"focus": 40})

        # P2-6b: 0-completed-task / 0-reply ask+progress thread with status=='done' must NOT pass improvement evidence check
        self.add_thread(
            "u_empty_done",
            roles=("ask", "progress"),
            status="done",
            tasks=[{"name": "Unfinished task", "proof": 0, "steps": []}],
            title="Zero-reply progress thread",
        )
        raw = {
            "assignments": [
                {"uid": "u_empty_done", "company": "Acme", "project": "Billing", "bucket_id": "core_shipping"}
            ],
            "projects": [],
            "improvements": [
                {
                    "company": "Acme",
                    "project": "Billing",
                    "bucket_id": "core_shipping",
                    "title": "Unverified claim",
                    "detail": "No tasks or replies backed this.",
                    "category": "quality",
                    "impact": "high",
                    "proof_uid": "u_empty_done",
                }
            ],
            "scores": {"efficiency": 50, "quality": 50, "focus": 50},
            "rationale": "Test rejection.",
            "state_summary": "Test.",
        }
        with self.assertRaises(ValueError):
            manager.validate_briefing(self.db, self.today, raw, {"core_shipping"})

    def test_answer_direct_message_builds_compact_threads_without_keyerror(self):
        self.add_thread(
            "u_chat_1",
            roles=("ask", "progress", "reply"),
            status="done",
            tasks=[{"name": "Ship telemetry", "proof": 2, "steps": [{"name": "Verify live", "proof": 2}]}],
            title="Ship live telemetry",
        )
        captured = {}

        def fake_ask(prompt, conversation_id=None):
            captured["prompt"] = prompt
            return ({"reply": "Build a smoke hook to cut asks below 3.", "memory_to_retain": "Prefer hooks over manual checks."}, "conv-chat-1")

        with patch.object(manager, "hindsight_recall", return_value=["Past insight: automate checks"]), \
             patch.object(manager, "hindsight_retain", return_value=True), \
             patch.object(manager, "ask_manager", side_effect=fake_ask):
            out = manager.answer_direct_message(
                self.db,
                {"id": "msg-1", "body": "How do I cut interjections on Ship live telemetry?"},
            )

        self.assertEqual(out["status"], "done")
        self.assertIn("smoke hook", out["body"])
        self.assertIn('"tasks_done":1', captured["prompt"])
        self.assertIn('"asks":1', captured["prompt"])
        self.assertIn('"autonomy":1.35', captured["prompt"])


if __name__ == "__main__":
    unittest.main()
