"""Optional production deployment sample. Count one successful production revision per configured site and SHA."""

from __future__ import annotations

import json
import os
from pathlib import Path
import sys

from benchmark import FIRST, FOLDER, OWNER, anon, get
import config
from peers import atomic, gql, resolve_owner
from review_checks import SPANS
from sources import key

# Configured via ~/.config/threadwatch/config.json -> "release_sites":
# [{"site": "Main app", "repo": "org/repo", "environment": "Production"}]
SITES = config.release_sites()


def events(site, repo, environment, owner=None):
    who = owner or OWNER or resolve_owner()
    org, name = repo.split("/")
    query = (
        "repository(owner:" + json.dumps(org) + ",name:" + json.dumps(name) + "){deployments(first:75,"
        "orderBy:{field:CREATED_AT,direction:DESC},after:CURSOR){pageInfo{endCursor hasNextPage} "
        "nodes{id createdAt environment statuses(first:20){totalCount nodes{state createdAt}} "
        "commit{oid author{user{login}}}}}}"
    )
    rows = {}
    cursor = None
    while True:

        def fetch():
            val = gql(query.replace("CURSOR", json.dumps(cursor)))["repository"]["deployments"]
            seen = {}
            for row in val["nodes"]:
                if row["environment"] != environment:
                    continue
                if row["statuses"]["totalCount"] > len(row["statuses"]["nodes"]):
                    raise ValueError("truncated statuses")
                c = row["commit"] or {}
                login = ((c.get("author") or {}).get("user") or {}).get("login")
                status = row["statuses"]["nodes"]
                success = min((s["createdAt"] for s in status if s["state"] == "SUCCESS"), default=None)
                seen[anon(row["id"])] = dict(
                    created=row["createdAt"],
                    success=success,
                    sha=key("git", c["oid"]) if c.get("oid") else None,
                    owner=bool(login and login.lower() == who.lower()),
                    failed=any(s["state"] in ("FAILURE", "ERROR") for s in status),
                )
            oldest = min((r["createdAt"][:10] for r in val["nodes"]), default=None)
            return [oldest, val["pageInfo"], seen]

        oldest, info, page = get(
            FOLDER / "release-pages" / (anon((repo, environment, cursor)) + ".json"), fetch
        )
        rows.update(page)
        print(site, "created through", oldest, "primary attempts", len(rows), flush=True)
        if not oldest or oldest < str(FIRST) or not info["hasNextPage"]:
            break
        cursor = info["endCursor"]
    return list(rows.values())


def summarize(rows, ids, merge_days, start, end):
    eligible = [row for row in rows if start <= row["created"][:10] <= end]
    success = [row for row in eligible if row["success"] and row["success"][:10] <= end]
    unique = {}
    for row in sorted(success, key=lambda r: r["success"]):
        if row["sha"]:
            unique.setdefault(row["sha"], row)
    days = {r["success"][:10] for r in unique.values()}
    local = [r for r in unique.values() if r["sha"] in ids]
    return dict(
        attempts=len(eligible),
        success=len(success),
        unique=len(unique),
        days=len(days),
        noMergeDays=len(days - merge_days),
        matched=len(local),
        authored=sum(r["owner"] for r in unique.values()),
        ownerNoMerge=sum(r["owner"] and r["success"][:10] not in merge_days for r in unique.values()),
        unmatched=sum(not r["sha"] for r in success),
        failed=sum(r["failed"] and not r["success"] for r in eligible),
    )


def main(root):
    os.umask(0o077)
    who = resolve_owner()
    ids = set()
    for n in ("git", "git-fast", "secondary-git"):
        f = root / (n + ".json")
        if f.exists():
            ids.update(json.loads(f.read_text()))
    merge_days = {p["day"] for p in json.loads((FOLDER / "pulls" / (who + ".json")).read_text())}
    report = []
    for site, repo, env in SITES:
        rows = get(
            FOLDER / "release-pages" / (anon(repo) + ".json"),
            lambda s=site, r=repo, e=env: events(s, r, e, owner=who),
        )
        sample = [summarize(rows, ids, merge_days, str(a), str(b)) for a, b in SPANS]
        for item in sample:
            print(site, item, flush=True)
        report.append(dict(site=site, repo=repo, spans=sample))
    atomic(FOLDER / "releases.json", report)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
