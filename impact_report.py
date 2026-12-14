"""Freeze a dated cohort, reconcile Git records, and export only account/period aggregates."""

from __future__ import annotations

import argparse
import csv
import json
import os
from collections import Counter
from datetime import date
from pathlib import Path

from benchmark import DAY, FIRST, FOLDER, LAST, OWNER, anon
from peers import atomic
from review_checks import SPANS


def read(path):
    return json.loads(path.read_text())


def history(path):
    archive = read(path)
    if isinstance(archive, list):  # wrangler --json export of the latest live day
        archive = json.loads(archive[0]["results"][0]["data"])
    archive = archive.get("archive", archive)
    return {d: dict(zip(archive["columns"], values, strict=True)) for d, *values in archive["rows"]}


def local_inputs(root):
    devices = []
    for names in (("git", "git-fast"), ("secondary-git",)):
        data = {}
        for name in names:
            path = root / (name + ".json")
            if path.exists():
                data.update(read(path))
        devices.append({k: v[0] for k, v in data.items() if str(FIRST) <= v[0] <= str(LAST)})
    if not all(devices):
        raise ValueError("Both machines need an identity-filtered Git export")
    primary_dev, secondary_dev = devices
    github = read(FOLDER / "github-git.json")
    refs = {}
    for name in ("primary", "secondary", "primary-index", "secondary-index"):
        if name.endswith("-index") and not (FOLDER / (name + ".json")).exists():
            continue
        for sha, v in read(FOLDER / (name + ".json")).items():
            if sha in refs:
                if refs[sha][3] != v[3]:
                    raise ValueError("Commit trees disagree")
                refs[sha][:3] = [max(x, y) for x, y in zip(refs[sha][:3], v[:3])]
            else:
                refs[sha] = v[:]
    for sha, d in primary_dev.items():
        if sha in secondary_dev and secondary_dev[sha] != d:
            raise ValueError("Local timestamp mismatch")
    for sha, d in (primary_dev | secondary_dev).items():
        if sha in github and github[sha][0] != d:
            raise ValueError("GitHub timestamp mismatch")
    return primary_dev, secondary_dev, github, refs


def evidence_bucket(sha, github, refs):
    # Mutually exclusive. Cached remote refs are weaker than a current GitHub search match.
    if sha in github:
        return "indexed"
    row = refs.get(sha)
    if not row:
        return "unresolved"
    if row[1]:
        return "trunk"
    if row[0]:
        return "remote"
    if row[2]:
        return "localBranch"
    return "unresolved"


def local_evidence(days, sources, start, end):
    primary_dev, secondary_dev, github, refs = sources
    keys = lambda data: {k for k, d in data.items() if start <= d <= end}
    b = keys(primary_dev)
    s = keys(secondary_dev)
    all_ids = b | s
    remote = {k for k, v in github.items() if start <= v[0] <= end}
    coverage = Counter(evidence_bucket(k, github, refs) for k in all_ids)
    daily = [v for k, v in days.items() if start <= k <= end]
    direct = lambda r: any(r.get(key, 0) > 0 for key in ("asks", "starts", "sent", "texts", "meet"))
    if len(daily) != (date.fromisoformat(end) - date.fromisoformat(start)).days + 1:
        raise ValueError("Archive is missing dates. Mark coverage gaps before comparing.")
    if len(all_ids) != sum(v["local"] for v in daily):
        raise ValueError("Local Git records and history have different cutoffs")
    return dict(
        primary=len(b),
        secondary=len(s),
        shared=len(b & s),
        total=len(all_ids),
        github=len(remote),
        githubOnly=len(remote - all_ids),
        indexed=coverage["indexed"],
        trunk=coverage["trunk"],
        remote=coverage["remote"],
        localBranch=coverage["localBranch"],
        unresolved=coverage["unresolved"],
        scanned=len(all_ids & refs.keys()),
        trees=len({refs[k][3] for k in all_ids & refs.keys()}),
        localDays=len({d for d in (primary_dev | secondary_dev).values() if start <= d <= end}),
        otherDays=sum(direct(r) for r in daily),
        corroborated=sum(r["proof"] >= 2 for r in daily),
        inputDays=sum(r["asks"] > 0 for r in daily),
        inputs=sum(r["asks"] for r in daily),
        meetingDays=sum(r["meet"] > 0 for r in daily),
        correspondenceDays=sum(bool(r["sent"] or r["texts"]) for r in daily),
        withoutMerge=sum(direct(r) and not r["merged"] for r in daily),
    )


def summarize(pulls, commits, start, end, public, check):
    ps = [p for p in pulls if start <= p["day"] <= end and (p["public"] or not public)]
    cc = [c for c in commits if start <= c[0] <= end and (c[2] or not public)]
    if len(ps) != check["prs"]:
        raise ValueError("PR count disagrees with independent search")
    if any(p["more"] and not p["approval"] for p in ps):
        raise ValueError("Inspect missing approval pages")
    if any(p["other"] != bool(p["approval"] or p["peer"]) for p in ps):
        raise ValueError("Actor flags disagree")
    by_day = Counter(p["day"] for p in ps)
    other = [p for p in ps if p["other"]]
    return dict(
        pr=len(ps),
        days=len(by_day),
        peak=max(by_day.values(), default=0),
        repos=len({p["repo"] for p in ps}),
        repoDays=len({(p["repo"], p["day"]) for p in ps}),
        commits=sum(c[3] for c in cc),
        active=len(set(by_day) | {c[0] for c in cc if c[3] > 0}),
        self=sum(p["selfMerged"] for p in ps),
        approvals=sum(bool(p["approval"]) for p in ps),
        outside=len(other),
        outsideDays=len({p["day"] for p in other}),
        help=check["help"],
    )


