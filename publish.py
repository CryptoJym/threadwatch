"""Publish only the derived dashboard projection. Never send event bodies to Cloudflare."""

from contextlib import closing
import hashlib
import hmac
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request

import config
from journey import profile
from ledger import ROOT, connect, daily, date, dump, now, prior
import manager

ENDPOINT = config.publish_endpoint()


def snapshot(db, day):
    doc = dict(day=day, timezone=config.timezone_name(), threads=daily(db, day))
    if day == date():
        doc["sources"] = [
            dict(host=s["host"], at=s["ts"], adapters=json.loads(s["health"]))
            for s in db.execute("select * from sources order by host")
        ]
        row = db.execute("select * from receipts order by at desc limit 1").fetchone()
        doc["neon"] = dict(
            last=db.execute("select max(at) from receipts where count>0").fetchone()[0],
            retry=bool(row and row["error"]),
            queue=db.execute("select count(*) from jobs where day=?", (day,)).fetchone()[0],
            history=db.execute("select count(*) from jobs where day<?", (day,)).fetchone()[0],
        )
        # Unreviewed outcomes from earlier days stay visible until superseded or acknowledged.
        recent = db.execute(
            """select p.uid,p.day from plans p join
            (select uid,max(day) day from plans where day>=? group by uid) last using(uid,day)
            where p.day<? and json_extract(plan,'$.automated') is null and not exists
            (select 1 from events where uid=p.uid and day=?)""",
            (prior(2), day, day),
        ).fetchall()
        lookup = {r["uid"]: r["day"] for r in recent}
        doc["carry"] = []
        for prev in set(lookup.values()):
            for t in daily(db, prev):
                if lookup.get(t["id"]) != prev:
                    continue
                if t["status"] == "working" and now() - t["last"] >= 2700:
                    t["status"] = "stopped"
                    from sources import key

                    t["review"] = key(
                        t["id"],
                        "stopped",
                        db.execute(
                            "select id from events where uid=? order by ts desc,seq desc limit 1",
                            (t["id"],),
                        ).fetchone()[0],
                    )
                if t["status"] in ("stopped", "done"):
                    doc["carry"].append(dict(t, day=prev))
    profile(db, doc, ROOT)
    mgr = manager.projection(db, day)
    if mgr is not None:
        doc["manager"] = mgr
    return doc


def publish(doc):
    endpoint = ENDPOINT or config.publish_endpoint()
    if not endpoint:
        raise RuntimeError("Set THREADWATCH_ENDPOINT or publish_endpoint in config.json")
    ts = str(now())
    raw = dump(dict(doc, published=int(ts))).encode()
    headers = {
        "Content-Type": "application/json",
        "X-Time": ts,
        "User-Agent": "Threadwatch/1",
    }
    token = config.device_token()
    is_device_v1 = urllib.parse.urlsplit(endpoint).path.rstrip("/").endswith(
        "/api/v1/publish/device"
    )
    if token and is_device_v1:
        headers["Authorization"] = f"Bearer {token}"
    else:
        sig = hmac.new(
            (ROOT / "key").read_bytes().strip(), ts.encode() + b"." + raw, "sha256"
        ).hexdigest()
        headers["X-Signature"] = sig
    req = urllib.request.Request(
        endpoint,
        data=raw,
        headers=headers,
    )
    with urllib.request.urlopen(req, timeout=15) as r:
        wire = hashlib.sha256(raw).hexdigest()
        readback = r.headers.get("X-Threadwatch-SHA256")
        if "X-Signature" in headers:
            if r.status != 204 or readback != wire:
                raise RuntimeError("Dashboard readback mismatch")
        else:
            if r.status not in (200, 204) or (readback and readback != wire):
                raise RuntimeError("Dashboard readback mismatch")
        return int(ts), wire


def fingerprints(data):
    # Retain only identifiers, activity timestamps and hashes of confirmed rows.
    def digest(t):
        raw = json.dumps(t, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
        return hashlib.sha256(raw.encode()).hexdigest()

    return dump([[t["id"], t["active"], digest(t)] for t in data["threads"]])


def tick(db):
    db.execute(
        "create table if not exists verified_publications(day primary key, at int, hash, wire, fingerprints)"
    )
    days = [
        r[0]
        for r in db.execute(
            "select distinct day from events where day between ? and ? and day<>? order by day asc",
            (prior(7), date(), date()),
        )
    ]
    for day in [*days, date()]:
        with db:
            db.execute("begin immediate")
            data = snapshot(db, day)
        digest = hashlib.sha256(dump(data).encode()).hexdigest()
        old = db.execute(
            "select p.* from published p join verified_publications v using(day,hash) where day=?",
            (day,),
        ).fetchone()
        if old and old["hash"] == digest and (day != date() or now() - old["at"] < 60):
            continue
        try:
            at, wire = publish(data)
        except (OSError, RuntimeError) as exc:
            print(day, type(exc).__name__, getattr(exc, "code", "retry"), flush=True)
            continue
        with db:
            db.execute("insert or replace into published values(?,?,?)", (day, digest, now()))
            db.execute(
                "insert or replace into verified_publications values(?,?,?,?,?)",
                (day, at, digest, wire, fingerprints(data)),
            )
    with db:
        db.execute(
            "update events set body='' where day<? and body!='' and day not in (select day from jobs)",
            (prior(8),),
        )


if __name__ == "__main__":
    os.umask(0o077)
    with closing(connect()) as db:
        while True:
            try:
                tick(db)
            except (OSError, RuntimeError) as exc:
                print(date(), type(exc).__name__, getattr(exc, "code", "retry"), flush=True)
            time.sleep(8)
