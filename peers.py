"""Compare account activity in open-source projects without retrieving private repo names or PR text."""

from collections import Counter
from datetime import date as Date, datetime, timedelta, timezone
import json
import re
import subprocess
import time

import config
from ledger import ROOT, dump, now

PROJECTS = config.league_projects()
OWNER = config.owner_login()
BOT = re.compile(
    r"(?:\[bot\]|[-_](?:ro)?bot$|^bot[-_]|dependabot|^renovate|^github-actions|^copilot$|^coderabbit|^claude-code$)",
    re.I,
)


def utc_day():
    return datetime.now(timezone.utc).date()


def dates(end, days=7):
    return [(end - timedelta(days=d)).isoformat() for d in reversed(range(days))]


def atomic(target, value):
    target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    temp = target.with_suffix(".partial")
    temp.write_text(dump(value))
    temp.replace(target)


def gql(query):
    gh = config.gh_bin()
    for attempt in range(4):
        try:
            proc = subprocess.run(
                [gh, "api", "graphql", "-f", "query=query {" + query + "}"],
                capture_output=True,
                timeout=60,
            )
            result = json.loads(proc.stdout)
            if not proc.returncode and not result.get("errors") and result.get("data"):
                return result["data"]
            if not attempt:
                print("GitHub", [e.get("type", "query") for e in result.get("errors", [])], flush=True)
        except (OSError, ValueError, subprocess.TimeoutExpired):
            pass
        time.sleep(2**attempt)
    raise RuntimeError("Could not verify GitHub activity")


def resolve_owner():
    viewer = gql("viewer{login}")["viewer"]["login"]
    if OWNER and viewer.lower() != OWNER.lower():
        raise ValueError(f"GitHub identity mismatch: configured {OWNER}, signed in as {viewer}")
    return viewer


