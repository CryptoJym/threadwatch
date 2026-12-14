import { useState, useMemo } from 'react'
import {
  ArrowRight,
  CaretLeft,
  CaretRight,
  DownloadSimple,
  Fire,
  Lightning,
  ChartLineUp,
  CalendarCheck,
  ChatsCircle,
  Info,
  CheckCircle,
} from '@phosphor-icons/react'
import { dateLabel, format, ago, zone } from './model.mjs'
import { avatar } from './levels.mjs'
import { Portrait } from './league.jsx'
import { move, shift, labels, unpack, sum, trend, csv } from './trends.mjs'
const full = (day) => dateLabel(day, { month: 'short', day: 'numeric', year: 'numeric' })
const month = (m) => (m.length === 4 ? m : dateLabel(m + '-01', { month: 'short', year: 'numeric' }))
const years = (first, last) => Array.from({ length: +last - Number(first) + 1 }, (_, i) => String(last - i))
function exportDays(data) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([csv(data)], { type: 'text/csv' }))
  a.download = 'threadwatch-daily-' + data.rows.at(-1)[0] + '.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
function Record({ player: p, year, rows }) {
  const { stage, title, remaining } = avatar(p)
  const current = rows.filter((r) => r.day.startsWith(year))
  return (
    <div className="record">
      <div className="runStat">
        <div>
          <Fire weight="fill" /> Work streak
        </div>
        <strong>
          {format(p.streak)} <span>days</span>
        </strong>
        <small>
          {p.streak ? 'Since ' + full(move(p.last, 1 - p.streak)) : 'No current run'} · Best {format(p.longest)}
        </small>
      </div>
      <div>
        <div>
          <ChatsCircle weight="duotone" /> Direct activity
        </div>
        <strong>
          {p.directStreak} <span>days</span>
        </strong>
        <small>Streak excluding days with code alone</small>
      </div>
      <div>
        <div>
          <CalendarCheck weight="duotone" /> Without commits
        </div>
        <strong>
          {sum(current, 'noCommit')} <span>days</span>
        </strong>
        <small>
          Of {sum(current, 'active')} documented workdays in {year}
        </small>
      </div>
      <div className="histLevel">
        <div>
          <Lightning weight="fill" /> {title} · {format(p.xp)} XP
        </div>
        <strong>
          Level {p.level} <Portrait stage={stage} player={p} />
        </strong>
        <small>
          {format(remaining)} XP to level {p.level + 1}
        </small>
      </div>
    </div>
  )
}
function Trend({ rows, day, select, today, first }) {
  const [metric, change] = useState('github')
  const [period, range] = useState('recent')
  const { series, peak, top, rise, all } = useMemo(
    () => trend(rows, today, metric, period),
    [rows, today, metric, period],
  )
  const label = (n) => month(n.key)
  const value = (n) => format(n.amount)
  const selected = series.find((n) => day.startsWith(n.key))
  return (
    <section className="historyBox trends">
      <div className="histHead">
        <h2>
          <ChartLineUp />
          Activity over time
        </h2>
        <div className="metricPick">
          <select aria-label="Activity measure" value={metric} onChange={(e) => change(e.target.value)}>
            {Object.entries(labels).map(([key, label]) => (
              <option value={key} key={key}>
                {label}
              </option>
            ))}
          </select>
          <select aria-label="Chart period" value={period} onChange={(e) => range(e.target.value)}>
            <option value="recent">Last 24 months</option>
            <option value="all">All years</option>
            {years(first.slice(0, 4), today.slice(0, 4)).map((y) => (
              <option key={y}>{y}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="plotReadout">
        <b>{selected ? label(selected) : labels[metric]}</b>
        <span>
          {selected ? value(selected) : format(series.reduce((s, n) => s + n.amount, 0))} {labels[metric]}
          {selected?.partial ? ' so far' : ''}
        </span>
      </div>
      <div className="plot" style={{ '--cols': series.length }}>
        {series.map((n, i) => {
          const gap = Math.ceil(series.length / 6)
          const show = (i % gap === 0 && i < series.length - gap * 0.65) || i === series.length - 1
          const title = label(n) + ' · ' + value(n)
          return (
            <button
              key={n.key}
              className={(n === peak && n.amount ? 'highest ' : '') + (n.partial ? 'incomplete' : '')}
              aria-label={title}
              title={title}
              aria-pressed={n === selected}
              onClick={() => select(n.high)}
            >
              <i style={{ height: Math.max(n.amount ? 2 : 0, (n.amount * 100) / (peak.amount || 1)) + '%' }} />
              <span>
                {show ? (all ? n.key : dateLabel(n.key + '-01', { month: 'short', year: '2-digit' })) : ''}
              </span>
              <em>{title}</em>
            </button>
          )
        })}
      </div>
      <div className="highlights">
        {rise && (
          <button className="strongest" onClick={() => select(rise.high)}>
            <small>Largest {all ? 'annual' : 'monthly'} increase</small>
            <b>
              {label(rise)} <span>+{format(rise.delta)}</span>
            </b>
            <small>
              {value(rise.previous)} to {value(rise)}
            </small>
          </button>
        )}
        {peak.amount > 0 ? (
          <button onClick={() => select(peak.high)}>
            <small>Peak {all ? 'year' : 'month'}</small>
            <b>
              {label(peak)} <span>{value(peak)}</span>
            </b>
            <small>{labels[metric]}</small>
          </button>
        ) : (
          <p>No matching activity in this period.</p>
        )}
        {top.daily > 0 && !['active', 'direct', 'noCommit'].includes(metric) && (
          <button onClick={() => select(top.high)}>
            <small>Peak day</small>
            <b>
              {full(top.high)} <span>{format(top.daily)}</span>
            </b>
            <small>{labels[metric]}</small>
          </button>
        )}
      </div>
      <small className="plotNote">
        Select a bar to inspect its busiest day. Stripes mark the current period. Counts reflect available
        records.
      </small>
    </section>
  )
}
function CheckDates({ rows, player, select, day }) {
  const streak = player.streak ? rows.filter((r) => r.active).slice(-player.streak) : []
  const measures = [
    ['noCommit', 'Without commits', (r) => r.noCommit],
    ['direct', 'Direct activity', (r) => r.direct],
    ['code', 'Code only', (r) => !r.direct],
    ['cross', 'Multiple sources', (r) => r.proof > 1],
    ['one', 'One source', (r) => r.proof === 1],
  ]
  const [view, setView] = useState('noCommit')
  const options = measures.map(([k, label, fn]) => [k, label, streak.filter(fn).reverse()])
  const test = measures.find(([k]) => view === k)[2]
  const [, label, items] = options.find(([k]) => k === view)
  if (!streak.length) return null
  return (
    <section className="historyBox inspectRun">
      <div className="histHead">
        <h2>Inside your {player.streak}-day streak</h2>
        <select aria-label="Streak evidence" value={view} onChange={(e) => setView(e.target.value)}>
          {options.map(([k, name, days]) => (
            <option key={k} value={k}>
              {name} ({days.length})
            </option>
          ))}
        </select>
      </div>
      <div className="proofStrip" role="img" aria-label={items.length + ' days · ' + label}>
        {streak.map((r) => (
          <i key={r.day} className={test(r) ? 'hit' : ''} />
        ))}
      </div>
      <div className="dayFoot">
        <small>
          {format(streak.filter((r) => r.proof > 1).length)} days have multiple sources.{' '}
          {format(sum(streak, 'noCommit'))} have no recorded commits.
        </small>
        {items.length > 0 ? (
          <select
            aria-label="Inspect a streak day"
            value={items.some((r) => r.day === day) ? day : ''}
            onChange={(e) => {
              if (e.target.value) select(e.target.value)
            }}
          >
            <option value="" disabled>
              Inspect one of {items.length} days
            </option>
            {items.map((r) => (
              <option key={r.day} value={r.day}>
                {full(r.day)}
              </option>
            ))}
          </select>
        ) : (
          <small>No matches</small>
        )}
      </div>
    </section>
  )
}
function Calendar({ lookup, day, first, today, select }) {
  const m = day.slice(0, 7)
  const days = Number(move(shift(m, 1) + '-01', -1).slice(-2))
  const offset = (new Date(m + '-01T12:00Z').getUTCDay() + 6) % 7
  const date = (i) => m + '-' + String(i + 1).padStart(2, '0')
  const jump = (n) => select([first, shift(m, n) + '-01', today].sort()[1])
  return (
    <section className="historyBox calendar">
      <div className="histHead">
        <h2>{dateLabel(m + '-01', { month: 'long', year: 'numeric' })}</h2>
        <div className="calTools">
          <button onClick={() => jump(-1)} disabled={m === first.slice(0, 7)} aria-label="Previous month">
            <CaretLeft />
          </button>
          <button onClick={() => select(today)}>Today</button>
          <button onClick={() => jump(1)} disabled={m === today.slice(0, 7)} aria-label="Next month">
            <CaretRight />
          </button>
        </div>
      </div>
      <div className="dateGrid">
        {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => (
          <small key={d}>{d}</small>
        ))}
        {Array.from({ length: days }, (_, i) => {
          const d = date(i),
            row = lookup.get(d)
          const type = !row?.active ? 'unknown' : row.proof >= 2 ? 'cross' : row.direct ? 'single' : 'code'
          return (
            <button
              key={d}
              aria-label={full(d)}
              aria-pressed={d === day}
              className={type}
              style={i === 0 ? { gridColumnStart: offset + 1 } : undefined}
              onClick={() => select(d)}
              disabled={d > today || d < first}
            >
              {i + 1}
            </button>
          )
        })}
      </div>
      <div className="legend">
        {[
          ['cross', 'Multiple sources'],
          ['single', 'Direct only'],
          ['code', 'Code only'],
          ['unknown', 'Unverified'],
        ].map(([c, name]) => (
          <span key={c}>
            <i className={c} />
            {name}
          </span>
        ))}
      </div>
    </section>
  )
}
function Details({ doc, day, select, first, row, goDay }) {
  const count = (k) => row?.[k] || 0
  const agentNames = ['Codex', 'ChatGPT', 'Claude', 'Cursor', 'Antigravity', 'T3', 'Grok'].filter(count)
  const lines = [
    ['Agent inputs', count('asks'), agentNames.map((k) => k + ' ' + format(count(k))).join(' · ')],
    ['Thread starts recovered from index', count('starts')],
    ['Work emails sent', count('sent')],
    ['Work texts sent', count('texts')],
    ['Meeting records', count('meet')],
    ['GitHub contributions', count('github'), format(count('commits')) + ' commit contributions'],
    ['Authored PRs merged', count('merged')],
    ['Local commits', count('local')],
    ['Files with saved versions', count('edits')],
    ['Completed tasks', count('tasks')],
    [day < doc.archive.tracking ? 'Plan steps closed' : 'Completed subtasks', count('steps')],
  ]
  return (
    <section className="historyBox proofPanel">
      <div className="histHead">
        <h2>Daily evidence</h2>
        <input
          aria-label="Inspect a date"
          type="date"
          value={day}
          min={first}
          max={doc.day}
          onChange={(e) => {
            const v = e.target.value
            if (v && v >= first && v <= doc.day) select(v)
          }}
        />
      </div>
      <div className="dayAssessment" aria-live="polite">
        <span>
          {row?.active ? <CheckCircle weight="fill" /> : <Info />}
          {row?.proof > 1
            ? 'Corroborated workday'
            : row?.direct
              ? 'Direct activity'
              : row?.active
                ? 'Code activity only'
                : 'Unverified day'}
        </span>
        <b>+{format(count('xp') + count('bonus'))} XP</b>
      </div>
      {lines
        .filter(([, n]) => n)
        .map(([name, n, detail]) => (
          <div className="proofLine" key={name}>
            <div>
              {name}
              {detail && <small>{detail}</small>}
            </div>
            <b>{format(n)}</b>
          </div>
        ))}
      {!row?.active && <p>No qualifying activity found. This date stays unknown.</p>}
      <div className="dayFoot">
        <small>
          {row?.noCommit ? 'No commits recorded. ' : ''}
          {count('bonus') ? 'Includes ' + count('bonus') + ' league XP. ' : ''}{' '}
          {day < doc.archive.tracking ? 'Recovered from archives.' : 'Tracked by Threadwatch.'}
        </small>
        {doc.days.includes(day) && (
          <button onClick={() => goDay(day)}>
            Open threads <ArrowRight />
          </button>
        )}
      </div>
    </section>
  )
}
function Method({ rows, player: p, data }) {
  const n = (k) => format(sum(rows, k))
  const historical = rows.filter((r) => r.day < data.tracking)
  const corroboratedCount = p.corroborated ?? rows.filter((r) => r.proof > 1).length
  return (
    <details className="historyBox sourcesNote" id="methodology">
      <summary>What counts toward your streak and XP?</summary>
      <div className="explain">
        <div>
          <h3>One day, one credit</h3>
          <p>
            Across {format(p.activeDays)} recorded workdays, {format(p.directDays)} have direct activity and{' '}
            {format(corroboratedCount)} have at least two kinds of evidence. Workdays include personal projects.
          </p>
          <p>
            Direct activity covers user requests, surviving thread starts, filtered outbound work correspondence
            and meeting summaries indicating participation. A work text needs a work reference, a work channel
            or a technical exchange in an established work conversation. A scheduled meeting alone never counts.
          </p>
          <p>
            GitHub activity or a matching Git author can qualify a code-only day. Those records can include
            delegated work. GitHub and local commits are one source family. Authored PRs merged later, file
            versions and agent replies cannot extend a streak by themselves.
          </p>
        </div>
        <div>
          <h3>
            Level {p.level} · {format(p.xp)} XP
          </h3>
          <p>
            {n('asks')} inputs × 1, {n('tasks')} completed tasks × 10 and {n('steps')} completed steps × 3, plus{' '}
            {format(p.bonus)} league XP. Every 1,000 XP earns a level.
          </p>
          <p>
            Before {full(data.tracking)}, {format(sum(historical, 'asks'))} inputs and{' '}
            {format(sum(historical, 'steps'))} plan steps were recovered. A step had to move from pending or in
            progress to completed. Thread starts with missing messages give no XP. Older task closures without
            evidence stay unscored.
          </p>
          <p>
            Configured local dates apply except for GitHub’s contribution calendar. The current day stays open. Gaps mean
            missing evidence. A streak measures recorded activity. It says little about hours, quality or skill.
          </p>
        </div>
        <div>
          <h3>Coverage and verification</h3>
          <p>
            Threadwatch updates connected devices live. GitHub checks hourly and optional work correspondence every 15
            minutes. Meetings, exported chats, editor versions and local Git history reflect the last reconstruction.
            Some accounts and archives have gaps.
          </p>
          <p>
            {Object.entries({ github: 'GitHub', sent: 'Mail', texts: 'Messages', rebuild: 'Archive scan' }).map(
              ([key, label]) => (
                <span key={key}>
                  {label} · {data.sync[key] ? ago(data.sync[key]) : 'No refresh yet'}
                  <br />
                </span>
              ),
            )}
          </p>
          <p>
            Only activity counts appear here. The public league uses comparable GitHub records. Private evidence
            never increases public rank.
          </p>
          <a
            href="https://www.microsoft.com/en-us/research/publication/the-space-of-developer-productivity-theres-more-to-it-than-you-think/"
            target="_blank"
            rel="noreferrer"
          >
            Read about SPACE ↗
          </a>
        </div>
      </div>
    </details>
  )
}
export function WorkHistory({ doc, goDay }) {
  const [selected, setSelected] = useState(null),
    data = doc.archive
  const rows = useMemo(() => (data ? unpack(data) : []), [data])
  const select = (value) => setSelected(value < rows[0].day ? rows[0].day : value > doc.day ? doc.day : value)
  const lookup = useMemo(() => new Map(rows.map((r) => [r.day, r])), [rows])
  if (!rows.length) return <section className="box empty">Loading the latest calendar…</section>
  const first = rows[0].day,
    day = selected || doc.day
  return (
    <div className="workHistory">
      <Record player={doc.player} year={doc.day.slice(0, 4)} rows={rows} />
      <Trend rows={rows} day={day} select={select} today={doc.day} first={first} />
      <CheckDates rows={rows} player={doc.player} select={select} day={day} />
      <div className="proofGrid">
        <Calendar {...{ lookup, day, first, select }} today={doc.day} />
        <Details {...{ doc, day, first, select, goDay }} row={lookup.get(day)} />
      </div>
      <Method rows={rows} player={doc.player} data={data} />
      <div className="histBottom">
        <small>
          Available records from {full(first)} through {full(doc.day)} · {zone}
        </small>
        <button onClick={() => exportDays(data)}>
          <DownloadSimple /> Download daily counts
        </button>
      </div>
    </div>
  )
}
