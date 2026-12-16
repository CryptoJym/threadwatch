"""Local SQLite event ledger. Dates and review cutoffs follow the configured IANA timezone."""

from contextlib import closing
from datetime import datetime, timedelta
import json
import os
import sqlite3
import time
from pathlib import Path

import config
from sources import key

TZ = config.tz()
ROOT = Path(os.environ.get("THREADWATCH_HOME", Path.home() / ".local/share/threadwatch"))


def now():
    return int(time.time())


def date(ts=None):
    return datetime.fromtimestamp(ts if ts is not None else now(), TZ).date().isoformat()


def start(day):
    return int(datetime.fromisoformat(day).replace(tzinfo=TZ).timestamp())


def prior(days):
    return (datetime.now(TZ).date() - timedelta(days=days)).isoformat()


def dump(v):
    return json.dumps(v, ensure_ascii=False, separators=(",", ":"))


def connect():
    db = sqlite3.connect(ROOT / "local.sqlite", timeout=30)
    db.row_factory = sqlite3.Row
    return db


MANAGER_TABLES = (
    """create table if not exists manager_state(
        id integer primary key check (id = 1),
        conversation_id text,
        cycle_count integer not null default 0,
        last_run_at integer,
        state_summary text not null default ''
    )""",
    """create table if not exists buckets(
        id text primary key,
        name text not null,
        description text not null default '',
        high_leverage integer not null default 1,
        target_share real not null default 0.0
    )""",
    """create table if not exists project_registry(
        project_key text primary key,
        company text not null,
        project text not null,
        bucket_id text not null,
        status text not null default 'advancing',
        momentum integer not null default 50,
        summary text not null default '',
        blockers_json text not null default '[]',
        trajectory text not null default '',
        last_day text not null,
        updated_at integer not null
    )""",
    """create table if not exists daily_improvements(
        id text primary key,
        day text not null,
        company text not null,
        project text not null,
        bucket_id text not null,
        title text not null,
        detail text not null,
        category text not null,
        impact text not null,
        proof_uid text not null,
        proof_ts integer not null
    )""",
    "create index if not exists daily_improvements_day on daily_improvements(day)",
    "create index if not exists project_registry_day on project_registry(last_day)",
    """create table if not exists daily_scorecards(
        day text primary key,
        efficiency integer not null,
        quality integer not null,
        focus integer not null,
        composite integer not null,
        bucket_breakdown_json text not null,
        what_moved_needle_json text not null,
        friction_notes_json text not null,
        next_focus_json text not null,
        rationale text not null,
        model text not null,
        effort text not null,
        source text not null,
        evaluated_at integer not null
    )""",
)


def ensure_manager_tables(db):
    for stmt in MANAGER_TABLES:
        db.execute(stmt)


def init():
    ROOT.mkdir(parents=True, exist_ok=True, mode=0o700)
    with closing(connect()) as db:
        db.executescript("""
        pragma journal_mode=wal;
        create table if not exists sources(host primary key, ts int, health);
        create table if not exists topics(uid primary key, agent, title, link, active int);
        create table if not exists events(seq integer primary key, id text unique, uid, host, ts int, day, role, body);
        create index if not exists per_thread on events(uid,day,ts);
        create index if not exists per_day on events(day,uid);
        create table if not exists jobs(uid,day,version int,urgent int,due int,attempts int default 0,primary key(uid,day));
        create table if not exists plans(uid,day,through int,at int,plan,primary key(uid,day));
        create table if not exists receipts(at int, model, effort, count int, secs real, error);
        create table if not exists published(day primary key, hash, at int);
        """)
        with db:
            ensure_manager_tables(db)


