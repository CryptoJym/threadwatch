"""Refresh supplemental work evidence independently from the six-second agent collectors."""

from collections import Counter
from datetime import date as Day, timedelta
import json
import os
import subprocess
import sys
import time

import config
from github_past import contribution
from ledger import ROOT, date, dump, prior
from peers import atomic, gql, merged, resolve_owner
from signals import collaboration, sent
from sources import stamp


def github_window():
    owner = resolve_owner()
    today = Day.fromisoformat(date())
    start = today - timedelta(days=27)
    # Include the next UTC date when looking up late-evening local merges.
    end = today + timedelta(days=1)
    raw = gql(
        'viewer{login contributionsCollection(from:"'
        + str(start)
        + 'T00:00:00Z",to:"'
        + str(today)
        + 'T23:59:59Z"){contributionCalendar{weeks{contributionDays{date contributionCount}}}}}'
    )["viewer"]
    if raw["login"].lower() != owner.lower():
        raise ValueError("Unexpected account")
    values = {
        d["date"]: d["contributionCount"]
        for w in raw["contributionsCollection"]["contributionCalendar"]["weeks"]
        for d in w["contributionDays"]
        if str(start) <= d["date"] <= str(today)
    }
    commits = contribution(start, today)
    changes = merged("author:" + owner, str(start), str(end), "mergedAt")
    prs = Counter(date(stamp(p["mergedAt"])) for p in changes)
    return dict(github=values, commits=commits, merged=prs)


def refresh(side):
    f = ROOT / (side + ".json")
    pack = json.loads(f.read_text()) if f.exists() else dict(days={}, sync={})
    if side == "github":
        fields = github_window()
    else:
        cfg_path = ROOT / "rebuild/private.json"
        cfg = json.loads(cfg_path.read_text()) if cfg_path.exists() else {}
        fields = {"sent": sent(cfg, apple=False)} if cfg else {}
        try:
            fields["texts"] = collaboration(int(time.time()) - 28 * 86400)
        except Exception as e:
            print("Messages", type(e).__name__, flush=True)
    for field, bydate in fields.items():
        for d, n in bydate.items():
            if d >= prior(27) and d <= date() and n > 0:
                pack["days"].setdefault(d, {})[field] = n
        pack["sync"][field] = int(time.time())
    atomic(f, pack)
    hub = config.hub_host()
    if side == "github" and hub:
        # Move only daily aggregate counts when forwarding from a secondary machine.
        subprocess.run(
            [
                "ssh",
                "-o",
                "BatchMode=yes",
                "-o",
                "ConnectTimeout=12",
                hub,
                "set -e; umask 077; cd ~/.local/share/threadwatch; cat >github.partial; mv github.partial github.json",
            ],
            input=dump(pack).encode(),
            check=True,
            timeout=40,
        )
    print(side, date(), "updated", len(pack["days"]), "days", flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    side = sys.argv[1] if len(sys.argv) > 1 else "github"
    while True:
        try:
            refresh(side)
            delay = 3600 if side == "github" else 900
        except Exception as exc:
            print(side, type(exc).__name__, flush=True)
            delay = 180
        if "--once" in sys.argv:
            break
        time.sleep(delay)
