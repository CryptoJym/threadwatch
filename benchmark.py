"""Point-in-time, read-only benchmark. Only aggregated results are meant for the dashboard."""

from __future__ import annotations

import hashlib
import json
import os
import sys
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from peers import BOT, OWNER, PROJECTS, atomic, gql

ROOT = Path(os.environ.get("REVIEW_DIR", Path.home() / ".local/share/threadwatch/review"))
DAY = timedelta(days=1)
LAST = date.fromisoformat(
    os.environ.get("REVIEW_END", (datetime.now(timezone.utc).date() - DAY).isoformat())
)
FIRST = LAST - 83 * DAY
SELECT = FIRST - 28 * DAY
FOLDER = ROOT / str(LAST)


def anon(v):
    return hashlib.sha256(str(v).encode()).hexdigest()[:24]


def account(actor):
    if not actor or actor.get("__typename") != "User" or BOT.search(actor.get("login", "")):
        return None
    return actor["login"]


def safe(actor):
    p = account(actor)
    return anon(p.lower()) if p else None


def get(path, fn):
    if path.exists():
        return json.loads(path.read_text())
    val = fn()
    atomic(path, val)
    return val


def prquery(query, fields, cursor=None, limit=75):
    req = (
        "search(type:ISSUE,query:"
        + json.dumps(query)
        + ",first:"
        + str(limit)
        + ",after:"
        + json.dumps(cursor)
        + "){issueCount pageInfo{hasNextPage endCursor}nodes{...on PullRequest{id "
        + fields
        + "}}}"
    )
    return gql(req)["search"]