def accept(packet, host):
    touched = {}
    with closing(connect()) as db, db:
        db.execute(
            "insert into sources values(?,?,?) on conflict(host) do update set ts=max(ts,excluded.ts),health=excluded.health",
            (host, packet["at"], dump(packet["health"])),
        )
        for e in packet["events"]:
            uid, ts, role = e["uid"], e["ts"], e["role"]
            day = date(ts)
            eid = e["id"]
            # Preserve existing event IDs; disambiguate reused Antigravity step indices.
            if e["agent"] == "Antigravity" and db.execute(
                "select 1 from events where id=? and ts<>?", (eid, ts)
            ).fetchone():
                eid = key(eid, ts)
            r = db.execute(
                "insert or ignore into events(id,uid,host,ts,day,role,body) values(?,?,?,?,?,?,?)",
                (eid, uid, host, ts, day, role, e["body"]),
            )
            if not r.rowcount:
                continue
            db.execute(
                """insert into topics values(?,?,?,?,?) on conflict(uid) do update set
              active=max(active,excluded.active), title=coalesce(nullif(excluded.title,''),title)""",
                (uid, e["agent"], e["title"], e["link"], ts),
            )
            touched.setdefault((uid, day), []).append((r.lastrowid, role, ts))
        for uid, ts in packet["pulses"].items():
            db.execute("update topics set active=max(active,?) where uid=?", (min(ts, now()), uid))
        for (uid, day), changes in touched.items():
            last = db.execute(
                "select max(ts) from events where uid=? and role='ask' and day<=?", (uid, day)
            ).fetchone()[0]
            if last is None:
                continue
            newest = max(changes, key=lambda r: r[2])
            urgent = any(e[1] in ("ask", "reply", "blocked") for e in changes)
            # Each message advances the durable queue. Bundle bursts of progress in one review.
            due = now() + 2
            if not urgent:
                checked = db.execute(
                    "select at from plans where uid=? and day=?", (uid, day)
                ).fetchone()
                if checked:
                    due = max(due, checked[0] + 300)
            priority = 3 if urgent and newest[2] > now() - 180 else (2 if day == date() else 1)
            db.execute(
                """insert into jobs(uid,day,version,urgent,due) values(?,?,?,?,?)
                on conflict(uid,day) do update set version=excluded.version, urgent=max(urgent,excluded.urgent),
                due=min(due,excluded.due)""",
                (uid, day, max(r[0] for r in changes), priority, due),
            )
    return len(touched)


def ready(db, limit=5, history=False):
    return db.execute(
        """select j.*,t.title,t.agent from jobs j join topics t using(uid)
        where due<=? and (j.day<?)=? order by urgent desc,day desc,attempts,due,version desc limit ?""",
        (now(), date(), int(history), limit),
    ).fetchall()


def _norm_task_name(name):
    return " ".join(str(name or "").strip().lower().split())


def merge_monotonic_plan(prev_plan, next_plan):
    """Preserve same-day proven-done tasks so Workday counts never regress on follow-ups or consolidation."""
    if not isinstance(next_plan, dict) or next_plan.get("automated") is True:
        return next_plan
    if not isinstance(prev_plan, dict) or prev_plan.get("automated") is True:
        return next_plan
    prev_tasks = prev_plan.get("tasks") or []
    next_tasks = next_plan.get("tasks") or []
    prev_done = [t for t in prev_tasks if isinstance(t, dict) and t.get("done")]
    if not prev_done:
        return next_plan

    prev_done_by_name = {_norm_task_name(t.get("name")): t for t in prev_done}
    merged = []
    seen_names = set()
    for nt in next_tasks:
        if not isinstance(nt, dict):
            continue
        item = dict(nt)
        key_name = _norm_task_name(item.get("name"))
        seen_names.add(key_name)
        if not item.get("done") and key_name in prev_done_by_name:
            old = prev_done_by_name[key_name]
            item["done"] = old.get("done", 0)
            item["proof"] = old.get("proof", 0)
        merged.append(item)

    done_now = sum(1 for t in merged if t.get("done"))
    if done_now < len(prev_done):
        for old in prev_done:
            if done_now >= len(prev_done) or len(merged) >= 12:
                break
            k = _norm_task_name(old.get("name"))
            if k not in seen_names:
                merged.append(old)
                seen_names.add(k)
                done_now += 1

    return dict(next_plan, tasks=merged)


