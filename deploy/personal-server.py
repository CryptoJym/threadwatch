#!/usr/bin/env python3
"""Read-only local single-owner server for your personal Threadwatch SQLite ledger.

Serves the built dashboard from dist/public/threads/ directly against any local
Threadwatch home directory (`~/.local/share/threadwatch` or `--home`), reading
`local.sqlite` strictly in `?mode=ro` (zero writes or lock contention with a live
collector) and persisting your 1-tap review & quality stamps in a separate sidecar
JSON file (`--state-file`).
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from datetime import date as Day
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
from pathlib import Path
import sqlite3
import sys
import urllib.parse

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

import chronicle  # noqa: E402
import config  # noqa: E402
import journey  # noqa: E402
import ledger  # noqa: E402
import manager  # noqa: E402
from sources import key as review_key  # noqa: E402


def open_readonly(db_path: Path) -> sqlite3.Connection:
    uri = f"file:{urllib.parse.quote(str(db_path.resolve()))}?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=15, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def list_days(conn: sqlite3.Connection) -> list[str]:
    rows = conn.execute(
        "SELECT DISTINCT day FROM events WHERE day IS NOT NULL ORDER BY day DESC LIMIT 366"
    ).fetchall()
    return [str(r[0]) for r in rows if r[0]]


def table_exists(conn: sqlite3.Connection, name: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)
    ).fetchone()
    return bool(row)


def detect_timezone() -> str:
    tz = config.timezone_name()
    if tz and tz != "UTC":
        return tz
    try:
        link = Path("/etc/localtime").resolve()
        parts = link.parts
        if "zoneinfo" in parts:
            return "/".join(parts[parts.index("zoneinfo") + 1 :])
    except OSError:
        pass
    return tz or "UTC"


def readonly_snapshot(conn: sqlite3.Connection, day: str, root: Path) -> dict:
    """Build a full dashboard projection using strictly READ-ONLY queries."""
    threads = ledger.daily(conn, day)
    today_day = ledger.date()
    doc: dict = {
        "day": day,
        "timezone": detect_timezone(),
        "published": int(ledger.now()),
        "threads": threads,
    }

    if day == today_day:
        if table_exists(conn, "sources"):
            doc["sources"] = [
                {"host": s["host"], "at": s["ts"], "adapters": json.loads(s["health"])}
                for s in conn.execute("SELECT host, ts, health FROM sources ORDER BY host")
            ]
        if table_exists(conn, "receipts") and table_exists(conn, "jobs"):
            last_rec = conn.execute("SELECT error FROM receipts ORDER BY at DESC LIMIT 1").fetchone()
            last_ok = conn.execute("SELECT max(at) FROM receipts WHERE count > 0").fetchone()[0]
            doc["neon"] = {
                "last": last_ok,
                "retry": bool(last_rec and last_rec["error"]),
                "queue": conn.execute("SELECT count(*) FROM jobs WHERE day=?", (day,)).fetchone()[0],
                "history": conn.execute("SELECT count(*) FROM jobs WHERE day<?", (day,)).fetchone()[0],
            }
        # Unreviewed carry-over outcomes from prior 2 days
        if table_exists(conn, "plans"):
            recent = conn.execute(
                """SELECT p.uid, p.day FROM plans p JOIN
                (SELECT uid, max(day) day FROM plans WHERE day>=? GROUP BY uid) last USING(uid, day)
                WHERE p.day<? AND json_extract(plan, '$.automated') IS NULL AND NOT EXISTS
                (SELECT 1 FROM events WHERE uid=p.uid AND day=?)""",
                (ledger.prior(2), day, day),
            ).fetchall()
            lookup = {r["uid"]: r["day"] for r in recent}
            carry = []
            for prev in set(lookup.values()):
                for t in ledger.daily(conn, prev):
                    if lookup.get(t["id"]) != prev:
                        continue
                    if t["status"] == "working" and ledger.now() - t["last"] >= 2700:
                        t["status"] = "stopped"
                        ev = conn.execute(
                            "SELECT id FROM events WHERE uid=? ORDER BY ts DESC, seq DESC LIMIT 1",
                            (t["id"],),
                        ).fetchone()
                        if ev:
                            t["review"] = review_key(t["id"], "stopped", ev["id"])
                    if t["status"] in ("stopped", "done"):
                        carry.append(dict(t, day=prev))
            doc["carry"] = carry

    # Read league file for the day (or most recent available league file for live today)
    league_data = None
    league_path = root / "league" / f"{day}.json"
    if not league_path.exists() and (root / "league").is_dir():
        candidates = sorted((root / "league").glob("*.json"))
        if candidates and day == today_day:
            league_path = candidates[-1]
    entry = None
    if league_path.exists():
        try:
            parsed = json.loads(league_path.read_text(encoding="utf-8"))
            if parsed.get("boards", {}).get("public"):
                league_data = parsed
                doc["league"] = parsed
                entry = next(
                    (r for r in parsed["boards"]["public"] if r.get("key") == "public"),
                    None,
                )
        except (OSError, ValueError, TypeError, KeyError):
            pass

    # Pure read-only chronicle & journey summary (zero DB writes!)
    score = journey.work_points(threads)
    bonus = 10 * int(entry.get("beaten", 0)) if entry else 0
    data, sync = chronicle.load(root, day)

    first = day
    if table_exists(conn, "journey"):
        has_breakdown = table_exists(conn, "activity_breakdown")
        row_min = conn.execute("SELECT min(day) FROM journey").fetchone()[0]
        if row_min:
            first = row_min
        sql = (
            "SELECT day, xp, bonus, counts FROM journey LEFT JOIN activity_breakdown USING(day) WHERE day<=?"
            if has_breakdown
            else "SELECT day, xp, bonus, NULL as counts FROM journey WHERE day<=?"
        )
        for d, xp, jbonus, raw in conn.execute(sql, (day,)):
            row = data[d]
            for field in (*chronicle.AGENTS, "starts", "steps", "tasks"):
                row.pop(field, None)
            if raw:
                try:
                    row.update(json.loads(raw))
                except ValueError:
                    pass
            row["xp"] = int(xp or 0)
            row["bonus"] = int(jbonus or 0)

    # Overlay live metrics for the requested day in memory
    cur_row = data[day]
    for field in (*chronicle.AGENTS, "starts", "steps", "tasks"):
        cur_row.pop(field, None)
    cur_row.update(chronicle.metrics(threads))
    cur_row["xp"] = max(int(cur_row.get("xp", 0)), score)
    cur_row["bonus"] = max(int(cur_row.get("bonus", 0)), bonus)

    for d, row in data.items():
        row["asks"] = sum(row[k] for k in chronicle.AGENTS)
        if "xp" not in row:
            row["xp"] = row["asks"] + 3 * row["steps"]
        direct_sig = (row["asks"] or row["starts"], row["sent"] or row["texts"], row["meet"])
        output_sig = row["github"] or row["commits"] or row["local"]
        row["direct"] = int(any(direct_sig))
        row["proof"] = sum(bool(v) for v in (*direct_sig, output_sig))
        row["active"] = int(row["proof"] > 0)

    today_obj = Day.fromisoformat(day)
    active = [d for d, row in data.items() if row["active"]]
    direct = [d for d, row in data.items() if row["direct"]]
    current_streak, longest_streak, best_end = chronicle.run(active, today_obj)
    direct_run, _, _ = chronicle.run(direct, today_obj)
    total_work = sum(r["xp"] for r in data.values())
    total_bonus = sum(r["bonus"] for r in data.values())

    record_level = 1
    if table_exists(conn, "journey"):
        rec = conn.execute("SELECT max(level) FROM journey WHERE day<=?", (day,)).fetchone()[0]
        if rec:
            record_level = int(rec)
    level = max(record_level, 1 + (total_work + total_bonus) // 1000)

    league_login = ""
    if league_data:
        league_login = str((league_data.get("rows", {}).get("public") or {}).get("login") or "")
    owner_login = config.owner_login() or league_login or "owner"
    display_name = config.display_name() or (owner_login if owner_login != "owner" else "Personal Deck")

    doc["player"] = {
        "work": total_work,
        "bonus": total_bonus,
        "xp": total_work + total_bonus,
        "dayBonus": data[day]["bonus"],
        "dayXP": data[day]["xp"],
        "first": min((d for d, r in data.items() if r["xp"]), default=day),
        "streak": current_streak,
        "longest": longest_streak,
        "bestEnd": best_end,
        "activeDays": len(active),
        "directDays": len(direct),
        "directStreak": direct_run,
        "withoutCommits": sum(not (data[d]["commits"] or data[d]["local"]) for d in active),
        "corroborated": sum(r["proof"] >= 2 for r in data.values()),
        "last": max(active, default=None),
        "level": level,
        "name": display_name,
        "login": owner_login,
        "avatar": config.avatar_url(),
    }

    if day == today_day:
        doc["archive"] = {
            "columns": list(chronicle.FIELDS),
            "rows": [[d, *(r[k] for k in chronicle.FIELDS)] for d, r in sorted(data.items())],
            "tracking": first,
            "sync": sync,
        }

    # Include standing Neon manager projection if manager tables exist
    if table_exists(conn, "daily_scorecards"):
        try:
            mgr = manager.projection(conn, day)
            if mgr is not None:
                doc["manager"] = mgr
        except sqlite3.Error:
            pass

    return doc


def load_sidecar(path: Path) -> dict:
    if path.is_file():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return {
                    "seen": list(data.get("seen") or []),
                    "stamps": dict(data.get("stamps") or {}),
                }
        except (OSError, ValueError):
            pass
    return {"seen": [], "stamps": {}}


def save_sidecar(path: Path, state: dict) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(state, indent=2), encoding="utf-8")
        tmp.replace(path)
    except OSError:
        pass


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Serve Threadwatch locally in strict read-only mode against your personal SQLite ledger."
    )
    parser.add_argument("--home", default=str(ledger.ROOT), help="Threadwatch home directory containing local.sqlite")
    parser.add_argument("--db", default="", help="Optional explicit path to local.sqlite")
    parser.add_argument("--public-dir", default=str(REPO_ROOT / "dist" / "public"), help="Built dist/public directory")
    parser.add_argument("--state-file", default="", help="Optional sidecar JSON file for review/quality stamps")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=6195, help="Bind port (default: 6195)")
    args = parser.parse_args()

    home_dir = Path(args.home).expanduser().resolve()
    db_path = Path(args.db).expanduser().resolve() if args.db else (home_dir / "local.sqlite")
    if not db_path.is_file():
        print(f"SQLite ledger not found at {db_path}. Run `npm run preview` for synthetic preview.", file=sys.stderr)
        sys.exit(1)

    public_dir = Path(args.public_dir).expanduser().resolve()
    if not (public_dir / "threads" / "index.html").is_file():
        print(f"Built dashboard not found in {public_dir}/threads/. Run `npm run build` first.", file=sys.stderr)
        sys.exit(1)

    state_path = (
        Path(args.state_file).expanduser().resolve()
        if args.state_file
        else Path.home() / ".config" / "threadwatch" / "atelier-state.json"
    )
    sidecar = load_sidecar(state_path)
    seen_ids: set[str] = set(sidecar["seen"])
    quality_stamps: dict[str, str] = dict(sidecar["stamps"])
    origin = f"http://{args.host}:{args.port}"

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *a):
            return

        def send_json(self, obj, status=200):
            raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            if path in ("", "/", "/threads"):
                self.send_response(302)
                self.send_header("Location", "/threads/")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if path == "/healthz":
                self.send_json({"ok": True, "multiuser": False, "mode": "personal-live"})
                return
            if path == "/api/threads/quality":
                self.send_json({"stamps": quality_stamps})
                return
            if path == "/api/threads/impact":
                review_dir = home_dir / "review"
                files = sorted(review_dir.glob("*.json")) if review_dir.is_dir() else []
                if not files:
                    self.send_json({"error": "No completed review"}, 404)
                    return
                try:
                    self.send_json(json.loads(files[-1].read_text(encoding="utf-8")))
                except (OSError, ValueError):
                    self.send_json({"error": "Unavailable"}, 500)
                return
            if path == "/api/threads":
                qs = urllib.parse.parse_qs(parsed.query)
                conn = open_readonly(db_path)
                try:
                    days = list_days(conn)
                    if not days:
                        self.send_json({"error": "No activity recorded yet"}, 404)
                        return
                    day = (qs.get("day") or [days[0]])[0]
                    if day not in days:
                        self.send_json({"error": "No activity for that day"}, 404)
                        return
                    doc = readonly_snapshot(conn, day, home_dir)
                    doc["days"] = days
                    doc["seen"] = sorted(seen_ids)
                    self.send_json(doc)
                finally:
                    conn.close()
                return

            rel = path.lstrip("/")
            if rel.endswith("/"):
                rel += "index.html"
            target = (public_dir / rel).resolve()
            if not str(target).startswith(str(public_dir)) or not target.is_file():
                self.send_json({"error": "Not found"}, 404)
                return
            ctype, _ = mimetypes.guess_type(str(target))
            raw = target.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", ctype or "application/octet-stream")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header(
                "Content-Security-Policy",
                "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                "img-src 'self' data: https://avatars.githubusercontent.com https://github.com; "
                "font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
            )
            self.end_headers()
            self.wfile.write(raw)

        def do_POST(self):
            parsed = urllib.parse.urlsplit(self.path)
            if parsed.path not in ("/api/threads/review", "/api/threads/quality"):
                self.send_json({"error": "Not found"}, 404)
                return
            req_origin = self.headers.get("Origin") or ""
            # Allow localhost / 127.0.0.1 loopback origin (including SSH port forwards)
            if not (req_origin.startswith("http://127.0.0.1:") or req_origin.startswith("http://localhost:")):
                self.send_json({"error": "Invalid origin"}, 403)
                return
            length = int(self.headers.get("Content-Length") or 0)
            try:
                body = json.loads(self.rfile.read(length) or b"{}")
            except ValueError:
                self.send_json({"error": "Invalid JSON"}, 400)
                return
            if parsed.path == "/api/threads/review":
                rid = str(body.get("id") or "")
                seen = body.get("seen")
                if len(rid) != 24 or not isinstance(seen, bool):
                    self.send_json({"error": "Invalid review"}, 400)
                    return
                if seen:
                    seen_ids.add(rid)
                else:
                    seen_ids.discard(rid)
                save_sidecar(state_path, {"seen": sorted(seen_ids), "stamps": quality_stamps})
                self.send_json({"ok": True})
                return

            tid = str(body.get("id") or "").strip()
            rating = str(body.get("rating") or "").strip()
            if not tid or len(tid) > 128 or rating not in ("", "craft", "solid", "rework"):
                self.send_json({"error": "Invalid quality rating"}, 400)
                return
            if rating:
                quality_stamps[tid] = rating
            else:
                quality_stamps.pop(tid, None)
            save_sidecar(state_path, {"seen": sorted(seen_ids), "stamps": quality_stamps})
            self.send_json({"ok": True, "stamps": quality_stamps})

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"Threadwatch personal LIVE server running at {origin}/threads/ (read-only: {db_path})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
