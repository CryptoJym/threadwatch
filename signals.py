"""Date-only supporting evidence. Read locally. No recipients, titles, or conversation text in the result."""

from collections import Counter, defaultdict, deque
from contextlib import closing
from datetime import datetime
import json
import re
import time
from zoneinfo import ZoneInfo

from ledger import date
from sources import HOME, key, ro

WORK = re.compile(
    r"\b(?:proposal|contract|invoice|quote|deliverables?|pitch|client|startup|stakeholder|standup|github|pull request|deployment|project|sprint|payroll|vendor|commission|contractor|roadmap|follow[- ]up meeting|purchase order|sales|marketing|onboarding|recruiting|job offer|partnership|product demo|web ?site|business plan|developer|funding|investor|company|business|customer|consulting)\b",
    re.I,
)
AUTOMAIL = re.compile(
    r"^(?:(?:re|fw|fwd):\s*)*(?:accepted|declined|tentative|canceled|cancelled|proposed new time|invitation|updated invitation|automatic reply|out of office|delivery status|undeliverable|read:|autoreply|notification|event reminder|meeting response|shared (?:a |an )?(?:document|file)|out of the office|away from the office|no subject|test$)",
    re.I,
)


def sent(cfg, apple=True):
    work = set(cfg.get("work", []))
    personal = set(cfg.get("other", []))
    if not (work or personal):
        return Counter()
    records = {}

    def add(ts, sender, subject, recipients, automatic=False):
        ts = int(ts)
        subject = (subject or "").strip()
        if not 978307200 < ts <= time.time() or automatic or not subject or AUTOMAIL.search(subject):
            return
        if sender not in work and (
            sender not in personal or not WORK.search(subject + " " + recipients)
        ):
            return
        if not recipients or re.search(
            r"(?:no[-_.]?reply|mailer-daemon|notifications?@|calendar-notification|postmaster@)",
            recipients,
            re.I,
        ):
            return
        if len(recipients.split(",")) > 12:
            return
        if recipients.strip().lower() in work | personal:
            return
        ident = key(sender, ts // 60, re.sub(r"^(?:(?:re|fw|fwd):\s*)+", "", subject.lower()))
        records[ident] = date(ts)

    path = HOME / ".local/state/mail-hub/mail_hub.sqlite3"
    if path.exists():
        with closing(ro(path)) as db:
            sql = (
                """select timestamp,lower(sender),subject,to_addrs,headers_json from messages where
              is_sent=1 and is_draft=0 and not is_trashed and lower(account)=lower(sender)
              and lower(sender) in ("""
                + ",".join("?" for _ in work | personal)
                + ")"
            )
            for ts, s, sub, to, headers in db.execute(sql, sorted(work | personal)):
                add(
                    ts,
                    s,
                    sub,
                    to or "",
                    re.search(
                        "auto-submitted|list-unsubscribe|x-autoreply|x-autorespond|precedence.{1,12}bulk",
                        headers or "",
                        re.I,
                    ),
                )
    if apple:
        for mail_path in HOME.glob("Library/Mail/V*/MailData/Envelope Index"):
            with closing(ro(mail_path)) as db:
                sql = (
                    """select m.date_sent,lower(a.address),coalesce(m.subject_prefix,'')||s.subject,
                  group_concat(distinct target.address) from messages m join addresses a on m.sender=a.rowid
                  join subjects s on m.subject=s.rowid join recipients r on r.message=m.rowid
                  join addresses target on r.address=target.rowid where not m.deleted and m.automated_conversation=0
                  and m.mailbox in (select rowid from mailboxes where lower(url) like '%/sent%')
                  and lower(a.address) in ("""
                    + ",".join("?" for _ in work | personal)
                    + ") group by m.rowid"
                )
                for row in db.execute(sql, sorted(work | personal)):
                    add(*row)
    return Counter(records.values())


def messages(cfg):
    phones = set()
    for path in HOME.glob("Library/Application Support/AddressBook/Sources/*/AddressBook*.abcddb"):
        with closing(ro(path)) as db:
            for number, person, org in db.execute(
                """select p.ZFULLNUMBER,lower(r.ZFIRSTNAME||' '||r.ZLASTNAME),lower(r.ZORGANIZATION) from ZABCDRECORD r join ZABCDPHONENUMBER p on p.ZOWNER=r.Z_PK"""
            ):
                if person in cfg.get("team", []) or org in cfg.get("orgs", []):
                    num = re.sub(r"\D", "", number or "")[-10:]
                    if len(num) == 10:
                        phones.add(num)
    counts = Counter()
    with closing(ro(HOME / "Library/Messages/chat.db")) as db:
        eligible = [
            i
            for i, addr in db.execute("select rowid,id from handle")
            if addr
            and (
                re.sub(r"\D", "", addr)[-10:] in phones
                or any(addr.lower().endswith("@" + domain) for domain in cfg.get("domains", []))
            )
        ]
        groups = cfg.get("groups", [])
        if not (eligible or groups):
            return counts
        sql = (
            """select distinct m.guid,m.date,m.text,c.display_name,h.id from message m
         join chat_message_join cm on cm.message_id=m.rowid join chat c on c.rowid=cm.chat_id
         left join handle h on h.rowid=m.handle_id
         where is_from_me=1 and associated_message_type=0 and m.item_type=0 and m.date>0
         and (m.handle_id in ("""
            + (",".join("?" for _ in eligible) or "-1")
            + ") or lower(c.display_name) in ("
            + (",".join("?" for _ in groups) or "''")
            + "))"
        )
        seen = set()
        for guid, ts, txt, group, addr in db.execute(sql, [*eligible, *groups]):
            if guid in seen:
                continue
            seen.add(guid)
            if (
                (group or "").lower() in groups
                or any((addr or "").endswith("@" + d) for d in cfg.get("domains", []))
                or WORK.search(txt or "")
            ):
                counts[date(int(ts / 1e9) + 978307200)] += 1
    return counts


def meetings(items, source_tz="America/Los_Angeles"):
    counts = Counter()
    tz = ZoneInfo(source_tz)
    for timestamp, duration, mentions, listed in items:
        if not mentions or not re.search(r"[1-9]\d*[hm]", duration):
            continue
        dt = datetime.strptime(timestamp, "%Y/%m/%d %H:%M:%S").replace(tzinfo=tz)
        counts[date(dt.timestamp())] += 1
    return counts


def editors():
    # Dated editor versions only. Never infer a session from file modification time.
    records = {}
    for app in ["Windsurf", "Windsurf - Next", "Cursor", "Code", "Antigravity", "Antigravity IDE"]:
        for path in (HOME / "Library/Application Support" / app / "User/History").glob("*/entries.json"):
            try:
                obj = json.loads(path.read_text())
            except (OSError, ValueError):
                continue
            file = obj.get("resource", "")
            if not file.startswith("file:///") or "/node_modules/" in file or "/.git/" in file:
                continue
            for row in obj.get("entries", []):
                if not row.get("timestamp") or not row.get("id"):
                    continue
                if not (path.parent / row["id"]).is_file():
                    continue
                records[key(file, date(row["timestamp"] / 1000))] = date(row["timestamp"] / 1000)
    return Counter(records.values())


def cursor():
    path = HOME / "Library/Application Support/Cursor/User/globalStorage/state.vscdb"
    result = {}
    with closing(ro(path)) as db:
        c = Counter()
        for (v,) in db.execute("select value from cursorDiskKV where key glob 'composerData:*'"):
            try:
                o = json.loads(v)
            except (ValueError, TypeError):
                continue
            headers = o.get("fullConversationHeadersOnly") or []
            if not o.get("createdAt") or o.get("isBackground") or not headers:
                continue
            first = next((h.get("bubbleId") for h in headers if h.get("type") == 1), None)
            if first:
                c[first] = min(c.get(first, 1e15), o["createdAt"])
        for (v,) in db.execute(
            "select value from cursorDiskKV where key glob 'bubbleId:*' and json_valid(value) and json_extract(value,'$.type')=1"
        ):
            try:
                o = json.loads(v)
            except (ValueError, TypeError):
                continue
            bid = o.get("bubbleId")
            if (
                not bid
                or o.get("isCapabilityIteration")
                or o.get("isThought")
                or not (o.get("text") or "").strip()
            ):
                continue
            if o.get("createdAt"):
                day = date(datetime.fromisoformat(o["createdAt"]).timestamp())
            elif bid in c:
                day = date(c[bid] / 1000)
            else:
                continue
            result[key("cursor", bid)] = (day, "Cursor")
    return result


def legacy_threads():
    """Surviving native thread index. Count only starts with a user message. Never synthesize a reply."""
    from evidence import genuine

    result = {}
    for filename in [".codex/state_5.sqlite", ".codex-current/state_5.sqlite"]:
        path = HOME / filename
        if not path.exists():
            continue
        with closing(ro(path)) as db:
            columns = {r[1] for r in db.execute("pragma table_info(threads)")}
            query = """select id,created_at,first_user_message from threads where source in ('cli','vscode')
                and length(first_user_message)>0 and agent_role is null"""
            if "thread_source" in columns:
                query += " and coalesce(thread_source,'user')='user' and coalesce(originator,'Codex Desktop') in ('Codex Desktop','codex-tui','codex_cli_rs','codexmobile_ios','codex_work_desktop')"
            for id, ts, first in db.execute(query):
                if genuine(first):
                    result[key("thread", id)] = (date(ts), "starts")
    return result


def collaboration(since=0):
    """Explicit work terms or a technical exchange in a previously established work thread."""
    specific = re.compile(
        r"\b(?:github\.com|pull request|sales team|client meeting|client call|client project|sales pipeline|sales call|deployment|invoice|payroll|production server|product demo|dev team|our clients|our client|project update|project proposal|marketing team|engineering team|marketing campaign|sales meeting|signed contract|our developers|the developers|the codebase|code review|software development|our company|the business plan|our website|claude code|openai codex|migrations? (?:were|are|is|from|to)|codex (?:app|cli|agent)|investor deck|project scope|sales proposal|client onboarding)\b",
        re.I,
    )
    topic = re.compile(
        r"\b(?:codex|claude|cloudflare|claude\.ai|github|agents?|agentic|design studio|api|openai|antigravity|deployment|cofounder|backend|frontend|business|sales|partnership|contract|agreement|investment|deliverables|product|software|engineering|crm|onboarding)\b",
        re.I,
    )
    result = Counter()
    prev = defaultdict(deque)
    exchange = defaultdict(set)
    chat_db = HOME / "Library/Messages/chat.db"
    if not chat_db.exists():
        return result
    with closing(ro(chat_db)) as db:
        sql = """select cm.chat_id,m.date,m.text from message m join chat_message_join cm on cm.message_id=m.rowid
         where m.is_from_me=1 and m.associated_message_type=0 and m.item_type=0 and m.date>?
         and m.text is not null order by m.date"""
        for chat, ts, txt in db.execute(sql, (max(0, since - 90 * 86400 - 978307200) * 10**9,)):
            stamp = int(ts / 1e9) + 978307200
            d = date(stamp)
            prior = prev[chat]
            while prior and prior[0][0] < stamp - 90 * 86400:
                prior.popleft()
            if specific.search(txt) and (len(txt.strip()) >= 24 or "github.com/" in txt):
                if stamp >= since:
                    result[d] += 1
                if not prior or prior[-1][1] != d:
                    prior.append((stamp, d))
            elif stamp >= since and len(prior) >= 3:
                terms = topic.findall(txt)
                if terms:
                    exchange[chat, d].add(key(txt))
    for (_, d), hits in exchange.items():
        if len(hits) >= 2:
            result[d] += len(hits)
    return result
