"""Local-only reconstruction. Store deduplication keys and dates, never conversation contents."""

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

from ledger import date, dump
import sources
from sources import HOME, key, stamp


def write(path, data):
    tmp = path.with_suffix(".part")
    tmp.write_text(dump(data))
    tmp.replace(path)


def genuine(text):
    if not text or sources.synthetic(text):
        return False
    if re.search(
        r"^(?:\[gas town\]|\[from |📬|gt |i am (?:deacon|witness|refinery|mayor|boot|polecat)|polecat dispatched|health_check:|run .?gt |# conductor |run one cycle|you are (?:a |an |the )|judge each numbered|extract at most|launch notice|continue github issue #|you.re the |:\s*\"maintenance|\[pasted text|\[image #|\[scheduled|\[automated|agent[- ]inbox|hook:|process your hook|threadwatch |you are running |\[agent |\[system|\[heartbeat|gt$|heartbeat|load (?:your )?context)",
        text.strip(),
        re.I,
    ):
        return False
    return (
        not text.lstrip()
        .lower()
        .startswith(
            (
                "automation:",
                "automation id:",
                "agent inbox wake",
                "threadwatch manager",
                "you are a non-interactive",
                "[cron:",
                "<system",
                "<command",
                "<skill>",
                "<environment_context>",
                "<task-notification",
                "<turn_aborted>",
                "<subagent_",
                "<agent_",
                "<permissions",
                "<user_instructions>",
                "this is an automated",
                "this is a scheduled",
                "this session is being continued",
                "the following is a previous",
                "you are running as",
                "you are an agent executing",
                "## instructions for",
                "# agents.md instructions",
                "<collaboration_mode>",
                "you are a helpful assistant",
                "<local-command",
                "you are codex, a coding agent",
                "base directory for this skill:",
                "<t3_code_",
            )
        )
    )


class Archive(sources.Collector):
    def __init__(self):
        super().__init__()
        self.data = {}
        self.stats = Counter()
        self.now = int(time.time())
        self.pulses = {}
        self.aliases = set()
        self.begun = set()
        self.checked = set()

    def record(self, agent, sid, title, when, role, text, mid):
        if role != "ask" or not when or not genuine(text):
            return
        t = stamp(when)
        if not 1262304000 < t <= self.now:
            return
        # Copies, profile migrations and thread forks often have different file offsets.
        normalized = " ".join(text.split())
        uid = key(agent, t, normalized)
        self.data[uid] = (date(t), agent.split(" · ")[0])
        self.begun.add(sid)

    def plan(self, sid, ts, p):
        if sid not in self.begun:
            return
        obj = json.loads(p.get("arguments") or "{}")
        for step in obj.get("plan", []):
            title = " ".join(step.get("step", "").lower().split())
            if not title:
                continue
            k = key(sid, title)
            if step.get("status") in ("pending", "in_progress"):
                self.checked.add(k)
            if step.get("status") == "completed" and k in self.checked:
                self.data.setdefault(key("check", k), (date(stamp(ts)), "step"))

    def read_codex(self):
        roots = [
            HOME / ".codex",
            HOME / ".codex-lean",
            HOME / ".codex-current",
            *HOME.glob(".codex-profiles*/*"),
        ]
        seen = set()
        for folder in roots:
            for tree in ("sessions", "archived_sessions"):
                root = (folder / tree).resolve()
                if root in seen:
                    continue
                seen.add(root)
                before = len(self.data)
                for path in root.rglob("rollout-*.jsonl*"):
                    if not path.name.endswith((".jsonl", ".jsonl.zst")):
                        continue
                    try:
                        stat = path.stat()
                        if stat.st_ino in self.aliases:
                            continue
                        self.aliases.add(stat.st_ino)
                        if path.suffix == ".zst":
                            from compression import zstd

                            opener = zstd.open(path, "rb")
                        else:
                            opener = path.open("rb")
                        with opener as fp:
                            head = json.loads(fp.readline()).get("payload") or {}
                            if (
                                head.get("source") not in ("vscode", "cli", "appServer", None)
                                or head.get("thread_source") not in (None, "user")
                                or head.get("originator")
                                not in (
                                    None,
                                    "Codex Desktop",
                                    "codex-tui",
                                    "codex_vscode",
                                    "codex_cli_rs",
                                    "codexmobile_ios",
                                    "codex_work_desktop",
                                    "codex_desktop",
                                    "codex_ios",
                                    "codex_app",
                                    "OpenAI Codex",
                                )
                            ):
                                self.stats["excluded"] += 1
                                continue
                            sid = head.get("id")
                            if not sid:
                                continue
                            self.stats["read"] += 1
                            for line in fp:
                                if not (
                                    b'"role":"user"' in line[:550]
                                    or b'"name":"update_plan"' in line[:320]
                                ):
                                    continue
                                try:
                                    d = json.loads(line)
                                    p = d.get("payload") or {}
                                    if (
                                        p.get("type") == "function_call"
                                        and p.get("name") == "update_plan"
                                    ):
                                        self.plan(sid, d["timestamp"], p)
                                    else:
                                        result = sources.codex(d)
                                        if result:
                                            self.record("Codex", sid, "", *result)
                                except (ValueError, TypeError, KeyError, AttributeError):
                                    self.stats["malformed"] += 1
                    except Exception:
                        self.stats["unavailable"] += 1
                if before < len(self.data):
                    print("Codex", tree, len(self.data) - before, self.stats, flush=True)

    def claude_history(self):
        for src in [HOME / ".claude/history.jsonl", *HOME.glob(".claude-*/*/history.jsonl")]:
            if not src.exists():
                continue
            with src.open() as f:
                for line in f:
                    try:
                        d = json.loads(line)
                        text = d.get("display", "").strip()
                        project = Path(d.get("project") or "/")
                        if any(project.is_relative_to(HOME / folder) for folder in ("gt", "gastown")):
                            continue
                        if text.lower().startswith(
                            (
                                "work slung:",
                                "check your hook",
                                "formula mol-",
                                "automated notice from",
                                "urgent: your pr",
                                "your polecat",
                                "you have been assigned",
                                "account switched clean",
                            )
                        ):
                            continue
                        if text.startswith(("/", "!", "<", "[GAS", "[from", "[gt", "[GIT")):
                            continue
                        self.record(
                            "Claude", d.get("sessionId", ""), "", d["timestamp"], "ask", text, None
                        )
                    except (ValueError, TypeError, KeyError):
                        pass