def save(db, job, plan):
    finished = now()
    existing = db.execute(
        "select plan from plans where uid=? and day=?", (job["uid"], job["day"])
    ).fetchone()
    if existing and existing[0]:
        try:
            plan = merge_monotonic_plan(json.loads(existing[0]), plan)
        except (ValueError, TypeError):
            pass
    db.execute(
        """insert into plans values(?,?,?,?,?) on conflict(uid,day) do update set
        through=excluded.through,at=excluded.at,plan=excluded.plan where excluded.through>=through""",
        (job["uid"], job["day"], job["version"], finished, dump(plan)),
    )
    db.execute(
        "delete from jobs where uid=? and day=? and version<=?",
        (job["uid"], job["day"], job["version"]),
    )
    # Count progress that arrived during classification toward the existing five-minute bundle.
    first, urgent = db.execute(
        "select min(ts),max(role!='progress') from events where uid=? and day=? and seq>?",
        (job["uid"], job["day"], job["version"]),
    ).fetchone()
    since = min(first, finished) if first is not None else finished
    due = finished if urgent else max(finished, since + 300)
    db.execute(
        "update jobs set attempts=0,urgent=?,due=? where uid=? and day=? and version>?",
        (
            3 if urgent else 1,
            due,
            job["uid"],
            job["day"],
            job["version"],
        ),
    )


def defer(db, job):
    db.execute(
        "update jobs set due=?,attempts=attempts+1 where uid=? and day=? and version=?",
        (now() + min(600, 15 * 2 ** min(6, job["attempts"])), job["uid"], job["day"], job["version"]),
    )


def daily(db, day):
    live = day == date()
    result = []
    for topic in db.execute(
        """select t.*,max(e.ts) as last,group_concat(distinct e.host) hosts from events e
        join topics t using(uid) where e.day=? and exists(select 1 from events q where q.uid=t.uid and q.day<=? and q.role='ask')
        group by t.uid order by last desc""",
        (day, day),
    ):
        uid = topic["uid"]
        events = db.execute(
            "select id,ts,role from events where uid=? and day=? order by ts,seq", (uid, day)
        ).fetchall()
        asks = [e["ts"] for e in events if e["role"] == "ask"]
        last = events[-1]
        row = db.execute("select * from plans where uid=? and day=?", (uid, day)).fetchone()
        plan = json.loads(row["plan"]) if row else {}
        if plan.get("automated"):
            continue
        pending = db.execute("select urgent from jobs where uid=? and day=?", (uid, day)).fetchone()
        active = max(last["ts"], topic["active"]) if live else last["ts"]
        status = plan.get("status", "working")
        if last["role"] == "blocked":
            status = "stopped"
        elif last["role"] == "ask" or (pending and status == "done" and last["role"] != "reply"):
            status = "working"
        if live and status == "working" and now() - active >= 2700:
            status = "stopped"
        if live and status == "working" and active > now() - 180:
            status = "active"
        result.append(
            dict(
                id=uid,
                link=topic["link"],
                agent=topic["agent"],
                hosts=topic["hosts"].split(","),
                title=plan.get("title")
                or (topic["title"] if 0 < len(topic["title"]) <= 72 else "")
                or "New " + topic["agent"] + " thread",
                company=plan.get("company", "Sorting"),
                project=plan.get("project", "Awaiting review"),
                personal=plan.get("personal", False),
                summary=plan.get("summary", ""),
                tasks=plan.get("tasks", []),
                asks=asks,
                replies=sum(e["role"] == "reply" for e in events),
                last=last["ts"],
                active=active,
                status=status,
                pending=bool(pending),
                review=key(uid, status, last["id"]),
                error=last["role"] == "blocked",
            )
        )
    return result