def account_row(login, origins):
    pulls = read(FOLDER / "pulls" / (login + ".json"))
    if any(p["author"] != anon(login.lower()) or (login != OWNER and not p["public"]) for p in pulls):
        raise ValueError("Unexpected account attribution or visibility")
    commits = read(FOLDER / "commits" / (login + ".json"))
    checks = read(FOLDER / "windows" / (login + ".json"))
    row = {"login": login, "origins": origins}
    for scope in ("public", "all") if login == OWNER else ("public",):
        row[scope] = [
            summarize(pulls, commits, str(a), str(b), scope == "public", checks[scope][i])
            for i, (a, b) in enumerate(SPANS)
        ]
    if login == OWNER:
        check = read(FOLDER / "owner-check.json")
        all_pr = row["all"][0]
        if (
            check["pulls"] != all_pr["pr"]
            or check["selfMerged"] != all_pr["self"]
            or check["withApprovals"] < all_pr["approvals"]
        ):
            raise ValueError("Recheck author, merger and approval data")
    return row


def compile_report(root, archive):
    if LAST >= date.today():
        raise ValueError("Use a complete review period")
    source = read(FOLDER / "cohort.json")
    if source["toDate"] != str(FIRST - DAY):
        raise ValueError("Selection and assessment overlap")
    origins = {name: [] for name in source["accounts"]}
    for project in source["repos"]:
        for login, count in project["top"]:
            origins[login].append([project["repo"], count])
    if OWNER in origins or not all(origins.values()):
        raise ValueError("Invalid cohort")
    a = history(archive)
    git = local_inputs(root)
    spans = [
        dict(
            start=str(x),
            end=str(y),
            length=(y - x).days + 1,
            local=local_evidence(a, git, str(x), str(y)),
        )
        for x, y in SPANS
    ]
    releases = read(FOLDER / "releases.json")
    association = read(FOLDER / "associations.json")
    lead = read(FOLDER / "timing.json")
    for j, site in enumerate(releases):
        if len(site["spans"]) != len(spans):
            raise ValueError("Incomplete release history")
        for i, row in enumerate(site["spans"]):
            links = association[j][i]
            if links["authorRevs"] != row["authored"] or links["combined"] > row["matched"]:
                raise ValueError("Revision attribution mismatch")
            row.update({k: links[k] for k in ("combined", "noPR")})
            if j == 0:
                row.update(lead[i])
    return dict(
        schema=1,
        releases=releases,
        spans=spans,
        selection=dict(
            start=source["fromDate"],
            end=source["toDate"],
            projects=[{k: r[k] for k in ("repo", "prs", "eligible")} for r in source["repos"]],
        ),
        owner=account_row(OWNER, []),
        peers=[account_row(k, v) for k, v in origins.items()],
    )


def export(report, folder):
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    atomic(folder / "result.json", report)
    data = (folder / "result.json").read_text()
    # One atomic statement. This is a separate snapshot from live score and review state.
    end = report["spans"][0]["end"]
    if end != date.fromisoformat(end).isoformat():
        raise ValueError("Invalid snapshot date")
    sql = "CREATE TABLE IF NOT EXISTS impact_reviews(end_day TEXT PRIMARY KEY, data TEXT NOT NULL);\n"
    sql += (
        "INSERT OR REPLACE INTO impact_reviews(end_day,data) VALUES('"
        + end
        + "','"
        + data.replace("'", "''")
        + "');\n"
    )
    if len(sql.encode()) > 95000:
        raise ValueError("Split into smaller D1 statements before import")
    (folder / "snapshot.sql").write_text(sql)
    with (folder / "comparison.csv").open("w", newline="") as out:
        w = csv.writer(out)
        fields = list(report["owner"]["all"][0])
        w.writerow(
            ["login", "selected_in", "max_selection_merges", "visibility", "start", "end", *fields]
        )
        for row in [report["owner"], *report["peers"]]:
            for scope in ["public", "all"]:
                if scope not in row:
                    continue
                for i, r in enumerate(row[scope]):
                    span = report["spans"][i]
                    w.writerow(
                        [
                            row["login"],
                            " / ".join(k for k, n in row["origins"]),
                            max((n for k, n in row["origins"]), default=0),
                            scope,
                            span["start"],
                            span["end"],
                            *[r[k] for k in fields],
                        ]
                    )
    with (folder / "local-evidence.csv").open("w", newline="") as out:
        w = csv.writer(out)
        fields = list(report["spans"][0]["local"])
        w.writerow(["start", "end", *fields])
        for s in report["spans"]:
            w.writerow([s["start"], s["end"], *[s["local"][k] for k in fields]])
    with (folder / "production.csv").open("w", newline="") as out:
        w = csv.writer(out)
        fields = list(report["releases"][0]["spans"][0])
        w.writerow(["site", "start", "end", *fields])
        for service in report["releases"]:
            for i, r in enumerate(service["spans"]):
                period = report["spans"][i]
                w.writerow(
                    [service["site"], period["start"], period["end"], *[r.get(k, "") for k in fields]]
                )
    print("Audited", len(report["peers"]), "peers.", len(data.encode()), "aggregate bytes.")
    for i, span in enumerate(report["spans"]):
        print(
            span["start"],
            span["end"],
            report["owner"]["public"][i],
            report["owner"]["all"][i],
            span["local"],
        )


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("history", type=Path)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--out", type=Path, default=FOLDER / "report")
    args = parser.parse_args()
    export(compile_report(args.history, args.archive), args.out)