def collect(query, fields, first, last, fn, limit=75):
    """Split GitHub's capped search and require complete records. Never record private names."""

    def formatted(v):
        return v.isoformat() + "Z" if isinstance(v, datetime) else v.isoformat()

    q = "is:pr is:merged " + query + " merged:" + formatted(first) + ".." + formatted(last)
    cursor = None
    rows = {}
    while True:
        page = FOLDER / "pages" / (anon((q, fields, cursor, limit, "v2")) + ".json")

        def loadpage():
            data = prquery(q, fields, cursor, limit)
            records = {}
            if data["issueCount"] <= 1000:
                for raw in data["nodes"]:
                    if not raw or not raw.get("id"):
                        raise ValueError("inaccessible result")
                    records[anon(raw["id"])] = fn(raw)
            return [data["issueCount"], data["pageInfo"], records]

        total, info, results = get(page, loadpage)
        if total > 1000:
            if first == last and not isinstance(first, datetime):
                first = datetime.combine(first, datetime.min.time())
                last = first + DAY - timedelta(seconds=1)
            if first >= last:
                raise ValueError("search cap at one second")
            step = timedelta(seconds=1) if isinstance(first, datetime) else DAY
            m = first + ((last - first) // step // 2) * step
            l = collect(query, fields, first, m, fn, limit)
            r = collect(query, fields, m + step, last, fn, limit)
            if set(l) & set(r) or len(l) + len(r) != total:
                raise ValueError("cross-window mismatch")
            return {**l, **r}
        rows.update(results)
        if not info["hasNextPage"]:
            if len(rows) != total:
                raise ValueError(f"Expected {total}, saw {len(rows)}")
            return rows
        cursor = info["endCursor"]


def leaders():
    detail = []
    for repo in PROJECTS:
        path = FOLDER / "selection" / (repo.replace("/", "-") + ".json")

        def fetch():
            objs = collect(
                "is:public repo:" + repo,
                "author{__typename login} mergedAt",
                SELECT,
                FIRST - DAY,
                lambda r: account(r["author"]),
                100,
            )
            accounts = Counter(a for a in objs.values() if a and a.lower() != OWNER.lower())
            names = sorted(accounts, key=lambda login: (-accounts[login], login.lower()))[:5]
            return dict(
                repo=repo,
                prs=len(objs),
                eligible=len(accounts),
                top=[[name, accounts[name]] for name in names],
            )

        row = get(path, fetch)
        detail.append(row)
        print(repo, row["prs"], row["top"], flush=True)
    logins = sorted({k for d in detail for k, n in d["top"]}, key=str.lower)
    data = dict(fromDate=str(SELECT), toDate=str(FIRST - DAY), repos=detail, accounts=logins)
    atomic(FOLDER / "cohort.json", data)
    return data


def prinfo(row):
    author = safe(row.get("author"))
    reviewer = safe(row.get("mergedBy"))
    if not author:
        raise ValueError("unexpected author")
    approval = next(
        (
            safe(r.get("author"))
            for r in row["reviews"]["nodes"]
            if r
            and r.get("submittedAt")
            and r["submittedAt"] <= row["mergedAt"]
            and safe(r.get("author")) not in (None, author)
        ),
        None,
    )
    repo = row["repository"]
    age = (
        datetime.fromisoformat(row["mergedAt"]) - datetime.fromisoformat(row["createdAt"])
    ).total_seconds()
    return dict(
        day=row["mergedAt"][:10],
        author=author,
        peer=reviewer if reviewer != author else None,
        selfMerged=reviewer == author,
        approval=approval,
        other=bool(approval or (reviewer and reviewer != author)),
        more=row["reviews"]["totalCount"] > len(row["reviews"]["nodes"]),
        public=repo["visibility"] == "PUBLIC",
        repo=anon(repo["id"]),
        age=int(age),
    )


FIELDS = """mergedAt createdAt author{__typename login} mergedBy{__typename login} repository{id visibility}
reviews(first:8,states:[APPROVED]){totalCount nodes{author{__typename login} submittedAt}}"""


def pull(login):
    query = "author:" + login + (" is:public" if login != OWNER else "")

    def fetch():
        rr = collect(query, FIELDS, FIRST, LAST, prinfo, 90)
        for r in rr.values():
            if (
                not str(FIRST) <= r["day"] <= str(LAST)
                or r["author"] != anon(login.lower())
                or (not r["public"] and login != OWNER)
            ):
                raise ValueError("attribution")
        return list(rr.values())

    return get(FOLDER / "pulls" / (login + ".json"), fetch)


def profile(login, a, b):
    query = (
        "user(login:"
        + json.dumps(login)
        + '){login contributionsCollection(from:"'
        + str(a)
        + 'T00:00:00Z",to:"'
        + str(b)
        + 'T23:59:59Z"){totalCommitContributions commitContributionsByRepository(maxRepositories:100){repository{id visibility} contributions(first:100){nodes{occurredAt commitCount}}}}}'
    )
    data = gql(query)["user"]
    if data["login"].lower() != login.lower():
        raise ValueError("login")
    src = data["contributionsCollection"]
    rows = []
    for item in src["commitContributionsByRepository"]:
        for node in item["contributions"]["nodes"]:
            d = node["occurredAt"][:10]
            rows.append(
                [
                    d,
                    anon(item["repository"]["id"]),
                    int(item["repository"]["visibility"] == "PUBLIC"),
                    node["commitCount"],
                ]
            )
    if sum(r[3] for r in rows) != src["totalCommitContributions"] or any(
        not str(a) <= r[0] <= str(b) for r in rows
    ):
        if a >= b:
            raise ValueError("commit contribution coverage")
        m = a + (b - a) // 2
        return profile(login, a, m) + profile(login, m + DAY, b)
    return rows


def main():
    os.umask(0o077)
    if gql("viewer{login}")["viewer"]["login"] != OWNER:
        raise ValueError("viewer mismatch")
    op = sys.argv[1]
    if op == "select":
        return leaders()
    if op == "owner":
        names = [OWNER]
    elif op == "peers":
        allowed = json.loads((FOLDER / "cohort.json").read_text())["accounts"]
        names = sys.argv[2:] or allowed
        if set(names) - set(allowed):
            raise ValueError("Not in the selected group")
    else:
        raise ValueError("select, owner, or peers [logins]")
    for login in names:
        try:
            val = get(FOLDER / "commits" / (login + ".json"), lambda: profile(login, FIRST, LAST))
            print(
                login,
                "commits",
                sum(n for d, r, p, n in val),
                sum(n * p for d, r, p, n in val),
                flush=True,
            )
            rr = pull(login)
            print(
                login,
                "PRs",
                len(rr),
                sum(r["public"] for r in rr),
                "outside",
                sum(r["other"] for r in rr),
                "review",
                sum(bool(r["approval"]) for r in rr),
                flush=True,
            )
        except Exception as exc:
            print("failed", login, type(exc).__name__, str(exc)[:135], flush=True)


if __name__ == "__main__":
    main()
