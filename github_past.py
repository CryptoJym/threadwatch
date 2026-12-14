"""Summarize authenticated GitHub history by contribution date. No message, project, or email fields."""

from pathlib import Path
import calendar, sys, json, os
from collections import Counter
from datetime import date, timedelta
from peers import atomic, gql, merged, resolve_owner


def contribution(start, end):
    expr = (
        'viewer{contributionsCollection(from:"'
        + str(start)
        + 'T00:00:00Z",to:"'
        + str(end)
        + 'T23:59:59Z"){totalCommitContributions commitContributionsByRepository(maxRepositories:100){contributions(first:40){nodes{occurredAt commitCount}}}}}'
    )
    record = gql(expr)["viewer"]["contributionsCollection"]
    counts = Counter()
    for repo in record["commitContributionsByRepository"]:
        for item in repo["contributions"]["nodes"]:
            counts[item["occurredAt"][:10]] += item["commitCount"]
    if sum(counts.values()) != record["totalCommitContributions"]:
        if start == end:
            raise ValueError("Incomplete totals " + str(start))
        mid = start + timedelta(days=(end - start).days // 2)
        return contribution(start, mid) + contribution(mid + timedelta(days=1), end)
    return counts


def run(out):
    owner = resolve_owner()
    viewer = gql("viewer{login createdAt contributionsCollection{contributionYears}}")["viewer"]
    assert viewer["login"].lower() == owner.lower()
    atomic(out / "account.json", dict(login=viewer["login"], created=viewer["createdAt"]))
    today = date.today()
    years = viewer["contributionsCollection"]["contributionYears"]
    begin = min([int(viewer["createdAt"][:4]), *years])
    print("First account year", begin, "through", today, flush=True)
    for year in reversed(range(begin, today.year + 1)):
        file = out / ("days-" + str(year) + ".json")
        if year < today.year and file.exists():
            continue
        end = min(date(year, 12, 31), today)
        result = gql(
            'viewer{contributionsCollection(from:"'
            + str(year)
            + '-01-01T00:00:00Z",to:"'
            + str(end)
            + 'T23:59:59Z"){totalCommitContributions totalPullRequestContributions totalIssueContributions totalPullRequestReviewContributions contributionCalendar{weeks{contributionDays{date contributionCount}}}}}'
        )["viewer"]["contributionsCollection"]
        days = {
            d["date"]: d["contributionCount"]
            for w in result.pop("contributionCalendar")["weeks"]
            for d in w["contributionDays"]
            if d["contributionCount"] > 0 and d["date"] <= str(end) and d["date"][:4] == str(year)
        }
        print(year, len(days), sum(days.values()), result, flush=True)
        atomic(file, dict(days=days, stats=result))
    for year in reversed(range(begin, today.year + 1)):
        for month in reversed(range(1, 13)):
            start = date(year, month, 1)
            if start > today:
                continue
            end = min(date(year, month, calendar.monthrange(year, month)[1]), today)
            if not any(
                d.startswith(str(start)[:7])
                for d in json.loads((out / ("days-" + str(year) + ".json")).read_text())["days"]
            ):
                continue
            path = out / ("commits-" + str(start)[:7] + ".json")
            if end < today and path.exists():
                continue
            counts = contribution(start, end)
            atomic(path, counts)
            print(start, sum(counts.values()), flush=True)
    for year in reversed(range(begin, today.year + 1)):
        path = out / ("merged-" + str(year) + ".json")
        if path.exists() and year < today.year:
            continue
        changes = merged(
            "author:" + owner, str(year) + "-01-01", str(min(date(year, 12, 31), today)), "mergedAt"
        )
        from ledger import date as local_date
        from sources import stamp

        atomic(path, Counter(local_date(stamp(p["mergedAt"])) for p in changes))
        print("Merged", year, len(changes), flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    run(Path(sys.argv[1]))