def chatgpt(files):
    data = {}
    for path in files:
        with open(path) as f:
            doc = json.load(f)
        for thread in doc:
            for node in thread.get("mapping", {}).values():
                m = node.get("message") or {}
                if (
                    m.get("author", {}).get("role") != "user"
                    or not m.get("create_time")
                    or m.get("metadata", {}).get("is_visually_hidden_from_conversation")
                    or not m.get("id")
                    or m.get("content", {}).get("content_type")
                    not in ("text", "multimodal_text", "audio_transcription")
                ):
                    continue
                data[key("gpt", m["id"])] = (date(m["create_time"]), "ChatGPT")
        del doc
        print("ChatGPT", len(data), len({d for d, a in data.values()}), flush=True)
    return data


def localgit(emails, roots):
    emails = {s.strip().lower() for s in emails if "@" in s}
    repos = set()
    for base in roots:
        for top, dirs, files in os.walk(base):
            if ".git" in dirs or ".git" in files:
                repos.add(top)
            dirs[:] = [
                s
                for s in dirs
                if s
                not in {
                    ".git",
                    "node_modules",
                    ".venv",
                    "venv",
                    "vendor",
                    ".build",
                    "build",
                    "_deps",
                    ".cache",
                    ".next",
                    "DerivedData",
                    ".tox",
                    "dist",
                    "target",
                    "__pycache__",
                    "Pods",
                }
                and not s.endswith((".app", ".photoslibrary"))
            ]
    print("Local repositories", len(repos), flush=True)

    def read(path):
        try:
            lines = (
                subprocess.check_output(
                    [
                        "git",
                        "-C",
                        path,
                        "--no-pager",
                        "log",
                        "--all",
                        "--no-merges",
                        "--format=%H %at %ae",
                    ],
                    env={**os.environ, "GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0"},
                    timeout=9,
                    stderr=subprocess.DEVNULL,
                )
                .decode("utf-8", "replace")
                .splitlines()
            )
            return {
                key("git", sha): (date(int(ts)), "local")
                for line in lines
                if line.count(" ") >= 2
                for sha, ts, addr in [line.split(" ", 2)]
                if addr.lower() in emails and 946684800 < int(ts) <= time.time()
            }
        except (OSError, subprocess.SubprocessError):
            return None

    out = {}
    fail = 0
    with ThreadPoolExecutor(4) as pool:
        for part in pool.map(read, sorted(repos)):
            if part is None:
                fail += 1
            else:
                out.update(part)
    print("Unavailable or empty", fail)
    return out


if __name__ == "__main__":
    os.umask(0o077)
    verb = sys.argv[1]
    dest = Path(sys.argv[2])
    if verb == "git":
        data = localgit(Path(sys.argv[3]).read_text().splitlines(), sys.argv[4:])
    elif verb == "chatgpt":
        data = chatgpt(sys.argv[3:])
    else:
        c = Archive()
        sources.WINDOW = int(time.time()) - 1262304000
        c.collect(["Codex"] if verb == "codex" else ["Antigravity", "Cursor", "T3"])
        if verb != "codex":
            c.claude_history()
        print(c.health, c.stats)
        data = c.data
    write(dest, data)
    print(len(data), Counter(a for day, a in data.values()))