def merged(expression, start, end, fields):
    """Split saturated searches before GitHub's 1,000-result cutoff. Never rank on partial pages."""
    rows = {}
    cursor = None
    while True:
        search = f"is:pr is:merged {expression} merged:{start}..{end}"
        block = gql(
            "search(type:ISSUE,query:"
            + json.dumps(search)
            + ",first:100,after:"
            + json.dumps(cursor)
            + ") {issueCount pageInfo{hasNextPage endCursor} nodes{...on PullRequest{id "
            + fields
            + "}}}"
        )["search"]
        if block["issueCount"] > 1000:
            a, b = Date.fromisoformat(start), Date.fromisoformat(end)
            if a == b:
                raise ValueError("Search window saturated")
            mid = a + timedelta(days=(b - a).days // 2)
            return merged(expression, start, mid.isoformat(), fields) + merged(
                expression, (mid + timedelta(days=1)).isoformat(), end, fields
            )
        for r in block["nodes"]:
            if r and r.get("id"):
                rows[r["id"]] = r
        if not block["pageInfo"]["hasNextPage"]:
            if len(rows) != block["issueCount"]:
                raise ValueError("GitHub search changed mid-read")
            return list(rows.values())
        cursor = block["pageInfo"]["endCursor"]


def select(authors, limit=5, owner=None):
    exclude = (owner if owner is not None else OWNER).lower()
    counts = Counter(
        a["login"]
        for a in authors
        if a
        and a["__typename"] == "User"
        and not BOT.search(a["login"])
        and (not exclude or a["login"].lower() != exclude)
    )
    return sorted(counts.items(), key=lambda kv: (-kv[1], kv[0].lower()))[:limit]


def cohort(end, owner=None):
    days = dates(end - timedelta(days=1), 14)
    entries = {}
    projects = []
    for repo in PROJECTS:
        path = ROOT / "field" / (repo.replace("/", "-") + ".json")
        cached = json.loads(path.read_text()) if path.exists() else {}
        if cached.get("end") != days[-1] or any(BOT.search(k) for k, _ in cached.get("leaders", [])):
            results = merged("repo:" + repo, days[0], days[-1], "author{__typename login}")
            leaders = select([r["author"] for r in results], owner=owner)
            cached = dict(repo=repo, start=days[0], end=days[-1], total=len(results), leaders=leaders)
            atomic(path, cached)
        print(repo, cached["total"], cached["leaders"], flush=True)
        for name, n in cached["leaders"]:
            entries.setdefault(name, []).append(dict(project=repo, merges=n))
        projects.append(dict(repo=repo, count=cached["total"]))
    if len(entries) < 5:
        raise ValueError("Insufficient cohort")
    return dict(start=days[0], end=days[-1], projects=projects), entries


def commits(logins, days):
    """Get daily counts and public visibility. No repo names, URLs, content or subjects."""
    queries = []
    for i, login in enumerate(logins):
        queries.append(
            f"p{i}:user(login:"
            + json.dumps(login)
            + '){login contributionsCollection(from:"'
            + days[0]
            + 'T00:00:00Z",to:"'
            + days[-1]
            + 'T23:59:59Z"){totalCommitContributions commitContributionsByRepository(maxRepositories:100){repository{visibility} contributions(first:12){nodes{occurredAt commitCount}}}}}'
        )
    response = gql(" ".join(queries))
    result = {}
    for i, login in enumerate(logins):
        data = response["p" + str(i)]["contributionsCollection"]
        public, allwork = Counter(), Counter()
        for repo in data["commitContributionsByRepository"]:
            for record in repo["contributions"]["nodes"]:
                day = record["occurredAt"][:10]
                value = record["commitCount"]
                allwork[day] += value
                if repo["repository"]["visibility"] == "PUBLIC":
                    public[day] += value
        if sum(allwork.values()) != data["totalCommitContributions"]:
            if len(days) == 1:
                raise ValueError("Incomplete commit totals")
            mid = len(days) // 2
            left, right = commits([login], days[:mid])[login], commits([login], days[mid:])[login]
            public, allwork = tuple(a + b for a, b in zip(left, right))
        result[login] = (public, allwork)
    return result


def private_commits(day, owner=None):
    """GitHub profile visibility can omit private work even for the signed-in owner."""
    who = owner or OWNER
    if not who:
        raise ValueError("Missing GitHub owner login")
    query = f"search/commits?q=author:{who}+author-date:{day}+is:private+merge:false&per_page=1"
    gh = config.gh_bin()
    for attempt in range(4):
        try:
            result = subprocess.run(
                [gh, "api", query, "--jq", "[.total_count,.incomplete_results]"],
                capture_output=True,
                timeout=35,
            )
            count, partial = json.loads(result.stdout)
            if result.returncode == 0 and partial is False and type(count) == int and count >= 0:
                return count
        except (ValueError, OSError, subprocess.TimeoutExpired):
            pass
        time.sleep(2**attempt)
    raise RuntimeError("Private commit search incomplete")


def add_private(rows, calendar, owner=None):
    # Always rebuild from the public baseline, even if the profile already exposes private work.
    values = [private_commits(day, owner=owner) for day in calendar]
    rows["full"]["commits"] = [a + b for a, b in zip(rows["public"]["commits"], values)]
    return rows


def activity(end, entries, owner=None):
    who = owner or OWNER
    names = [who, *entries]
    calendar = dates(end)
    commit_stats = {}
    for i in range(0, len(names), 3):
        commit_stats.update(commits(names[i : i + 3], calendar))
    rows = {}
    for login in names:
        changes = merged(
            "author:" + login + ("" if login == who else " is:public"),
            calendar[0],
            calendar[-1],
            "mergedAt repository{visibility}",
        )
        for scope in ["public", "full"] if login == who else ["public"]:
            ct = commit_stats[login][int(scope == "full")]
            mt = Counter(
                p["mergedAt"][:10]
                for p in changes
                if scope == "full" or p["repository"]["visibility"] == "PUBLIC"
            )
            if any(day not in calendar for day in mt):
                raise ValueError("Unexpected merge date")
            key = scope if login == who else login
            rows[key] = dict(
                login=login,
                origins=entries.get(login, []),
                commits=[ct[d] for d in calendar],
                merges=[mt[d] for d in calendar],
            )
    return add_private(rows, calendar, owner=who)


def collect(end=None):
    who = resolve_owner()
    end = end or utc_day()
    basis, entries = cohort(end, owner=who)
    print("Collecting", len(entries), "peer records", flush=True)
    rows = activity(end, entries, owner=who)
    dataset = dict(dates=dates(end), period=basis, rows=rows, asof=now())
    atomic(ROOT / "observed.json", dataset)
    return dataset
