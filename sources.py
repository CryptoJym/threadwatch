"""Read native human conversations. Never run or modify a source harness."""

import hashlib
import json
import re
import sqlite3
import time
from contextlib import closing
from datetime import datetime
from pathlib import Path

HOME = Path.home()
DAY = 86400
WINDOW = 7 * DAY
AGENTS = ("Codex", "Antigravity", "Claude", "T3", "Cursor", "Grok")
SECRET = re.compile(
    r"(?i)(?:\b(?:bearer|password|passcode|token|secret|api[_ -]?key|authorization|verification code)\b\s*[:= ]+\s*\S+|\b(?:gh[pousr]_|sk-|AIza|xox[baprs]-|eyJ)[\w.-]{10,}|[\w+/=-]{48,}|\b\d{6,}\b|https?://\S+|\S+@\S+\.\w+)"
)


def clean(text, size=1300):
    value = SECRET.sub("[private]", " ".join(str(text or "").split()))
    return value if len(value) <= size else value[: size * 2 // 3] + " … " + value[-size // 3 :]


def key(*pieces):
    return hashlib.sha256(json.dumps(pieces, separators=(",", ":")).encode()).hexdigest()[:24]


def stamp(t):
    if isinstance(t, (int, float)):
        return int(t if t < 1e11 else t / 1000)
    return int(datetime.fromisoformat(t.replace("Z", "+00:00")).timestamp())


def ro(path):
    uri = path.resolve().as_uri()
    try:
        db = sqlite3.connect(uri + "?mode=ro", uri=True, timeout=1)
        db.execute("select 1 from sqlite_master limit 1")
        return db
    except sqlite3.OperationalError:
        # Closed Antigravity databases are WAL mode without sidecars.
        if Path(str(path) + "-wal").exists():
            raise
        return sqlite3.connect(uri + "?immutable=1", uri=True)


def parts(content):
    if isinstance(content, str):
        return content
    return "\n".join(
        x.get("text", "")
        for x in content or []
        if isinstance(x, dict) and x.get("type") in ("text", "input_text", "output_text")
    )


def codex(d):
    p = d.get("payload") or {}
    if d.get("type") == "event_msg" and p.get("type") in ("turn_aborted", "turn_failed"):
        return d["timestamp"], "blocked", "Turn interrupted", p.get("turn_id")
    if d.get("type") != "response_item" or p.get("type") != "message":
        return
    text = parts(p.get("content")).strip()
    if p.get("role") == "user":
        meta = p.get("internal_chat_message_metadata_passthrough") or {}
        kinds = meta.get("content_item_kinds") or []
        if kinds and not any(k.startswith("user.") for k in kinds):
            return
        if text.startswith("<send_user_message_question_reply>"):
            if not any(k.startswith("user.") for k in kinds):
                return
            raw = text.split(">", 1)[1].split("</send_user_message_question_reply>")[0].strip()
            items = json.loads(raw)
            text = " ".join(
                "Asked " + item.get("question", "") + " Answer " + str(item["answer"])
                for item in items
                if item.get("answer")
            )
            if not text:
                return
        if text.startswith(
            (
                "# AGENTS.md instructions",
                "<environment_context>",
                "<turn_aborted>",
                "<subagent_",
                "<collaboration_mode>",
                "<send_user_message_",
                "<permissions instructions>",
                "<user_instructions>",
                "<local-command-",
            )
        ):
            return
        if "# My request for Codex:" in text:
            text = text.split("# My request for Codex:")[-1].strip()
        role = "ask"
    elif p.get("role") == "assistant":
        role = "progress" if p.get("phase") == "commentary" else "reply"
    else:
        return
    return d["timestamp"], role, text or ("Attachment" if role == "ask" else ""), p.get("id")


def gravity(d):
    kind = d.get("type")
    text = d.get("content", "")
    if kind == "USER_INPUT" and d.get("source") == "USER_EXPLICIT":
        match = re.search(r"<USER_REQUEST>(.*?)</USER_REQUEST>", text, re.S)
        text = match[1].strip() if match else text
        if text.startswith(
            ("<SYSTEM_", "<system-reminder>", "Agent Inbox wake", "Threadwatch manager")
        ):
            return
        role = "ask"
        text = text or "Attachment"
    elif kind == "PLANNER_RESPONSE" and d.get("status") == "DONE" and text:
        role = "progress" if d.get("tool_calls") else "reply"
    elif kind == "ERROR_MESSAGE":
        role, text = "blocked", "Agent reported an error"
    else:
        return
    return d["created_at"], role, text, d.get("step_index")


def claude(d):
    if (
        d.get("isSidechain")
        or d.get("isMeta")
        or d.get("entrypoint") in ("sdk-cli", "sdk-ts", "sdk-py", "sdk", "t3")
    ):
        return
    m = d.get("message") or {}
    content = m.get("content")
    text = parts(content).strip()
    if d.get("type") == "user":
        if (
            d.get("toolUseResult")
            or d.get("sourceToolAssistantUUID")
            or text.startswith(
                (
                    "<local-command-",
                    "<command-name>",
                    "<task-notification>",
                    "<teammate-message>",
                    "<system-reminder>",
                    "Another Claude session sent",
                    "This session is being continued",
                    "[Request interrupted",
                    "Base directory for this skill:",
                )
            )
        ):
            return
        role = "ask"
    elif d.get("type") == "assistant":
        role = "reply" if m.get("stop_reason") == "end_turn" else "progress"
    else:
        return
    return d["timestamp"], role, text, d.get("uuid")


def synthetic(prompt):
    text = " ".join(prompt.lower().split())
    return text.startswith(
        (
            "resolve each independent synthetic",
            "resolve these independent synthetic",
            "resolve these 15 independent synthetic",
            "you are choosing optional tools for 24 independent synthetic",
            'output only a json object with key "result" equal to the int',
            "[clean-room business operations evaluation",
            "you are the ecosystem cartographer",
            "you are the ecosystem housekeeper",
            "<t3_code_",
            "run `ls ~/.ssh",
            "run this exact bash command and print only its stdout:",
            'run `python3 -c "print(2+2)',
            "reply with only the word vault_ok",
        )
    ) or bool(re.fullmatch(r"(?:say|reply)(?: with)?(?: exactly)?:? ok[.!]?", text))


def grok(d):
    u = (d.get("params") or {}).get("update") or {}
    k = u.get("sessionUpdate")
    if k != "agent_message_chunk":
        return
    return (
        d["timestamp"],
        "ask" if k == "user_message_chunk" else "reply",
        (u.get("content") or {}).get("text", ""),
        None,
    )


def cursor(d):
    text = parts((d.get("message") or {}).get("content")).strip()
    if d.get("role") == "user":
        if any(
            x in text
            for x in ("<t3_code_", "[T3 Code:", "<available_subagent_types>", "<task-notification>")
        ):
            return
        mt = re.search(r"<timestamp>(.*?)</timestamp>", text)
        when = d.get("timestamp")
        if mt:
            value = re.sub(r"\s*\(UTC[+-]\d+\)$", "", mt[1])
            when = datetime.strptime(value, "%A, %b %d, %Y, %I:%M %p").timestamp()
        text = re.sub(r"<timestamp>.*?</timestamp>", "", text).strip()
        q = re.search(r"<user_query>(.*?)</user_query>", text, re.S)
        return when, "ask", q[1] if q else text, None
    if d.get("role") == "assistant" and text:
        return d.get("timestamp"), "reply", text, None


class Collector:
    def __init__(self, home=HOME):
        self.home = home
        self.offsets = {}
        self.seen = {}
        self.health = {}
        self.lastslow = 0
        self.last_t3 = 0

    def record(self, agent, sid, title, when, role, text, mid):
        t = stamp(when)
        if not text or t < self.now - WINDOW or t > self.now + 300:
            return
        uid = key(agent, sid)
        body = clean(text)
        eid = key(uid, role, mid or [str(when), body])
        # Antigravity can reuse a step index after a conversation changes.
        # Pass both occurrences to the ledger, including on a cold replay.
        occurrence = (eid, t) if agent == "Antigravity" else eid
        if occurrence in self.seen:
            return
        self.seen[occurrence] = t
        self.events.append(
            dict(
                id=eid,
                uid=uid,
                agent=agent,
                title=clean(title, 92),
                ts=t,
                role=role,
                body=body,
                link=sid if agent == "Codex" and re.fullmatch("[0-9a-f-]{36}", sid) else "",
            )
        )

    def tail(self, agent, sid, title, path, parse):
        try:
            stat = path.stat()
        except FileNotFoundError:
            return
        if stat.st_mtime < self.now - WINDOW:
            return
        old = self.offsets.get(path)
        pos = 0
        if old and old[0] == stat.st_ino:
            if old[1:3] == (stat.st_size, stat.st_mtime_ns):
                return
            if old[1] < stat.st_size:
                pos = old[1]
        when = old[3] if pos else None
        if path.suffix == ".zst":
            from compression import zstd

            stream = zstd.open(path, "rb")
            # Archived rollouts are rewritten as one compressed file.
            pos = 0
        else:
            stream = path.open("rb")
        with stream:
            stream.seek(pos)
            while line := stream.readline():
                if not line.endswith(b"\n"):
                    break
                pos += len(line)
                if (
                    agent == "Codex"
                    and b'"role":"user"' not in line[:500]
                    and b'"role":"assistant"' not in line[:500]
                    and b'"type":"turn_' not in line[:130]
                ):
                    continue
                try:
                    result = parse(json.loads(line))
                    if not result:
                        continue
                    ts, role, body, mid = result
                    when = ts or when or stat.st_mtime
                    self.record(agent, sid, title, when, role, body, mid if mid is not None else pos)
                except (AttributeError, KeyError, ValueError, TypeError, OverflowError):
                    self.health[agent] = "partial"
        self.offsets[path] = (
            stat.st_ino,
            stat.st_size if path.suffix == ".zst" else pos,
            stat.st_mtime_ns,
            when,
        )
        self.pulses[key(agent, sid)] = int(stat.st_mtime)

    def read_codex(self):
        for root in [self.home / ".codex", *sorted((self.home / ".codex-profiles").glob("*"))]:
            path = root / "state_5.sqlite"
            if not path.exists():
                continue
            if (
                root.name != ".codex"
                and max([x.stat().st_mtime for x in (path, Path(str(path) + "-wal")) if x.exists()])
                < self.now - WINDOW
            ):
                continue
            with closing(ro(path)) as db:
                cols = {r[1] for r in db.execute("pragma table_info(threads)")}
                if "rollout_path" not in cols:
                    continue
                where = "updated_at>=? and source in ('vscode','cli','appServer')"
                if "thread_source" in cols:
                    where += " and coalesce(thread_source,'user') in ('user','agent_created_thread')"
                if "originator" in cols:
                    where += (
                        " and coalesce(originator,'') not in ('T3 Code','pause_measure','codex_exec')"
                    )
                query = (
                    "select id, rollout_path,"
                    + ("name" if "name" in cols else "''")
                    + " from threads where "
                    + where
                )
                for sid, filename, title in db.execute(query, (self.now - WINDOW,)):
                    self.tail("Codex", sid, title, Path(filename), codex)

    def read_gravity(self):
        for folder in ("antigravity", "antigravity-ide"):
            base = self.home / ".gemini" / folder
            dbfile = base / "conversation_summaries.db"
            if not dbfile.exists():
                continue
            with closing(ro(dbfile)) as db:
                if not db.execute(
                    "select 1 from sqlite_master where name='conversation_summaries'"
                ).fetchone():
                    continue
                for sid, title in db.execute(
                    """select conversation_id,title from conversation_summaries
                    where last_modified_time>=datetime(?,'unixepoch') and nesting_depth=0 and parent_conversation_id=''
                    and source not like '%CLI%'""",
                    (self.now - WINDOW,),
                ):
                    self.tail(
                        "Antigravity",
                        sid,
                        title,
                        base / "brain" / sid / ".system_generated/logs/transcript.jsonl",
                        gravity,
                    )

    def read_t3(self):
        path = self.home / ".t3/userdata/statev2.sqlite"
        if not path.exists():
            return
        with closing(ro(path)) as db:
            start = max(self.now - WINDOW, self.last_t3 - 90)
            sql = """select m.message_id,m.thread_id,t.title,m.role,m.created_at,m.payload_json,t.default_provider
                from orchestration_v2_projection_messages m join orchestration_v2_projection_threads t using(thread_id)
                where m.updated_at>=strftime('%Y-%m-%dT%H:%M:%S',?,'unixepoch') and m.streaming=0
                and m.role in ('user','assistant') and t.deleted_at is null
                and exists (select 1 from orchestration_v2_projection_messages h where h.thread_id=m.thread_id
                 and h.run_id=m.run_id and h.role='user' and json_extract(h.payload_json,'$.createdBy')='user')"""
            for mid, sid, title, role, ts, payload, provider in db.execute(sql, (start,)):
                data = json.loads(payload)
                if role == "user" and data.get("createdBy") != "user":
                    continue
                agent = "T3 · " + provider.split("-")[0].capitalize()
                self.record(
                    agent,
                    sid,
                    title,
                    ts,
                    "ask" if role == "user" else "reply",
                    data.get("text", ""),
                    mid,
                )
            self.last_t3 = self.now

    def read_grok(self):
        for history in (self.home / ".grok/sessions").glob("*/prompt_history.jsonl"):
            if history.stat().st_mtime < self.now - WINDOW:
                continue
            with history.open() as lines:
                for line in lines:
                    try:
                        d = json.loads(line)
                    except ValueError:
                        continue
                    sid = d.get("session_id", "")
                    if (
                        not re.fullmatch("[0-9a-f-]{36}", sid)
                        or d.get("is_bash")
                        or stamp(d["timestamp"]) < self.now - WINDOW
                    ):
                        continue
                    if synthetic(d.get("prompt", "")):
                        continue
                    self.record("Grok", sid, "", d["timestamp"], "ask", d.get("prompt"), None)
                    self.tail("Grok", sid, "", history.parent / sid / "updates.jsonl", grok)

    def other(self, agent, pattern, parser):
        for p in self.home.glob(pattern):
            if p.stat().st_mtime < self.now - WINDOW:
                continue
            self.tail(agent, p.stem, "", p, parser)

    def collect(self, group=None):
        self.now = int(time.time())
        self.events, self.pulses = [], {}
        sources = {"Codex": self.read_codex, "Antigravity": self.read_gravity, "T3": self.read_t3}
        if self.now - self.lastslow >= 16:
            self.lastslow = self.now
            sources.update(
                Claude=lambda: self.other("Claude", ".claude/projects/*/*.jsonl", claude),
                Cursor=lambda: self.other(
                    "Cursor", ".cursor/projects/*/agent-transcripts/*/*.jsonl", cursor
                ),
                Grok=self.read_grok,
            )
        if group:
            sources = {a: f for a, f in sources.items() if a in group}
        for agent, fn in sources.items():
            self.health[agent] = "ok"
            try:
                fn()
            except (OSError, sqlite3.Error, ValueError) as e:
                print("source", agent, type(e).__name__, str(e)[:100], flush=True)
                self.health[agent] = "partial"
        if len(self.seen) > 50000:
            self.seen = {k: v for k, v in self.seen.items() if v >= self.now - WINDOW}
        return dict(at=int(time.time()), events=self.events, pulses=self.pulses, health=self.health)
