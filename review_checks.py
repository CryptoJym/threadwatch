"""Separate GitHub search counts. No branch names, messages or customer data."""

from __future__ import annotations

import json
import os

from benchmark import DAY, FIRST, FOLDER, LAST, OWNER, account, collect, get, gql

SPANS = [(FIRST, LAST)] + [(FIRST + i * 28 * DAY, FIRST + (i * 28 + 27) * DAY) for i in range(3)]


def query_counts(login, public):
    # Reviewed PRs use merge date, not the date a review was written.
    pre = "is:pr is:merged " + ("is:public " if public else "")
    parts = []
    for i, (start, end) in enumerate(SPANS):
        for key, clause in [
            ("prs", "author:" + login),
            ("help", "reviewed-by:" + login + " -author:" + login),
        ]:
            q = pre + clause + " merged:" + str(start) + ".." + str(end)
            parts.append(f"{key}{i}:search(type:ISSUE,query:{json.dumps(q)},first:1){{issueCount}}")
    data = gql(" ".join(parts))
    result = [{k: data[k + str(i)]["issueCount"] for k in ("prs", "help")} for i in range(len(SPANS))]
    if any(sum(r[k] for r in result[1:]) != result[0][k] for k in result[0]):
        raise ValueError("inconsistent date ranges")
    return result


def check_owner():
    def tally(row):
        return (
            account(row["author"]) == OWNER,
            account(row["mergedBy"]) == OWNER,
            row["reviews"]["totalCount"],
        )

    rows = collect(
        "author:" + OWNER,
        "author{login __typename} mergedBy{login __typename} reviews(states:[APPROVED]){totalCount}",
        FIRST,
        LAST,
        tally,
        100,
    )
    if not all(v[0] for v in rows.values()):
        raise ValueError("author mismatch")
    return dict(
        pulls=len(rows),
        selfMerged=sum(v[1] for v in rows.values()),
        withApprovals=sum(v[2] > 0 for v in rows.values()),
    )


def main():
    os.umask(0o077)
    if gql("viewer{login}")["viewer"]["login"] != OWNER:
        raise ValueError("viewer mismatch")
    cohort = json.loads((FOLDER / "cohort.json").read_text())
    for login in [OWNER, *cohort["accounts"]]:
        try:

            def counts():
                result = {"public": query_counts(login, True)}
                if login == OWNER:
                    result["all"] = query_counts(login, False)
                return result

            out = get(FOLDER / "windows" / (login + ".json"), counts)
            print(login, [v["prs"] for v in out["public"]], flush=True)
        except Exception as exc:
            print("failed", login, exc, flush=True)
    print(get(FOLDER / "owner-check.json", check_owner))


if __name__ == "__main__":
    main()
