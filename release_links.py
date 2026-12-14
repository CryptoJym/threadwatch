"""Check for GitHub PR associations on the exact site revisions recorded as deployed."""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path
from urllib.parse import quote

import config
from benchmark import FIRST, FOLDER, LAST, anon, get
from peers import atomic, gql
from release_evidence import SITES
from review_checks import SPANS
from sources import key


def list_production(repo, environment):
    output = {}
    page = 0
    while True:
        page += 1
        rel = (
            "repos/"
            + repo
            + "/deployments?environment="
            + quote(environment, safe="")
            + "&per_page=100&page="
            + str(page)
        )
        rows = json.loads(
            subprocess.check_output(
                [config.gh_bin(), "api", rel, "--jq", "[.[]|[.created_at,.sha,.environment]]"],
                timeout=80,
            )
        )
        for created, sha, env in rows:
            if not str(FIRST) <= created[:10] <= str(LAST):
                continue
            if env != environment:
                raise ValueError("Wrong deployment group")
            output[(created, key("git", sha))] = sha
        if len(rows) < 100 or rows[-1][0][:10] < str(FIRST):
            break
    return output


def associated(repo, oids):
    owner, name = repo.split("/")
    q = "repository(owner:" + json.dumps(owner) + ",name:" + json.dumps(name) + "){"
    for i, oid in enumerate(oids):
        q += (
            " r"
            + str(i)
            + ":object(oid:"
            + json.dumps(oid)
            + "){...on Commit{oid associatedPullRequests(first:20){totalCount nodes{mergedAt author{login}}}}}"
        )
    nodes = gql(q + "}")["repository"]
    out = {}
    for row in nodes.values():
        if not row:
            raise ValueError("missing deployment commit")
        prs = row["associatedPullRequests"]
        if len(prs["nodes"]) != prs["totalCount"]:
            raise ValueError("check more PRs")
        out[key("git", row["oid"])] = [r["mergedAt"] for r in prs["nodes"] if r["mergedAt"]]
    return out


def main(root):
    os.umask(0o077)
    local = set()
    for name in ["git", "git-fast", "secondary-git"]:
        p = root / (name + ".json")
        if p.exists():
            local.update(json.loads(p.read_text()))
    results = []
    for site, repo, env in SITES:
        records = json.loads((FOLDER / "release-pages" / (anon(repo) + ".json")).read_text())
        all_ids = list_production(repo, env)
        if set(all_ids) != {
            (r["created"], r["sha"]) for r in records if str(FIRST) <= r["created"][:10] <= str(LAST)
        }:
            raise ValueError("REST and graph differ")
        rows = {}
        for r in sorted(
            (
                r
                for r in records
                if r["success"] and str(FIRST) <= r["created"][:10] and r["success"][:10] <= str(LAST)
            ),
            key=lambda r: r["success"],
        ):
            rows.setdefault(r["sha"], r)
        links = {}
        oids = sorted({all_ids[r["created"], h] for h, r in rows.items()})
        for pos in range(0, len(oids), 18):
            chunk = oids[pos : pos + 18]
            links.update(
                get(FOLDER / "release-links" / (anon(chunk) + ".json"), lambda: associated(repo, chunk))
            )
        spans = []
        for a, b in SPANS:
            sample = {
                k: r
                for k, r in rows.items()
                if str(a) <= r["created"][:10] and r["success"][:10] <= str(b) and r["owner"]
            }
            agg = dict(
                combined=sum(h in local for h in sample),
                authorRevs=len(sample),
                noPR=sum(not links[h] for h in sample),
                noMergedAtRelease=sum(
                    not any(stamp <= r["success"] for stamp in links[h]) for h, r in sample.items()
                ),
            )
            print(site, a, b, agg, flush=True)
            spans.append(agg)
        results.append(spans)
    atomic(FOLDER / "associations.json", results)


if __name__ == "__main__":
    import sys

    main(Path(sys.argv[1]))
