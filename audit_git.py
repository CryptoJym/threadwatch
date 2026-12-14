"""Compare dated local object IDs to authenticated GitHub results and remote-tracking refs.

All persisted IDs are digests. No checkouts, fetching, commits, pushes or history edits.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
import json
import os
from pathlib import Path
import subprocess
import sys
import time

from benchmark import DAY, FIRST, FOLDER, LAST, anon
import config
from peers import OWNER, atomic, resolve_owner
from sources import key

TZ = config.tz()


def stamp(s):
    return datetime.fromisoformat(s).astimezone(TZ).date().isoformat()


def read(p):
    return json.loads(p.read_text())


def search(a, b, page, owner=None):
    who = owner or OWNER or resolve_owner()
    q = "author:" + who + " author-date:" + str(a) + ".." + str(b) + " merge:false"
    cmd = [
        config.gh_bin(),
        "api",
        "--method",
        "GET",
        "search/commits",
        "-f",
        "q=" + q,
        "-F",
        "page=" + str(page),
        "-F",
        "per_page=100",
        "-f",
        "sort=author-date",
        "-f",
        "order=asc",
        "--jq",
        "{count:.total_count,partial:.incomplete_results,items:[.items[]|[.sha,.commit.author.date,.repository.private,.repository.full_name,.author.login]]}",
    ]
    for n in range(3 if a < b else 6):
        try:
            result = subprocess.run(cmd, capture_output=True, timeout=70)
            if result.returncode == 0:
                p = json.loads(result.stdout)
                if not p["partial"]:
                    return p
        except (ValueError, subprocess.SubprocessError):
            pass
        print(
            "Search retry",
            a,
            b,
            page,
            n,
            result.returncode if "result" in locals() else "timeout",
            flush=True,
        )
        time.sleep(4 * (n + 1))
    raise ValueError(f"Incomplete search {a} {b} {page}")


def remote(a, b, owner=None):
    who = owner or OWNER or resolve_owner()
    path = FOLDER / "search" / (str(a) + "_" + str(b) + ".json")
    if path.exists():
        return read(path)
    seen = {}
    records = set()
    page = 1
    total = None
    while True:
        try:
            data = search(a, b, page, owner=who)
        except ValueError:
            if a >= b:
                raise
            data = None
        if not data or data["count"] > 450 and a < b or data["count"] > 1000:
            m = a + (b - a) // 2
            if a >= b:
                raise ValueError("daily cap")
            left = remote(a, m, owner=who)
            right = remote(m + DAY, b, owner=who)
            if set(left) & set(right):
                raise ValueError("overlap")
            seen = {**left, **right}
            break
        if total is None:
            total = data["count"]
        for sha, when, is_private, repo, account in data["items"]:
            if not account or account.lower() != who.lower():
                raise ValueError("author mismatch")
            k = key("git", sha)
            records.add((k, anon(repo.lower())))
            if k not in seen or seen[k][1] > int(is_private):
                seen[k] = [stamp(when), int(is_private), anon(repo.lower())]
        if page * 100 >= total:
            if len(records) != total:
                if a >= b:
                    raise ValueError(f"Expected {total}, saw {len(records)} on {a} to {b}")
                m = a + (b - a) // 2
                left = remote(a, m, owner=who)
                right = remote(m + DAY, b, owner=who)
                seen = {**left, **right}
            elif len(seen) < len(records):
                print("Cross-repo duplicates", len(records) - len(seen), a, b, flush=True)
            break
        page += 1
    print("search", a, b, len(seen), flush=True)
    atomic(path, seen)
    return seen


def collect_search():
    who = resolve_owner()
    data = {}
    for i in reversed(range(12)):
        d = FIRST + i * 7 * DAY
        rows = remote(d, d + 6 * DAY, owner=who)
        if data.keys() & rows.keys():
            raise ValueError("overlap in dates")
        data.update(rows)
    for a in (FIRST - DAY, LAST + DAY):
        data.update(remote(a, a, owner=who))
    saved = {k: r for k, r in data.items() if str(FIRST) <= r[0] <= str(LAST)}
    atomic(FOLDER / "github-git.json", saved)
    print("indexed", len(saved), "private", sum(r[1] for r in saved.values()))


def locations(home):
    roots = ("Projects", "Documents", "Desktop", "code", "dev", "src", ".codex/worktrees")
    skip = {
        ".git",
        "node_modules",
        "venv",
        ".venv",
        ".cache",
        "build",
        "dist",
        ".build",
        "target",
        "__pycache__",
        "vendor",
        "_deps",
        "Pods",
        "bin",
        "site-packages",
        "Library",
        "tmp",
        "cache",
        "media",
        "images",
        "DerivedData",
        ".next",
        "__MACOSX",
    }
    seen = set()
    for name in roots:
        root = home / name
        if not root.exists():
            continue
        for top, dirs, files in os.walk(root):
            if ".git" in dirs or ".git" in files:
                p = Path(top)
                actual = p / ".git"
                try:
                    if actual.is_file():
                        value = actual.read_text().strip().removeprefix("gitdir: ")
                        actual = (p / value).resolve()
                        if (actual / "commondir").is_file():
                            actual = (actual / (actual / "commondir").read_text().strip()).resolve()
                    if actual not in seen:
                        seen.add(actual)
                        yield p
                except (OSError, ValueError):
                    pass
            depth = len(Path(top).relative_to(root).parts)
            dirs[:] = [
                s
                for s in dirs
                if depth < 6
                and s not in skip
                and not s.endswith((".app", ".photoslibrary", ".framework"))
            ]


def inspect_repo(path, keys):
    env = {**os.environ, "GIT_OPTIONAL_LOCKS": "0", "GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0"}

    def git(*args):
        return (
            subprocess.check_output(
                ["git", "-C", str(path), "--no-pager", *args],
                env=env,
                timeout=30,
                stderr=subprocess.DEVNULL,
            )
            .decode("utf-8", "replace")
            .splitlines()
        )

    since = "--since-as-filter=" + str(FIRST - 45 * DAY) + "T00:00:00Z"
    try:
        lines = git("log", "--all", "--no-merges", since, "--format=%H %T")
    except (OSError, subprocess.SubprocessError):
        return None
    candidates = {}
    for line in lines:
        sha, tree = line.split()
        hashed = key("git", sha)
        if hashed in keys:
            candidates[sha] = [hashed, anon(tree)]
    if not candidates:
        return {}
    try:
        remotes = set(git("rev-list", "--remotes", "--no-merges", since))
        heads = git("for-each-ref", "--format=%(refname)", "refs/remotes")
        names = [
            ref
            for ref in heads
            if ref.split("/")[-1] in ("HEAD", "main", "master", "trunk", "production")
            and len(ref.split("/")) == 4
        ]
        trunk = set(git("rev-list", "--no-merges", since, *names)) if names else set()
        local_heads = set(git("rev-list", "--branches", "--no-merges", since))
        identity = anon(str(path))
        origin = (
            git("remote", "get-url", "origin") if heads and any("/origin/" in h for h in heads) else []
        )
        if origin:
            tag = origin[0].lower().replace(":", "/").removesuffix(".git").rstrip("/")
            if "github.com/" in tag:
                identity = anon(tag.split("github.com/")[-1])
    except (OSError, subprocess.SubprocessError):
        return None
    return {
        hashed: [int(sha in remotes), int(sha in trunk), int(sha in local_heads), tree, identity]
        for sha, (hashed, tree) in candidates.items()
    }


def fast_locations(paths):
    seen = set()
    for line in paths.read_text().splitlines():
        meta = Path(line)
        if meta.name == "HEAD":
            meta = meta.parent
        if meta.name != ".git" or meta.parent in seen:
            continue
        seen.add(meta.parent)
        yield meta.parent


def scan(path, name, inventory=None):
    index = read(path)
    keys = set(k for k, (d, _) in index.items() if str(FIRST) <= d <= str(LAST))
    print("expected", len(keys), flush=True)
    output = {}
    failure = 0
    with ThreadPoolExecutor(4) as pool:
        futures = []
        for repo in fast_locations(inventory) if inventory else locations(Path.home()):
            futures.append(pool.submit(inspect_repo, repo, keys))
            if len(futures) % 100 == 0:
                print("repositories", len(futures), flush=True)
        for future in as_completed(futures):
            rows = future.result()
            if rows is None:
                failure += 1
                continue
            for h, row in rows.items():
                if h not in output:
                    output[h] = row
                else:
                    output[h][:3] = [max(a, b) for a, b in zip(output[h][:3], row[:3])]
    print(
        "repositories",
        len(futures),
        "unavailable",
        failure,
        "checked",
        len(output),
        "tracked",
        sum(r[0] for r in output.values()),
        flush=True,
    )
    atomic(FOLDER / (name + ".json"), output)


if __name__ == "__main__":
    os.umask(0o077)
    if sys.argv[1] == "search":
        collect_search()
    else:
        scan(Path(sys.argv[2]), sys.argv[1], Path(sys.argv[3]) if len(sys.argv) > 3 else None)
