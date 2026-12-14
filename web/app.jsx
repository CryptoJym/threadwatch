import { WorkHistory } from './history.jsx'
import { PlayerDock, Portrait, League, LevelUp, Method, Rival } from './league.jsx'
import { avatar } from './levels.mjs'
import { useState, useRef, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import {
  CheckCircle,
  ChatsCircle,
  Stack,
  TreeStructure,
  Lightning,
  Trophy,
  CalendarBlank,
  ArrowUpRight,
  Broadcast,
  Monitor,
  Laptop,
  FadersHorizontal,
  BellRinging,
  GitBranch,
  CaretLeft,
  ArrowCounterClockwise,
  MagnifyingGlass,
  Sparkle,
  Check,
  X,
  CheckSquare,
  ArrowRight,
  Info,
  Circle,
  CaretRight,
  CaretDown,
  ArrowClockwise,
  SlidersHorizontal,
} from '@phosphor-icons/react'
import {
  ago,
  dateLabel,
  timeLabel,
  setZone,
  zone,
  zoneShort,
  today,
  group,
  projectKey,
  format,
  totals,
  series,
  visible,
  states,
  reviews,
} from './model.mjs'

const palette = {
  Codex: '#107d63',
  Antigravity: '#476adb',
  Claude: '#bf602e',
  Cursor: '#242b38',
  Grok: '#333844',
}
const defaultFilters = { scope: '', host: '', agent: '', search: '', status: '' }
const word = (n, s) => format(n) + ' ' + s + (n === 1 ? '' : 's')
const cx = (...args) => args.filter(Boolean).join(' ')
const agentColor = (a) => palette[a] || '#8158b0'
function Agent({ agent, large = false }) {
  return (
    <span className={cx('agentLogo', large && 'large')} style={{ background: agentColor(agent) }}>
      {['Codex', 'Antigravity', 'Claude', 'Cursor'].includes(agent) ? (
        <img src={'/threads/' + agent.toLowerCase() + '.svg'} alt="" />
      ) : (
        <span>{agent.startsWith('T3') ? 'T3' : 'G'}</span>
      )}
    </span>
  )
}
function Select({ label, value, onChange, options, children, className = '' }) {
  return (
    <label className={'select ' + className}>
      {children}
      <CaretDown weight="bold" />
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, s]) => (
          <option key={v} value={v}>
            {s}
          </option>
        ))}
      </select>
    </label>
  )
}
function Dialog({ close, children, title }) {
  const ref = useRef()
  useEffect(() => {
    const d = ref.current
    d.showModal()
    document.body.style.overflow = 'hidden'
    return () => {
      d.close()
      document.body.style.overflow = ''
    }
  }, [])
  return (
    <dialog
      aria-label={title}
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="inside">
        <button className="x iconbutton" aria-label="Close panel" onClick={close}>
          <X />
        </button>
        {children}
      </div>
    </dialog>
  )
}
function Trend({ times, live }) {
  const { data, end, width } = series(times, live),
    [hover, set] = useState(null)
  const max = Math.max(3, ...data),
    slots = (end * 60) / width
  const w = 1000,
    h = 96
  const x = (i) => (w * i) / slots,
    y = (v) => h - 8 - (v * (h - 23)) / max
  const points = [0, ...data]
  let path = 'M0 ' + y(0)
  for (let i = 1; i < points.length; i++) {
    const mid = (x(i - 1) + x(i)) / 2
    path +=
      ' C' + mid + ' ' + y(points[i - 1]) + ' ' + mid + ' ' + y(points[i]) + ' ' + x(i) + ' ' + y(points[i])
  }
  const position = (i) => x(i) / 10 + '%',
    last = data.length
  const show = hover !== null && hover > 0 && hover <= last
  const fmt = (m) =>
    (Math.floor(m / 60) % 12 || 12) + (m % 60 ? ':' + (m % 60) : '') + (m >= 720 && m < 1440 ? ' pm' : ' am')
  return (
    <div className="timeline">
      <div
        className="plot"
        role="img"
        aria-label={
          'Interactions by quarter hour. ' +
          data
            .map((v, i) => (v ? fmt(i * width) + ' ' + v : ''))
            .filter(Boolean)
            .join(', ')
        }
        onPointerMove={(e) => {
          let b = e.currentTarget.getBoundingClientRect()
          set(Math.max(1, Math.ceil(((e.clientX - b.left) / b.width) * slots)))
        }}
        onPointerLeave={() => set(null)}
      >
        <svg
          width="100%"
          height="100%"
          viewBox={'0 0 ' + w + ' ' + h}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="tint" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#5af4b6" stopOpacity=".42" />
              <stop offset="100%" stopColor="#5af4b6" stopOpacity=".025" />
            </linearGradient>
          </defs>
          {[0, 1, 2].map((i) => (
            <path
              key={i}
              d={'M0 ' + y((max * i) / 2) + 'H1000'}
              stroke="#90c9b9"
              strokeDasharray={i ? '3 5' : ''}
              opacity=".17"
            />
          ))}
          <path d={path + ' V' + h + ' H0 Z'} fill="url(#tint)" />
          <path
            d={path}
            vectorEffect="non-scaling-stroke"
            fill="none"
            stroke="#7cf2bc"
            strokeWidth="2.25"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </svg>
        {live && <span className="nowline" style={{ left: position(last) }} />}
        <span
          className="point"
          style={{ left: position(show ? hover : last), top: (y(points[show ? hover : last]) / h) * 100 + '%' }}
        />
        {show && (
          <span className="tt" style={{ left: 'clamp(68px,' + position(hover) + ',calc(100% - 68px))' }}>
            {fmt((hover - 1) * width)} · {word(data[hover - 1], 'message')}
          </span>
        )}
      </div>
      <div className="ticks">
        {Array.from({ length: end % 6 === 0 ? 7 : (end % 4 === 0 ? 4 : end / 2) + 1 }, (_, i) => {
          let n = end % 6 === 0 ? 6 : end % 4 === 0 ? 4 : end / 2
          return <span key={i}>{fmt(Math.round((end * 60 * i) / n / 15) * 15)}</span>
        })}
      </div>
    </div>
  )
}
function Score({ rows, live, onInfo, onLeague, doc }) {
  const s = totals(rows)
  const metrics = [
    [GitBranch, 'Threads', s.threads],
    [ChatsCircle, 'Interactions', s.asks],
    [CheckSquare, 'Tasks done', s.done],
    [TreeStructure, 'Subtasks done', s.steps],
  ]
  return (
    <section className="score">
      <div className="pace">
        <div className="metrics">
          {metrics.map(([Icon, label, value]) => (
            <div className="metric" key={label}>
              <div>
                <Icon size={17} weight="bold" />
                {label}
              </div>
              <strong>
                {format(value)}
                {label === 'Threads' && s.direct !== s.threads && (
                  <small className="direct">{s.direct} direct</small>
                )}
              </strong>
            </div>
          ))}
        </div>
        <Trend times={s.prompts} live={live} />
      </div>
      <PlayerDock doc={doc} onInfo={onInfo} onLeague={onLeague} xp={s.xp} />
    </section>
  )
}
function Ticker({ items, open, review }) {
  const [index, go] = useState(0),
    [pause, setPause] = useState(false)
  const n = items.length
  useEffect(() => {
    if (pause || n < 2 || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let tm = setInterval(() => {
      if (!document.hidden) go((i) => (i + 1) % n)
    }, 12500)
    return () => clearInterval(tm)
  }, [pause, n])
  if (!n) return null
  const idx = index % n,
    t = items[idx]
  return (
    <section
      className="ticker"
      onMouseEnter={() => setPause(true)}
      onMouseLeave={() => setPause(false)}
      onFocus={() => setPause(true)}
      onBlur={() => setPause(false)}
    >
      <button onClick={review} className="tickerCount">
        <BellRinging size={18} weight="duotone" />
        {n} to review
      </button>
      <button className="news" onClick={() => open(t)} key={t.id}>
        <span>{t.company === 'Sorting' ? t.title : t.project + ' · ' + t.title}</span>
        <span className="newsState">
          {t.status === 'done' ? 'finished' : t.error ? 'hit an error' : 'stopped'} · {ago(t.last)}
        </span>
        <ArrowUpRight weight="bold" />
      </button>
      <div className="step">
        <button aria-label="Previous update" onClick={() => go((idx + n - 1) % n)}>
          <CaretLeft />
        </button>
        <span>
          {idx + 1}/{n}
        </span>
        <button aria-label="Next update" onClick={() => go((idx + 1) % n)}>
          <CaretRight />
        </button>
      </div>
    </section>
  )
}
function Status({ t }) {
  return (
    <span className={'status ' + t.status}>
      <i />
      {states[t.status]}
    </span>
  )
}
function Thread({ t, open, live, reviewed = false }) {
  return (
    <button className="thread" onClick={() => open(t)}>
      <Agent agent={t.agent} />
      <span className="threadInfo">
        <b>{t.title}</b>
        <small>
          {t.company === 'Sorting' ? 'Neon is reviewing' : t.company === t.project ? t.company : projectKey(t)}
        </small>
      </span>
      <span className="responses" title={word(t.asks.length, 'interaction')}>
        <ChatsCircle />
        {t.asks.length}
      </span>
      {reviewed ? (
        <span className="status done">
          <Check />
          Reviewed
        </span>
      ) : (
        <Status t={t} />
      )}
      <span className="age">{live ? ago(t.last) : timeLabel(t.last)}</span>
    </button>
  )
}
function Agents({ rows, pick, value, hosts, setHost, host }) {
  const agents = group(rows, (t) => t.agent).sort((a, b) => b[1].length - a[1].length)
  return (
    <section className="box sourcebox">
      <div className="boxTitle">
        <h2>Agents</h2>
        {value && (
          <button className="textButton" onClick={() => pick('')}>
            Clear
          </button>
        )}
      </div>
      {agents.length === 0 && <div className="empty">No activity in this view</div>}
      {agents.map(([name, list]) => (
        <button
          className={cx('agentRow', value === name && 'chosen')}
          key={name}
          onClick={() => pick(name === value ? '' : name)}
        >
          <Agent agent={name} large />
          <span>
            <b>{name}</b>
            <small>
              {word(list.length, 'thread')} <span>·</span> {word(totals(list).asks, 'interaction')}
            </small>
          </span>
          <CaretRight />
        </button>
      ))}
      <div className="devices">
        {((hosts && hosts.length ? hosts.map((h) => h.host) : [...new Set(rows.flatMap((r) => r.hosts || []))]) || []).map(
          (name, i) => {
            const Device = i % 2 ? Laptop : Monitor
            const ts = hosts?.find((h) => h.host === name)?.at
            return (
              <button key={name} onClick={() => setHost(name === host ? '' : name)} aria-pressed={name === host}>
                <Device />
                {name}
                {hosts && <i className={Date.now() / 1000 - ts < 110 ? 'online' : 'quiet'} />}
              </button>
            )
          },
        )}
      </div>
    </section>
  )
}
function Project({ list, onClick }) {
  const t = list[0],
    s = totals(list)
  return (
    <button className="project" onClick={onClick}>
      <span className="head">
        <b>{t.project}</b>
        <span>{s.progress === null ? '—' : s.progress + '%'}</span>
      </span>
      <span className="bar">
        <span style={{ width: (s.progress || 0) + '%' }} />
      </span>
      <small>
        {t.company} · {word(list.length, 'thread')} · {s.done}/{s.tasks} tasks
      </small>
    </button>
  )
}
function Projects({ rows, full, open, viewAll }) {
  const list = group(
    rows.filter((t) => t.company !== 'Sorting'),
    projectKey,
  ).sort((a, b) => b[1].length - a[1].length || b[1][0].last - a[1][0].last)
  return (
    <section className={cx('box', 'projects', full && 'wide')}>
      <div className="boxTitle">
        <h2>Project progress</h2>
        {!full ? (
          <button className="textButton" onClick={viewAll}>
            All projects <ArrowRight />
          </button>
        ) : (
          <span className="count">{list.length}</span>
        )}
      </div>
      {!list.length && (
        <div className="empty">
          {rows.length ? 'Neon is matching active threads to projects.' : 'No projects in this view.'}
        </div>
      )}
      <div className="projectgrid">
        {list.slice(0, full ? undefined : 5).map(([k, items]) => (
          <Project key={k} list={items} onClick={() => open(k)} />
        ))}
      </div>
      {full && rows.some((t) => t.company === 'Sorting') && (
        <p className="note">
          {word(rows.filter((t) => t.company === 'Sorting').length, 'thread')} awaiting classification
        </p>
      )}
    </section>
  )
}
function Detail({ t, seen, mark, showProject }) {
  const s = totals([t])
  return (
    <>
      <div className="eyebrow">
        <Agent agent={t.agent} />
        {t.agent} <span>·</span> {t.hosts.join(' + ')}
      </div>
      <h2>{t.title}</h2>
      <div className="meta">
        <Status t={t} />
        <small>
          {t.day ? dateLabel(t.day) + ' · ' : ''}
          {timeLabel(t.last)} {zoneShort(t.last)}
        </small>
      </div>
      {t.company !== 'Sorting' && (
        <button className="crumb" onClick={showProject}>
          {projectKey(t)} <CaretRight />
        </button>
      )}
      <p>{t.summary || 'Neon is reading this thread and identifying the work.'}</p>
      {t.status === 'stopped' && (
        <p className="warning">
          {t.error
            ? 'The agent reported an error.'
            : Date.now() / 1000 - t.active >= 2700
              ? 'No activity for at least 45 minutes.'
              : 'Neon flagged this thread for a check-in.'}
        </p>
      )}
      <div className="detailStats">
        {word(s.asks, 'interaction')} · {s.replies} agent {s.replies === 1 ? 'reply' : 'replies'} · {s.xp} XP
      </div>
      {t.tasks.length > 0 && (
        <h3>
          Tasks{' '}
          <span>
            {s.done}/{s.tasks}
          </span>
        </h3>
      )}
      {t.tasks.map((task, i) => (
        <section className="checklist" key={i}>
          {[task, ...task.steps].map((item, j) => (
            <div className={cx(j && 'nested', item.done && 'complete')} key={j}>
              {item.done ? <CheckCircle weight="fill" /> : <Circle />}
              <span>{item.name}</span>
              {item.done > 0 && <small>{timeLabel(item.done)}</small>}
            </div>
          ))}
        </section>
      ))}
      {t.pending && <p className="note">Neon has an update queued. Totals may change.</p>}
      <div className="actions">
        {t.link && (
          <a className="outline" href={'codex://threads/' + t.link}>
            Open in Codex <ArrowUpRight />
          </a>
        )}
        {['stopped', 'done'].includes(t.status) && (
          <button className={seen ? 'outline' : 'primary'} onClick={() => mark(t)}>
            {seen ? <ArrowCounterClockwise /> : <Check />}
            {seen ? 'Undo review' : 'Mark reviewed'}
          </button>
        )}
      </div>
    </>
  )
}
function System({ doc, refresh, stale }) {
  return (
    <>
      <div className="eyebrow">
        <Broadcast />
        Source status
      </div>
      <h2>Connected machines</h2>
      {(doc.sources || []).map((s) => (
        <div className="sys" key={s.host}>
          <h3>
            <i className={Date.now() / 1000 - s.at < 110 ? 'online' : 'quiet'} />
            {s.host}
            <small>{ago(s.at)}</small>
          </h3>
          <p>
            {Object.entries(s.adapters)
              .map(([a, v]) => (v === 'ok' ? a : a + ' (partial)'))
              .join(' · ')}
          </p>
        </div>
      ))}
      <h3>
        <Sparkle weight="fill" />
        Gemini 4 Neon · Extra High
      </h3>
      <p>
        {doc.neon?.last
          ? 'Last review ' + ago(doc.neon.last).toLowerCase() + '. '
          : 'Waiting for the first review. '}
        {doc.neon?.queue || 0} in today’s queue. {doc.neon?.history || 0} in the history import.{' '}
        {doc.neon?.retry && 'A review needs a retry.'}
      </p>
      <p>
        Last published {timeLabel(doc.published)} {zoneShort(doc.published)}. {stale && 'One or more sources are delayed. '}
        Offline collectors queue updates until connectivity returns.
      </p>
      <button className="primary" onClick={refresh}>
        <ArrowClockwise /> Refresh
      </button>
    </>
  )
}
function Rules({ rows, player }) {
  const s = totals(rows)
  return (
    <>
      <div className="eyebrow">
        <Trophy />
        Daily score
      </div>
      <h2>{format(s.xp)} XP earned</h2>
      <div className="rulelist">
        {[
          [s.asks, 'interactions', 1],
          [s.done, 'tasks completed', 10],
          [s.steps, 'subtasks completed', 3],
        ].map(([n, label, points]) => (
          <div key={label}>
            <span>
              {n} {label} × {points} XP
            </span>
            <b>+{n * points}</b>
          </div>
        ))}
      </div>
      <p>
        Each local calendar day starts a fresh score. The total above follows the current filters. Your profile keeps the
        XP you earn across all your work.
      </p>
      {player && (
        <>
          <h3>
            Level {player.level} · {avatar(player).title}
          </h3>
          <div className="rulelist">
            <div>
              <span>
                Work XP since {dateLabel(player.first, { month: 'short', day: 'numeric', year: 'numeric' })}
              </span>
              <b>{format(player.work)} XP</b>
            </div>
            <div>
              <span>League bonus · {player.dayBonus} this day</span>
              <b>+{format(player.bonus)} XP</b>
            </div>
            <div>
              <span>Avatar total</span>
              <b>{format(player.xp)} XP</b>
            </div>
          </div>
          <p>
            Every 1,000 XP earns a permanent level. The History tab shows recovered inputs and completed plan
            steps. Work email, meetings, Git activity and saved edits earn no XP. Your highest daily count of
            accounts you outrank on the public board earns 10 XP each. Ties earn no bonus. Ranks with private
            work included are for comparison only.
          </p>
        </>
      )}
      <p>
        You messaged {word(s.direct, 'thread')}. {word(s.threads, 'thread')} had activity, including agents
        continuing earlier work. Each message you send counts once. Agent replies and tool calls earn no XP.
      </p>
      <p>
        The chart shows your interactions in 15-minute intervals. Project progress is the share of listed tasks
        and subtasks marked complete by Neon for the selected day.
      </p>
    </>
  )
}
function App() {
  const [doc, setDoc] = useState(null),
    [error, fail] = useState(''),
    [requested, requestDay] = useState(''),
    [tab, changeTab] = useState(() =>
      location.hash === '#league' ? 'League' : location.hash === '#history' ? 'History' : 'Overview',
    )
  const [f, filters] = useState(defaultFilters),
    [dialog, modal] = useState(null),
    [all, showAll] = useState(false),
    [bump, reload] = useState(0)
  const [busy, setBusy] = useState(false)
  const refresh = () => reload((v) => v + 1)
  useEffect(() => {
    const syncHash = () => {
      changeTab(location.hash === '#league' ? 'League' : location.hash === '#history' ? 'History' : 'Overview')
    }
    window.addEventListener('hashchange', syncHash)
    return () => window.removeEventListener('hashchange', syncHash)
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    let running = false
    async function read() {
      if (running) return
      running = true
      try {
        const response = await fetch('/api/threads' + (requested ? '?day=' + requested : ''), {
          signal: controller.signal,
          cache: 'no-store',
          redirect: 'error',
        })
        if (!response.ok) throw Error()
        const data = await response.json()
        if (!controller.signal.aborted) {
          if (data.timezone) setZone(data.timezone)
          setDoc(data)
          fail('')
        }
      } catch {
        if (!controller.signal.aborted) fail('Unable to refresh. Check your connection or sign back in.')
      } finally {
        running = false
      }
    }
    read()
    const wake = () => {
      if (!document.hidden) read()
    }
    const handle = setInterval(wake, 10000)
    document.addEventListener('visibilitychange', wake)
    return () => {
      controller.abort()
      clearInterval(handle)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [requested, bump])
  if (!doc)
    return (
      <main className="loading">
        <img width="42" src="/threads/mark.svg" alt="" />
        <b>{error || 'Opening Threadwatch…'}</b>
        {error && (
          <button className="primary" onClick={() => location.reload()}>
            Reload
          </button>
        )}
      </main>
    )
  const filter = (patch) => filters((old) => ({ ...old, ...patch }))
  const nav = (page) => {
    history.replaceState(
      null,
      '',
      location.pathname + (page === 'League' ? '#league' : page === 'History' ? '#history' : ''),
    )
    filters(defaultFilters)
    modal(null)
    if (page === 'History') requestDay('')
    changeTab(page)
    showAll(false)
    window.scrollTo(0, 0)
  }
  const changeDay = (d) => {
    requestDay(d === doc.days[0] ? '' : d)
    modal(null)
    filters(defaultFilters)
  }
  const live = doc.day === today(),
    ix = doc.days.indexOf(doc.day)
  const rows = visible(doc.threads, f),
    base = visible(doc.threads, { scope: f.scope, host: f.host, agent: f.agent })
  const affected = visible([...doc.threads, ...(doc.carry || [])], {
    scope: f.scope,
    host: f.host,
    agent: f.agent,
  })
  const queue = reviews(affected, doc.seen, false)
  const display = reviews(visible(affected, f), doc.seen, all)
  const stale =
    live &&
    (Date.now() / 1000 - doc.published > 100 ||
      !doc.sources?.length ||
      doc.sources?.some((h) => Date.now() / 1000 - h.at > 110 || Object.values(h.adapters).includes('partial')))
  const open = (t) => modal({ type: 'thread', t }),
    project = (k) => modal({ type: 'project', key: k })
  const current =
    dialog?.type === 'thread' &&
    ([...doc.threads, ...(doc.carry || [])].find((t) => t.id === dialog.t.id && t.day === dialog.t.day) ||
      dialog.t)
  const projectRows = dialog?.type === 'project' ? base.filter((t) => projectKey(t) === dialog.key) : []
  const scopes = [
    ['', 'All work'],
    ['Company', 'Company'],
    ['Personal', 'Personal'],
    ...[...new Set(doc.threads.map((t) => t.company))]
      .filter((c) => !['Personal', 'Sorting', 'Company'].includes(c))
      .sort()
      .map((c) => [c, c]),
  ]
  async function mark(t) {
    if (busy) return
    setBusy(true)
    const seen = !doc.seen.includes(t.review)
    try {
      const r = await fetch('/api/threads/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: t.review, seen }),
        redirect: 'error',
      })
      if (!r.ok) throw Error()
      setDoc((old) => ({
        ...old,
        seen: seen ? [...old.seen, t.review] : old.seen.filter((k) => k !== t.review),
      }))
      refresh()
    } catch {
      fail('Review could not be saved. Try again.')
    } finally {
      setBusy(false)
    }
  }
  const needs = tab === 'Review',
    chronicle = tab === 'History',
    competition = tab === 'League'
  const dayOptions = doc.days.map((d) => [
    d,
    dateLabel(d, { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' }),
  ])
  const searchbox = (
    <label className="search">
      <MagnifyingGlass />
      <input
        type="search"
        value={f.search}
        onChange={(e) => filter({ search: e.target.value })}
        aria-label="Search threads"
        placeholder="Search"
      />
    </label>
  )
  return (
    <>
      <header>
        <div className="wrap nav">
          <button className="brand" onClick={() => nav('Overview')}>
            <img src="/threads/mark.svg" alt="" />
            Threadwatch
          </button>
          <nav>
            {['Overview', 'Projects', 'Review', 'League', 'History'].map((page) => (
              <button key={page} aria-current={tab === page ? 'page' : undefined} onClick={() => nav(page)}>
                {page}
                {page === 'Review' && queue.length > 0 && <span className="badge">{queue.length}</span>}
              </button>
            ))}
          </nav>
          <div className="rightnav">
            <button
              className="sync"
              aria-label={live ? 'Machine and Neon status' : 'Back to live'}
              onClick={() => (live ? modal({ type: 'system' }) : changeDay(doc.days[0]))}
            >
              {live ? (
                <>
                  <i className={stale ? 'quiet' : 'online'} />
                  {stale ? 'Sync delayed' : 'Live'}
                  <span className="both">
                    {' '}
                    · {word(doc.sources?.length || 0, 'device')}
                  </span>
                </>
              ) : (
                'Back to live'
              )}
            </button>
            <button
              className="avatar"
              onClick={() => nav('League')}
              title="Open profile and league"
              aria-label="Open profile and league"
            >
              <Portrait stage={avatar(doc.player).stage} player={doc.player} />
            </button>
          </div>
        </div>
      </header>
      <main className="wrap">
        {error && (
          <button className="warning" onClick={() => location.reload()}>
            {error} Reload
          </button>
        )}
        <div className="intro">
          <div className="pageTitle">
            <h1>
              {chronicle
                ? 'Work history'
                : competition
                  ? 'Builder league'
                  : tab === 'Overview'
                    ? live
                      ? 'Today’s activity'
                      : 'Daily activity'
                    : needs
                      ? 'Review queue'
                      : 'Projects'}
            </h1>
            {!chronicle && !competition && live && doc.neon?.queue > 0 && (
              <button className="queueNote" onClick={() => modal({ type: 'system' })}>
                <Sparkle weight="fill" />
                Neon is reviewing {word(doc.neon.queue, 'update')}
              </button>
            )}
          </div>
          {!chronicle && (
            <div className="buttons">
              {!competition && (
                <Select
                  options={scopes}
                  label="Work type or company"
                  value={f.scope}
                  onChange={(v) => filter({ scope: v })}
                >
                  <SlidersHorizontal size={17} />
                  <span>{f.scope || 'All work'}</span>
                </Select>
              )}
              <div className="datePick">
                <button
                  aria-label="Previous day"
                  disabled={ix === doc.days.length - 1}
                  onClick={() => changeDay(doc.days[ix + 1])}
                >
                  <CaretLeft />
                </button>
                <Select label="Choose day" value={doc.day} onChange={changeDay} options={dayOptions}>
                  <CalendarBlank size={17} />
                  <span>{dateLabel(doc.day, { weekday: 'short', month: 'short', day: 'numeric' })}</span>
                </Select>
                <button aria-label="Next day" disabled={ix <= 0} onClick={() => changeDay(doc.days[ix - 1])}>
                  <CaretRight />
                </button>
              </div>
            </div>
          )}
        </div>
        {tab === 'Overview' && (
          <>
            <Ticker
              items={queue}
              open={open}
              review={() => {
                changeTab('Review')
                filter({ search: '', status: '' })
              }}
            />
            <Score
              doc={doc}
              onLeague={() => nav('League')}
              rows={base}
              live={live}
              onInfo={() => modal({ type: 'xp' })}
            />
          </>
        )}
        {(f.agent || f.host) && (
          <div className="applied">
            {['agent', 'host'].map(
              (k) =>
                f[k] && (
                  <button key={k} onClick={() => filter({ [k]: '' })}>
                    {f[k]} <X />
                  </button>
                ),
            )}
          </div>
        )}
        {chronicle ? (
          <WorkHistory
            doc={doc}
            goDay={(d) => {
              nav('Overview')
              changeDay(d)
            }}
          />
        ) : competition ? (
          <League
            key={doc.day}
            doc={doc}
            live={live}
            onXP={() => modal({ type: 'xp' })}
            info={() => modal({ type: 'method' })}
            inspect={(row) => modal({ type: 'rival', row })}
          />
        ) : tab === 'Projects' ? (
          <Projects rows={base} full open={project} />
        ) : (
          <div className="columns">
            <section className="box stream">
              <div className="boxTitle">
                <div className="heading">
                  <h2>{needs ? 'Updates' : 'Threads'}</h2>
                  <span className="count">{needs ? display.length : rows.length}</span>
                </div>
                <div className="tools">
                  {searchbox}
                  <Select
                    options={[
                      ['', 'All statuses'],
                      ...Object.entries(states).filter(([s]) => !needs || ['stopped', 'done'].includes(s)),
                    ]}
                    label="Thread status"
                    value={f.status}
                    onChange={(v) => filter({ status: v })}
                    className={cx('iconFilter', f.status && 'filtered')}
                  >
                    <FadersHorizontal size={18} />
                    {f.status && <span>{states[f.status]}</span>}
                  </Select>
                </div>
              </div>
              {needs && (
                <div className="reviewMode">
                  <button aria-pressed={!all} onClick={() => showAll(false)}>
                    Needs review
                  </button>
                  <button aria-pressed={all} onClick={() => showAll(true)}>
                    Include reviewed
                  </button>
                </div>
              )}
              {(needs ? display : rows).map((t) => (
                <Thread
                  key={t.id}
                  t={t}
                  live={live}
                  reviewed={needs && doc.seen.includes(t.review)}
                  open={open}
                />
              ))}
              {!(needs ? display : rows).length && (
                <div className="empty">
                  {needs ? 'You’re caught up in this view.' : 'No threads match this view.'}
                  <button className="textButton" onClick={() => filters(defaultFilters)}>
                    Clear filters
                  </button>
                </div>
              )}
            </section>
            <aside>
              <Agents
                rows={visible(doc.threads, { scope: f.scope, host: f.host })}
                pick={(v) => filter({ agent: v })}
                value={f.agent}
                hosts={live ? doc.sources : null}
                setHost={(v) => filter({ host: v })}
                host={f.host}
              />
              <Projects rows={base} open={project} viewAll={() => changeTab('Projects')} />
              {live && (
                <button className="manager" onClick={() => modal({ type: 'system' })}>
                  <Sparkle weight="fill" />
                  <span>
                    <b>Neon · Extra High</b>
                    <small>
                      {doc.neon?.queue ? word(doc.neon.queue, 'update') + ' queued' : 'All threads reviewed'}
                    </small>
                  </span>
                  <CaretRight />
                </button>
              )}
            </aside>
          </div>
        )}
        <footer>
          <a href="https://github.com/CryptoJym/threadwatch" target="_blank" rel="noreferrer">
            Threadwatch Open Source <ArrowUpRight />
          </a>
          <span>
            {zone} · {dateLabel(doc.day, { month: 'long', day: 'numeric', year: 'numeric' })}
          </span>
        </footer>
      </main>
      <LevelUp doc={doc} live={live} onLeague={() => nav('League')} />
      {dialog && (
        <Dialog
          key={dialog.type}
          close={() => modal(null)}
          title={current?.title || dialog.key || 'Threadwatch details'}
        >
          {current && (
            <Detail
              t={current}
              mark={mark}
              seen={doc.seen.includes(current.review)}
              showProject={() => {
                if (current.day) {
                  changeDay(current.day)
                  return
                }
                project(projectKey(current))
              }}
            />
          )}
          {dialog.type === 'project' && (
            <>
              <div className="eyebrow">
                <Stack />
                {projectRows[0]?.company}
              </div>
              <h2>{projectRows[0]?.project || dialog.key}</h2>
              <p>
                {word(projectRows.length, 'thread')} · {totals(projectRows).done}/{totals(projectRows).tasks}{' '}
                tasks · {totals(projectRows).steps}/{totals(projectRows).subs} subtasks done
              </p>
              {projectRows.map((t) => (
                <Thread t={t} key={t.id} open={open} live={live} />
              ))}
            </>
          )}
          {dialog.type === 'xp' && <Rules rows={base} player={doc.player} />}
          {dialog.type === 'method' && doc.league && <Method data={doc.league} />}
          {dialog.type === 'rival' && doc.league && (
            <Rival data={doc.league} row={dialog.row} player={doc.player} />
          )}
          {dialog.type === 'system' && <System doc={doc} stale={stale} refresh={refresh} />}
          {error && <p className="warning">{error}</p>}
        </Dialog>
      )}
    </>
  )
}
createRoot(document.getElementById('root')).render(<App />)
