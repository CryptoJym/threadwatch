import {
  useCabinetSkin,
  SkinSwitcher,
  DailyQuestDeck,
  ThreadBounty,
  CelebrateBurst,
  Portrait,
  LevelUp,
  FocusStrip,
} from './gamify.jsx'
import {
  useStudioPrefs,
  PeriodBar,
  ChronoHorizonHero,
  ComparativeBench,
  WorkflowsMatrix,
  QualityObservatory,
  QualityStampBar,
  AmbientAudioControl,
  TrendGoalsBar,
} from './atelier.jsx'
import { WiredBackdrop } from './wired-bg.jsx'
import { TacticalHud, HUD_SCENES } from './hud.jsx'
import { TrajectoryDeck } from './trajectory.jsx'
import { ambientSynth } from './synth.mjs'
import { computeWindowComparison, shiftDayIso } from './windows.mjs'
import {
  computeWorkQuality,
  loadQualityStamps,
  saveQualityStamps,
  analyzeThreadFriction,
} from './quality.mjs'
import {
  deriveManager,
  computeCustomScore,
  loadSavedWeights,
  normalizeWeights,
} from './manager-model.mjs'
import { avatar, skins, xpForLevel } from './levels.mjs'
import { useState, useRef, useEffect, useMemo, lazy, Suspense, memo } from 'react'
import { createRoot } from 'react-dom/client'
import {
  CheckCircle,
  ChatsCircle,
  Stack,
  Trophy,
  CalendarBlank,
  ArrowUpRight,
  Broadcast,
  Monitor,
  Laptop,
  FadersHorizontal,
  BellRinging,
  CaretLeft,
  ArrowCounterClockwise,
  MagnifyingGlass,
  Sparkle,
  Check,
  X,
  ArrowRight,
  Circle,
  CaretRight,
  CaretDown,
  ArrowClockwise,
  SlidersHorizontal,
  SignOut,
  UserCircle,
  Key,
  Trash,
  UsersThree,
  Copy,
  PaintBrushBroad,
  Brain,
  Lightning,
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
  visible,
  states,
  reviews,
  resolveReviewNav,
} from './model.mjs'

// Lazy-loaded secondary tabs & heavy modals (code-split into immutable content-hashed chunks)
const WorkHistory = lazy(() => import('./history.jsx').then((m) => ({ default: m.WorkHistory })))
const League = lazy(() => import('./league.jsx').then((m) => ({ default: m.League })))
const Method = lazy(() => import('./league.jsx').then((m) => ({ default: m.Method })))
const Rival = lazy(() => import('./league.jsx').then((m) => ({ default: m.Rival })))
const FocusDashboard = lazy(() => import('./manager.jsx').then((m) => ({ default: m.FocusDashboard })))
const SelfMetricsEditor = lazy(() => import('./manager.jsx').then((m) => ({ default: m.SelfMetricsEditor })))
const StudioCustomizer = lazy(() => import('./studio-modal.jsx'))
const CommandPalette = lazy(() => import('./command.jsx'))
const NeonCommsDrawer = lazy(() => import('./comms-drawer.jsx'))

const SNAPSHOT_CACHE_KEY = 'tw.snapshotCache.v2'
const PAST_DAY_CACHE_KEY = 'tw.pastDayCache.v1'
const API_MODE_CACHE_KEY = 'tw.apiMode.v1'

function readCachedMode() {
  try {
    const m = localStorage.getItem(API_MODE_CACHE_KEY)
    if (m === 'single' || m === 'v1') return m
  } catch {}
  return 'detect'
}

function readCachedSnapshot() {
  try {
    const raw = localStorage.getItem(SNAPSHOT_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed && parsed.doc && typeof parsed.doc === 'object' && Array.isArray(parsed.doc.threads)) {
      return parsed
    }
  } catch {}
  return null
}

function saveCachedSnapshot(doc, etag = '') {
  try {
    if (!doc?.day) return
    localStorage.setItem(SNAPSHOT_CACHE_KEY, JSON.stringify({ doc, etag, savedAt: Date.now() }))
  } catch {}
}

function readPastDayCache() {
  try {
    const raw = localStorage.getItem(PAST_DAY_CACHE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writePastDayCache(cache) {
  try {
    // Keep at most 14 most-recent cached days so localStorage stays compact & fast
    const entries = Object.entries(cache)
      .sort((a, b) => b[0].localeCompare(a[0]))
      .slice(0, 14)
    localStorage.setItem(PAST_DAY_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {}
}

function PanelFallback() {
  return (
    <div className="panelSkeleton" role="status" aria-label="Loading module">
      <div className="skelBar skelLg" />
      <div className="skelGrid">
        <div className="skelCard" />
        <div className="skelCard" />
        <div className="skelCard" />
      </div>
    </div>
  )
}

function BootSkeleton() {
  return (
    <main className="wrap bootSkeleton" role="status" aria-label="Opening Threadwatch">
      <div className="skelTopBar">
        <div className="skelBar skelMd" />
        <div className="skelBar skelSm" />
      </div>
      <div className="skelHero">
        <div className="skelKpis">
          <div className="skelKpi" />
          <div className="skelKpi" />
          <div className="skelKpi" />
          <div className="skelKpi" />
        </div>
        <div className="skelWave" />
      </div>
      <div className="skelGrid">
        <div className="skelCard" />
        <div className="skelCard" />
        <div className="skelCard" />
      </div>
    </main>
  )
}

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
  const name = String(agent || 'Agent')
  return (
    <span className={cx('agentLogo', large && 'large')} style={{ background: agentColor(name) }}>
      {['Codex', 'Antigravity', 'Claude', 'Cursor'].includes(name) ? (
        <img src={'/threads/' + name.toLowerCase() + '.svg'} alt="" />
      ) : (
        <span>{name.startsWith('T3') ? 'T3' : name.slice(0, 1).toUpperCase()}</span>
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
function Ticker({ items, open, review, index, onIndex }) {
  const [localIndex, setLocalIndex] = useState(0),
    [pause, setPause] = useState(false)
  const curIdx = typeof index === 'number' ? index : localIndex
  const go = typeof onIndex === 'function' ? onIndex : setLocalIndex
  const n = items.length
  useEffect(() => {
    if (pause || n < 2 || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let tm = setInterval(() => {
      if (!document.hidden) go((i) => (i + 1) % n)
    }, 12500)
    return () => clearInterval(tm)
  }, [pause, n, go])
  if (!n) return null
  const idx = ((curIdx % n) + n) % n,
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
        <BellRinging size={17} weight="duotone" />
        {n} to review
      </button>
      <button className="news" onClick={() => open(t, { fromQueue: true, queueIndex: idx })} key={t.id}>
        <span>{t.company === 'Sorting' ? t.title : t.project + ' · ' + t.title}</span>
        <span className="newsState">
          {t.status === 'done' ? 'finished' : t.error ? 'hit an error' : 'stopped'} · {ago(t.last)}
        </span>
        <ArrowUpRight weight="bold" />
      </button>
      <button
        type="button"
        className="tickerSprintBtn"
        onClick={() => open(t, { fromQueue: true, queueIndex: idx })}
        title="Launch keyboard Review Sprint (A Approve, 1-3 Quality, Arrows Step)"
      >
        <Lightning size={13} weight="fill" />
        Sprint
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
const Thread = memo(function Thread({ t, open, live, reviewed = false }) {
  return (
    <button className={'thread st-rail-' + (reviewed ? 'done' : t.status)} onClick={() => open(t)}>
      <Agent agent={t.agent} />
      <span className="threadInfo">
        <b>{t.title}</b>
        <span className="threadSubRow">
          <small>
            {t.company === 'Sorting' ? 'Neon is reviewing' : t.company === t.project ? t.company : projectKey(t)}
          </small>
          <ThreadBounty t={t} />
        </span>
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
})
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
function Project({ list, onClick, meta }) {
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
      {meta && (
        <div className="projMetaBadges">
          {meta.bucketName && <span className="bucketMini">{meta.bucketName}</span>}
          {meta.status && <span className={'progStatus st-' + meta.status}>{meta.status}</span>}
          {meta.improvementsToday > 0 && (
            <small>
              +{meta.improvementsToday} {meta.improvementsToday === 1 ? 'improvement' : 'improvements'}
            </small>
          )}
        </div>
      )}
    </button>
  )
}
function Projects({ rows, full, open, viewAll, manager }) {
  const list = group(
    rows.filter((t) => t.company !== 'Sorting'),
    projectKey,
  ).sort((a, b) => b[1].length - a[1].length || b[1][0].last - a[1][0].last)
  const bucketNames = new Map((manager?.buckets || []).map((b) => [b.id, b.name]))
  const projMeta = new Map(
    (manager?.projects || []).map((p) => [
      p.key,
      { ...p, bucketName: bucketNames.get(p.bucketId) || '' },
    ]),
  )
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
          <Project key={k} list={items} onClick={() => open(k)} meta={projMeta.get(k)} />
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
function Detail({
  t,
  seen,
  mark,
  showProject,
  qualityStamp = '',
  onStamp,
  reviewNav = null,
  onStep,
  onClose,
  onAskNeon,
  busy = false,
}) {
  const s = totals([t])
  const diag = analyzeThreadFriction(t)
  const tasks = Array.isArray(t.tasks) ? t.tasks : []
  const hosts = Array.isArray(t.hosts) ? t.hosts : []
  const stampKey = t.id || t.review
  const topRef = useRef(null)
  const isReviewable = ['stopped', 'done'].includes(t.status)
  const hasNext = Boolean(reviewNav?.next)
  const hasPrev = Boolean(reviewNav?.prev)

  useEffect(() => {
    const dlg = topRef.current?.closest('dialog')
    if (dlg) dlg.scrollTop = 0
  }, [t.id, t.day])

  useEffect(() => {
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const tag = e.target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (reviewNav && onStep && e.key === 'ArrowRight' && reviewNav.next) {
        e.preventDefault()
        onStep(reviewNav.next, reviewNav.nextIndex)
      } else if (reviewNav && onStep && e.key === 'ArrowLeft' && reviewNav.prev) {
        e.preventDefault()
        onStep(reviewNav.prev, reviewNav.prevIndex)
      } else if ((e.key === 'a' || e.key === 'A') && isReviewable && !seen && !busy) {
        e.preventDefault()
        mark(t, {
          advanceTo: hasNext ? reviewNav.next : null,
          nextQueueIndex: hasNext ? reviewNav.afterApproveIndex : 0,
          closeAfter: Boolean(reviewNav && !hasNext),
        })
      } else if (onStamp && ['1', '2', '3'].includes(e.key)) {
        e.preventDefault()
        const ratings = ['craft', 'solid', 'rework']
        const nextRating = ratings[Number(e.key) - 1]
        onStamp(stampKey, qualityStamp === nextRating ? '' : nextRating)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [reviewNav, onStep, isReviewable, seen, busy, mark, t, hasNext, onStamp, stampKey, qualityStamp])

  const queuePct = reviewNav?.total > 0 && reviewNav.inQueue ? Math.round((reviewNav.position / reviewNav.total) * 100) : 0

  return (
    <div ref={topRef} className="detailBody">
      {reviewNav && reviewNav.total > 0 && (
        <div className="reviewQueueWrap">
          {reviewNav.inQueue && (
            <div className="reviewProgressRail" aria-hidden="true">
              <span style={{ width: `${Math.max(4, queuePct)}%` }} />
            </div>
          )}
          <div className="reviewQueueBar">
            <span className="reviewQueueMeta">
              <BellRinging size={14} weight="duotone" />
              {reviewNav.inQueue ? (
                <>
                  Review Sprint <strong>{reviewNav.position}</strong> of <strong>{reviewNav.total}</strong>
                </>
              ) : (
                <>
                  <strong>{reviewNav.total}</strong> remaining to review
                </>
              )}
              <span className="reviewShortcutHint">
                <kbd>A</kbd> Approve · <kbd>1-3</kbd> Rate · <kbd>←</kbd>/<kbd>→</kbd> Step
              </span>
            </span>
            <div className="reviewQueueStep">
              <button
                type="button"
                disabled={!hasPrev || busy}
                onClick={() => hasPrev && onStep?.(reviewNav.prev, reviewNav.prevIndex)}
                aria-label="Previous review item"
              >
                <CaretLeft /> Prev
              </button>
              <button
                type="button"
                disabled={!hasNext || busy}
                onClick={() => hasNext && onStep?.(reviewNav.next, reviewNav.nextIndex)}
                aria-label="Next review item"
              >
                Next <CaretRight />
              </button>
            </div>
          </div>
        </div>
      )}
      <div className="eyebrow">
        <Agent agent={t.agent} />
        {t.agent || 'Agent'} {hosts.length > 0 && <><span>·</span> {hosts.join(' + ')}</>}
      </div>
      <h2>{t.title || 'Untitled thread'}</h2>
      <div className="meta">
        <Status t={t} />
        <small>
          {t.day ? dateLabel(t.day) + ' · ' : ''}
          {t.last ? `${timeLabel(t.last)} ${zoneShort(t.last)}` : 'Active'}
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
            : Date.now() / 1000 - (t.active || 0) >= 2700
              ? 'No activity for at least 45 minutes.'
              : 'Neon flagged this thread for a check-in.'}
        </p>
      )}
      <div className="detailStats">
        {word(s.asks, 'interaction')} · {s.replies} agent {s.replies === 1 ? 'reply' : 'replies'} · {diag.autonomyRatio}×
        autonomy · {diag.leverageXp} leverage XP
      </div>
      {diag.hasFriction && (
        <div className="detailFrictionBox" role="region" aria-label="Thread friction breakdown">
          <div className="detailFrictionHead">
            <b>Why this thread registered friction</b>
            <div className="xrayChips">
              {diag.reasons.map((r) => (
                <span key={r.code} className={'frictionChip code-' + r.code}>
                  {r.label}
                </span>
              ))}
            </div>
          </div>
          <ul>
            {diag.reasons.map((r) => (
              <li key={r.code}>
                <b>{r.label}:</b> {r.detail}
              </li>
            ))}
          </ul>
          <div className="detailFrictionFoot">
            <small>
              <b>How to automate:</b> {diag.reasons[0]?.automationHint}
            </small>
            {onAskNeon && (
              <button
                type="button"
                className="outline"
                onClick={() =>
                  onAskNeon(
                    `Why did "${t.title}" (${t.agent}, ${t.project}) trigger friction (${diag.reasons
                      .map((r) => `${r.label}: ${r.detail}`)
                      .join('; ')}) and what exact automation, skill, or guard should we build so I don't have to interject next time?`,
                    {
                      id: t.id,
                      title: t.title,
                      project: t.project,
                      agent: t.agent,
                      asks: diag.asks,
                      tasksDone: diag.tasksDone,
                      friction: diag.reasons.map((r) => r.label),
                    },
                  )
                }
              >
                <Brain size={14} weight="duotone" /> Ask Neon how to automate
              </button>
            )}
          </div>
        </div>
      )}
      {onStamp && (
        <div className="detailQualityRow">
          <span>Your quality rating</span>
          <QualityStampBar threadId={stampKey} value={qualityStamp} onStamp={onStamp} />
        </div>
      )}
      {tasks.length > 0 && (
        <h3>
          Tasks{' '}
          <span>
            {s.done}/{s.tasks}
          </span>
        </h3>
      )}
      {tasks.map((task, i) => (
        <section className="checklist" key={i}>
          {[task, ...(Array.isArray(task.steps) ? task.steps : [])].map((item, j) => (
            <div className={cx(j && 'nested', item.done && 'complete')} key={j}>
              {item.done ? <CheckCircle weight="fill" /> : <Circle />}
              <span>{item.name}</span>
              {item.done > 0 && <small>{timeLabel(item.done)}</small>}
            </div>
          ))}
        </section>
      ))}
      {t.pending && <p className="note">Neon has an update queued. Totals may change.</p>}
      <div className="actions detailActions">
        <div className="actionGroup">
          {t.link && (
            <a className="outline" href={'codex://threads/' + t.link}>
              Open in Codex <ArrowUpRight />
            </a>
          )}
          {onClose && (
            <button type="button" className="outline" onClick={onClose}>
              Close
            </button>
          )}
        </div>
        <div className="actionGroup">
          {isReviewable && !seen && hasNext && (
            <button
              type="button"
              className="outline"
              disabled={busy}
              onClick={() => onStep?.(reviewNav.next, reviewNav.nextIndex)}
            >
              Next <CaretRight />
            </button>
          )}
          {isReviewable && !seen && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() =>
                mark(t, {
                  advanceTo: hasNext ? reviewNav.next : null,
                  nextQueueIndex: hasNext ? reviewNav.afterApproveIndex : 0,
                  closeAfter: Boolean(reviewNav && !hasNext),
                })
              }
            >
              <Check />
              {hasNext ? 'Approve & Next' : reviewNav ? 'Approve & Close' : 'Mark reviewed'}
              {hasNext && <ArrowRight />}
            </button>
          )}
          {isReviewable && seen && (
            <>
              <button type="button" className="outline" disabled={busy} onClick={() => mark(t)}>
                <ArrowCounterClockwise />
                Undo review
              </button>
              {hasNext && (
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => onStep?.(reviewNav.next, reviewNav.nextIndex)}
                >
                  Next <ArrowRight />
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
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
        {doc.published
          ? `Last published ${timeLabel(doc.published)} ${zoneShort(doc.published)}. `
          : 'Waiting for the first device pulse. '}
        {stale && 'One or more sources are delayed. '}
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
  const av = player ? avatar(player) : null
  const leverageTotal = (Array.isArray(rows) ? rows : []).reduce((n, t) => n + analyzeThreadFriction(t).leverageXp, 0)
  return (
    <>
      <div className="eyebrow">
        <Trophy />
        Scaling XP &amp; Autonomy Rules
      </div>
      <h2>
        {format(s.xp)} XP earned · {format(leverageTotal)} Leverage XP
      </h2>
      <div className="rulelist">
        {[
          [s.done, 'tasks completed', 10],
          [s.steps, 'subtasks completed', 3],
          [s.asks, 'interactions (capped at 3/thread for leverage XP)', 1],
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
        Autonomy-first rule: threads that ship verified tasks with ≤ 3 human interjections earn a{' '}
        <b>1.35× Ghost Autonomy bonus</b>. High-interjection hand-holding threads cap interaction XP at 3 per thread so
        babysitting an agent never out-scores real automation.
      </p>
      {player && av && (
        <>
          <h3>
            LV {av.level} · {av.title} ({av.layerTag})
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
              <span>Cumulative Avatar XP</span>
              <b>{format(player.xp)} XP</b>
            </div>
            <div>
              <span>
                Progress to LV {av.level + 1} (step scales: {format(av.stepSize)} XP)
              </span>
              <b>
                {format(av.intoLevel)} / {format(av.stepSize)} XP
              </b>
            </div>
          </div>
          <h3>Wired Rank Ladder (400 + 140 × (L−1) XP per level)</h3>
          <div className="rulelist">
            {skins.map(([rankTitle, unlock, layerTag]) => (
              <div key={rankTitle}>
                <span>
                  {layerTag} · <b>{rankTitle}</b> (LV {unlock})
                </span>
                <b>{format(xpForLevel(unlock))} XP</b>
              </div>
            ))}
          </div>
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
const TAB_FROM_HASH = {
  '#workflows': 'Workflows',
  '#focus': 'Focus',
  '#projects': 'Projects',
  '#review': 'Review',
  '#league': 'League',
  '#history': 'History',
}
const HASH_FROM_TAB = {
  Overview: '',
  Workflows: '#workflows',
  Focus: '#focus',
  Projects: '#projects',
  Review: '#review',
  League: '#league',
  History: '#history',
}
const IS_LOOPBACK =
  typeof location !== 'undefined' && ['127.0.0.1', 'localhost', '::1'].includes(location.hostname)

const DEMO_PARTICIPANTS = [
  { github_id: 900101, github_login: 'aria-lin', display_name: 'Aria Lin', timezone: 'America/Denver' },
  { github_id: 900202, github_login: 'devon-park', display_name: 'Devon Park', timezone: 'America/New_York' },
]

function PublicProfilePage({ login }) {
  useCabinetSkin()
  const [card, setCard] = useState(null)
  const [status, setStatus] = useState('loading')
  useEffect(() => {
    fetch('/api/v1/u/' + encodeURIComponent(login), { cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) {
          setStatus('notfound')
          return
        }
        setCard(await r.json())
        setStatus('ok')
      })
      .catch(() => setStatus('notfound'))
  }, [login])
  if (status === 'loading') {
    return (
      <main className="loading">
        <img width="42" src="/threads/mark.svg" alt="" />
        <b>Loading builder card…</b>
      </main>
    )
  }
  if (status !== 'ok' || !card) {
    return (
      <main className="authGate">
        <div className="eyebrow">
          <img width="26" src="/threads/mark.svg" alt="" />
          Threadwatch
        </div>
        <h1>Builder profile unavailable</h1>
        <p>This builder has not enabled a public profile card or does not exist.</p>
        <a className="primary" href="/threads/">
          Open Threadwatch <ArrowRight weight="bold" />
        </a>
      </main>
    )
  }
  const gh = card.verified_github
  const tel = card.collector_telemetry
  return (
    <main className="authGate">
      <div className="eyebrow">
        <img width="26" src="/threads/mark.svg" alt="" />
        Verified Builder Card
      </div>
      <h1>{card.user.display_name || '@' + card.user.github_login}</h1>
      <p>@{card.user.github_login}</p>
      {gh && (
        <div className="rulelist">
          <div>
            <span>Global League Rank (Verified GitHub)</span>
            <b>
              #{gh.rank} of {gh.total_players} ({gh.points.toFixed(1)} pts)
            </b>
          </div>
          <div>
            <span>7-day Public Merged PRs</span>
            <b>{format(gh.merges_7d)}</b>
          </div>
          <div>
            <span>7-day Public Commits</span>
            <b>{format(gh.commits_7d)}</b>
          </div>
          <div>
            <span>Active Days (7d)</span>
            <b>{gh.active_days_7d} / 7</b>
          </div>
        </div>
      )}
      {tel && (
        <div className="rulelist">
          <div>
            <span>Level (Collector Telemetry)</span>
            <b>Level {tel.level}</b>
          </div>
          <div>
            <span>Total XP</span>
            <b>{format(tel.total_xp)} XP</b>
          </div>
          <div>
            <span>Work Streak</span>
            <b>{tel.streak} days</b>
          </div>
        </div>
      )}
      <a className="primary" href="/threads/">
        Open Threadwatch <ArrowRight weight="bold" />
      </a>
    </main>
  )
}

function AuthGate({ onDevLogin, busy, error, redirectTo = '/threads/', skin, onSkinChange }) {
  const [localSkin, setLocalSkin] = useCabinetSkin()
  const activeSkin = skin ?? localSkin
  const handleSkin = onSkinChange || setLocalSkin
  const oauthHref =
    '/api/v1/auth/github/start' + (redirectTo ? '?redirect_to=' + encodeURIComponent(redirectTo) : '')
  return (
    <main className="authGate">
      <div className="authGateTop">
        <div className="eyebrow">
          <img width="28" src="/threads/mark.svg" alt="" />
          Threadwatch Multi-User
        </div>
        <SkinSwitcher skin={activeSkin} onChange={handleSkin} />
      </div>
      <h1>Personal focus &amp; competitive builder leagues</h1>
      <p>
        Track your private threads, strategic buckets, daily project improvements, and Gemini 4 Neon Extra High
        efficiency scorecards completely separately—while competing fairly on server-verified public GitHub output.
      </p>
      <a className="primary" href={oauthHref}>
        Sign in with GitHub <ArrowUpRight weight="bold" />
      </a>
      {IS_LOOPBACK && (
        <div className="demoSwitchRow">
          <small>Local preview participants (synthetic fixtures · strict per-user isolation):</small>
          {DEMO_PARTICIPANTS.map((p) => (
            <button
              key={p.github_login}
              className="demoUserBtn"
              disabled={busy}
              onClick={() => onDevLogin(p)}
            >
              <span>
                <b>{p.display_name}</b>
                <small>
                  @{p.github_login} · {p.timezone}
                </small>
              </span>
              <ArrowRight />
            </button>
          ))}
        </div>
      )}
      {error && <p className="warning">{error}</p>}
    </main>
  )
}

function AccountPanel({ me, initialCode = '', onRevoke, onApproveCode, onLogout, onDevLogin, busy }) {
  const [code, setCode] = useState(initialCode)
  const [msg, setMsg] = useState('')
  const approve = async (e) => {
    e.preventDefault()
    if (!code.trim()) return
    const res = await onApproveCode(code.trim().toUpperCase())
    setMsg(res.ok ? 'Device paired! Your local collector can publish now.' : res.error || 'Could not approve code.')
    if (res.ok) setCode('')
  }
  const user = me?.user || me || {}
  const devices = me?.devices || []
  return (
    <>
      <div className="eyebrow">
        <UserCircle />
        Account &amp; Devices
      </div>
      <h2>{user.display_name || '@' + (user.github_login || 'builder')}</h2>
      <p>
        Signed in as <b>@{user.github_login}</b>. Your tasks, strategic buckets, and Neon scorecards are strictly
        private to your account.
      </p>
      <h3>
        <Key /> Pair a collector device
      </h3>
      <form className="formStack" onSubmit={approve}>
        <label className="formField">
          Device pairing code (from CLI)
          <input
            type="text"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="ABCD-1234"
            aria-label="Device pairing code"
          />
        </label>
        <button className="primary" type="submit" disabled={busy || !code.trim()}>
          Approve device
        </button>
        {msg && <small>{msg}</small>}
      </form>
      <h3>
        Connected collector devices <span>{devices.length}</span>
      </h3>
      {devices.length === 0 ? (
        <p className="note">No active collector devices paired yet.</p>
      ) : (
        <div className="rulelist">
          {devices.map((d) => (
            <div key={d.id}>
              <span>
                <b>{d.device_name || d.id}</b>
                <small> · {d.last_seen_at ? 'Last pulse ' + ago(d.last_seen_at) : 'Waiting for pulse'}</small>
              </span>
              <button className="textButton" onClick={() => onRevoke(d.id)} disabled={busy}>
                <Trash size={14} /> Revoke
              </button>
            </div>
          ))}
        </div>
      )}
      {IS_LOOPBACK && (
        <>
          <h3>Switch synthetic preview participant</h3>
          <div className="demoSwitchRow" style={{ borderTop: 0, paddingTop: 0 }}>
            {DEMO_PARTICIPANTS.map((p) => (
              <button
                key={p.github_login}
                className="demoUserBtn"
                disabled={busy || p.github_login === user.github_login}
                onClick={() => onDevLogin(p)}
              >
                <span>
                  <b>{p.display_name}</b>
                  <small>
                    @{p.github_login}
                    {p.github_login === user.github_login ? ' · Active' : ''}
                  </small>
                </span>
                <ArrowRight />
              </button>
            ))}
          </div>
        </>
      )}
      <div className="actions">
        <button className="outline" onClick={onLogout} disabled={busy}>
          <SignOut /> Sign out
        </button>
      </div>
    </>
  )
}

function RoomModal({ initialMode = 'create', initialJoinCode = '', onCreate, onJoin, busy }) {
  const [mode, setMode] = useState(initialMode)
  const [name, setName] = useState('')
  const [visibility, setVisibility] = useState('invite')
  const [coop, setCoop] = useState(true)
  const [joinCode, setJoinCode] = useState(initialJoinCode)
  const [result, setResult] = useState(null)
  const [err, setErr] = useState('')
  const [copied, setCopied] = useState(false)

  const submitCreate = async (e) => {
    e.preventDefault()
    setErr('')
    const res = await onCreate({
      name: name.trim(),
      visibility,
      scoring_mode: visibility === 'invite' && coop ? 'coop_xp' : 'github_verified',
    })
    if (!res.ok) {
      setErr(res.error || 'Could not create room.')
      return
    }
    setResult(res)
  }
  const submitJoin = async (e) => {
    e.preventDefault()
    setErr('')
    const res = await onJoin(joinCode.trim())
    if (!res.ok) setErr(res.error || 'Could not join room. Check the invite code or room slug.')
  }
  const copyInvite = async () => {
    if (!result?.invite_code) return
    try {
      await navigator.clipboard.writeText(result.invite_code)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {}
  }

  return (
    <>
      <div className="eyebrow">
        <UsersThree />
        Competitive Rooms
      </div>
      <h2>{mode === 'create' ? 'Create a league room' : 'Join a league room'}</h2>
      <div className="leagueSwitch" style={{ marginBottom: 14 }}>
        <button aria-pressed={mode === 'create'} onClick={() => setMode('create')}>
          Create room
        </button>
        <button aria-pressed={mode === 'join'} onClick={() => setMode('join')}>
          Join with code
        </button>
      </div>
      {mode === 'create' ? (
        result ? (
          <div className="formStack">
            <p>
              Room <b>{result.league?.name || name}</b> is ready!
            </p>
            {result.invite_code && (
              <>
                <div className="inviteCodeBox">
                  <span>{result.invite_code}</span>
                  <button className="outline" onClick={copyInvite}>
                    <Copy size={14} /> {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <small>Share this invite code with teammates—it is only shown once.</small>
              </>
            )}
          </div>
        ) : (
          <form className="formStack" onSubmit={submitCreate}>
            <label className="formField">
              Room name
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Founders Sprint Club"
                required
              />
            </label>
            <label className="formField">
              Visibility
              <select value={visibility} onChange={(e) => setVisibility(e.target.value)}>
                <option value="invite">Invite-only (private link/code)</option>
                <option value="public">Public (open join by slug)</option>
              </select>
            </label>
            {visibility === 'invite' && (
              <label className="coopToggle">
                <input type="checkbox" checked={coop} onChange={(e) => setCoop(e.target.checked)} />
                Allow opt-in Co-op XP &amp; streak overlay (private tasks stay private)
              </label>
            )}
            {err && <p className="warning">{err}</p>}
            <button className="primary" type="submit" disabled={busy || !name.trim()}>
              Create room
            </button>
          </form>
        )
      ) : (
        <form className="formStack" onSubmit={submitJoin}>
          <label className="formField">
            Invite code or public room slug
            <input
              type="text"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value)}
              placeholder="Paste invite code or slug"
              required
            />
          </label>
          {err && <p className="warning">{err}</p>}
          <button className="primary" type="submit" disabled={busy || !joinCode.trim()}>
            Join room
          </button>
        </form>
      )}
    </>
  )
}

function adaptV1Standings(json, myLogin) {
  if (!json) return null
  if (json.boards?.public?.length) return json
  const standings = Array.isArray(json.standings) ? json.standings : []
  if (!standings.length) return null
  const myLower = String(myLogin || '').toLowerCase()
  const coopByLogin = new Map(
    (Array.isArray(json.coop) ? json.coop : []).map((c) => [String(c.github_login || '').toLowerCase(), c]),
  )
  const rows = { ...(json.rows || {}) }
  const publicBoard = standings.map((entry) => {
    const login = String(entry.github_login || entry.login || entry.key || '').toLowerCase()
    const isMe = Boolean(myLower && login === myLower)
    const key = isMe ? 'public' : entry.key
    const baseRow = rows[entry.key] || {
      login,
      display_name: entry.display_name || login,
      origins: entry.origins || [],
      merges: entry.merges || [0, 0, 0, 0, 0, 0, 0],
      commits: entry.commits || [0, 0, 0, 0, 0, 0, 0],
      is_member: entry.is_member,
    }
    const enrichedRow = {
      ...baseRow,
      display_name: entry.display_name || baseRow.display_name || login,
      member: entry.is_member !== false,
      coop: coopByLogin.get(login) || null,
    }
    rows[key] = enrichedRow
    return {
      ...entry,
      key,
      me: isMe,
      member: entry.is_member !== false,
      coop: coopByLogin.get(login) || null,
    }
  })
  const dates = Array.isArray(json.dates) && json.dates.length ? json.dates : [json.day || today()]
  return {
    dates,
    asof: json.asof || Math.floor(Date.now() / 1000),
    judge: json.judge || {
      merges: 50,
      commits: 30,
      days: 20,
      why: 'Balanced daily scoring mix.',
    },
    period: {
      start: dates[0],
      end: dates[dates.length - 1],
      projects: (json.league?.reference_repos || []).map((repo) => ({ repo })),
    },
    rows,
    boards: { public: publicBoard },
    coop: json.coop || [],
  }
}

function weightStorageKey(login) {
  return login ? 'tw.selfMetrics.' + String(login).toLowerCase() : 'tw.selfMetrics'
}

function loadUserWeights(login, serverWeights) {
  try {
    const raw = localStorage.getItem(weightStorageKey(login))
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') return normalizeWeights(parsed)
    }
  } catch {}
  if (serverWeights && typeof serverWeights === 'object' && Object.keys(serverWeights).length) {
    return normalizeWeights(serverWeights)
  }
  return loadSavedWeights()
}

function App() {
  const publicUserMatch = /^\/u\/([^/]+)\/?$/.exec(location.pathname)
  if (publicUserMatch) {
    let decoded = ''
    try {
      decoded = decodeURIComponent(publicUserMatch[1])
    } catch {}
    return <PublicProfilePage login={decoded} />
  }
  const joinRouteMatch = /^\/join\/([^/]+)\/?$/.exec(location.pathname)
  const initialJoinCode = (() => {
    if (!joinRouteMatch) return ''
    try {
      return decodeURIComponent(joinRouteMatch[1])
    } catch {
      return ''
    }
  })()
  const initialDeviceCode = new URLSearchParams(location.search).get('device_code') || ''

  const cachedMode = useMemo(() => readCachedMode(), [])
  const cachedSnap = useMemo(() => (cachedMode === 'single' ? readCachedSnapshot() : null), [cachedMode])
  const initialPastDocs = useMemo(() => {
    const cache = readPastDayCache()
    const map = {}
    for (const [d, entry] of Object.entries(cache)) {
      if (entry?.doc) map[d] = entry.doc
    }
    return map
  }, [])

  const [doc, setDoc] = useState(() => {
    if (cachedSnap?.doc) {
      if (cachedSnap.doc.timezone) setZone(cachedSnap.doc.timezone)
      return cachedSnap.doc
    }
    return null
  })
  const [error, fail] = useState('')
  const [requested, requestDay] = useState('')
  const [tab, changeTab] = useState(() => (initialJoinCode ? 'League' : TAB_FROM_HASH[location.hash] || 'Overview'))
  const [f, filters] = useState(defaultFilters),
    [dialog, modal] = useState(null),
    [tickerIndex, setTickerIndex] = useState(0),
    [all, showAll] = useState(false),
    [bump, reload] = useState(0)
  const [busy, setBusy] = useState(false)
  const [apiMode, setApiMode] = useState(() => cachedMode) // detect | single | v1 | unauth
  const [meData, setMeData] = useState(null)
  const [leagues, setLeagues] = useState([])
  const [activeLeagueId, setActiveLeagueId] = useState('')
  const [activeStandings, setActiveStandings] = useState(null)
  const [cohort, setCohort] = useState('all')
  const [rotatedInvite, setRotatedInvite] = useState('')
  const [selfWeights, setSelfWeights] = useState(() => loadSavedWeights())
  const [draftWeights, setDraftWeights] = useState(() => loadSavedWeights())
  const [savingMetrics, setSavingMetrics] = useState(false)
  const [studioPrefs, updateStudioPrefs, resetStudioPrefs] = useStudioPrefs()
  const [windowId, setWindowId] = useState(() => studioPrefs.defaultWindow || 'workday')
  const [windowDocs, setWindowDocs] = useState(initialPastDocs)
  const [qualityStamps, setQualityStamps] = useState(loadQualityStamps)
  const [celebrate, setCelebrate] = useState(null)
  const [neonDraft, setNeonDraft] = useState({ prompt: '', context: null })
  const [commsOpen, setCommsOpen] = useState(false)
  const [cmdOpen, setCmdOpen] = useState(false)
  const [selectedHour, setSelectedHour] = useState(null)
  const [hudScene, setHudSceneState] = useState(() => {
    try {
      const saved = localStorage.getItem('tw.hudScene.v1')
      if (HUD_SCENES.some((s) => s.id === saved)) return saved
    } catch {}
    return 'neotokyo'
  })
  const [showDeepAnalytics, setShowDeepAnalytics] = useState(false)
  const setHudScene = (next) => {
    if (!HUD_SCENES.some((s) => s.id === next)) return
    setHudSceneState(next)
    try {
      localStorage.setItem('tw.hudScene.v1', next)
    } catch {}
  }
  const etagMapRef = useRef(cachedSnap?.etag && !requested ? { '': cachedSnap.etag } : {})
  const qualityEtagRef = useRef('')
  const handledDeepLinkRef = useRef(false)
  const skin = studioPrefs.theme
  const setSkin = (nextTheme) => updateStudioPrefs({ theme: nextTheme })
  const askNeon = (prompt, context = null) => {
    modal(null)
    setCmdOpen(false)
    setNeonDraft({ prompt, context })
    if (apiMode === 'single' && tab !== 'Focus') {
      setCommsOpen(true)
      return
    }
    history.replaceState(null, '', location.pathname + (HASH_FROM_TAB.Focus || '#focus'))
    changeTab('Focus')
  }

  const stampThreadQuality = (threadId, rating) => {
    if (!threadId) return
    ambientSynth.playSfx('stamp')
    setQualityStamps((old) => {
      const next = { ...old }
      if (rating) next[threadId] = rating
      else delete next[threadId]
      saveQualityStamps(next)
      return next
    })
    fetch('/api/threads/quality', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: threadId, rating }),
    }).catch(() => {})
  }

  // Hydrate server-side quality stamps with ETag 304 support
  useEffect(() => {
    if (apiMode !== 'single') return
    const headers = qualityEtagRef.current ? { 'If-None-Match': qualityEtagRef.current } : {}
    fetch('/api/threads/quality', { cache: 'no-cache', headers })
      .then((r) => {
        if (r.status === 304) return null
        const et = r.headers.get('ETag')
        if (et) qualityEtagRef.current = et
        return r.ok ? r.json() : null
      })
      .then((data) => {
        if (data && data.stamps && typeof data.stamps === 'object') {
          setQualityStamps((old) => {
            const merged = { ...data.stamps, ...old }
            saveQualityStamps(merged)
            return merged
          })
        }
      })
      .catch(() => {})
  }, [apiMode])

  // Smart batch + localStorage-versioned prefetch for adjacent rolling windows (0 reqs when cached!)
  useEffect(() => {
    if (!doc?.day || (apiMode !== 'single' && apiMode !== 'v1')) return
    const avail = new Set(Array.isArray(doc.days) ? doc.days : [])
    const dayUpdated = doc.dayUpdated || {}
    const lookback = windowId === '7d' ? 6 : windowId === '3d' ? 4 : 2
    const cache = readPastDayCache()
    const needed = []
    for (let offset = 1; offset <= lookback; offset++) {
      const d = shiftDayIso(doc.day, -offset)
      if (!avail.has(d)) continue
      const serverUpd = Number(dayUpdated[d] || 0)
      const memDoc = windowDocs[d]
      const cached = cache[d]
      const memUpd = Number(memDoc?.updated || cached?.updated || 0)
      if (!memDoc || (serverUpd > 0 && memUpd < serverUpd)) {
        needed.push(d)
      }
    }
    if (!needed.length) return
    const controller = new AbortController()
    const fetchPast = async () => {
      if (apiMode === 'single') {
        try {
          const res = await fetch(`/api/threads/batch?days=${encodeURIComponent(needed.join(','))}`, {
            signal: controller.signal,
            cache: 'no-cache',
          })
          if (res.ok) {
            const json = await res.json()
            if (json?.docs && typeof json.docs === 'object' && !controller.signal.aborted) {
              const patch = json.docs
              const nextCache = { ...readPastDayCache() }
              for (const [d, item] of Object.entries(patch)) {
                nextCache[d] = { updated: item?.updated || dayUpdated[d] || 0, doc: item }
              }
              writePastDayCache(nextCache)
              if (Object.keys(patch).length) setWindowDocs((old) => ({ ...old, ...patch }))
              return
            }
          }
        } catch (err) {
          if (err?.name === 'AbortError') return
        }
      }
      // Fallback for v1 multiuser or servers without /batch
      const endpoint = apiMode === 'v1' ? '/api/v1/board' : '/api/threads'
      const results = await Promise.allSettled(
        needed.map(async (d) => {
          const res = await fetch(`${endpoint}?day=${encodeURIComponent(d)}`, {
            signal: controller.signal,
            cache: 'no-cache',
          })
          if (!res.ok) return null
          return [d, await res.json()]
        }),
      )
      if (controller.signal.aborted) return
      const patch = {}
      const nextCache = { ...readPastDayCache() }
      for (const r of results) {
        if (r.status === 'fulfilled' && r.value) {
          const [d, item] = r.value
          patch[d] = item
          nextCache[d] = { updated: item?.updated || dayUpdated[d] || 0, doc: item }
        }
      }
      if (apiMode === 'single') writePastDayCache(nextCache)
      if (Object.keys(patch).length) setWindowDocs((old) => ({ ...old, ...patch }))
    }
    fetchPast()
    return () => controller.abort()
  }, [doc?.day, doc?.dayUpdated, apiMode, windowId])

  const windowComp = useMemo(
    () => computeWindowComparison({ doc, windowId, windowDocs }),
    [doc, windowId, windowDocs],
  )
  const windowQuality = useMemo(
    () =>
      computeWorkQuality({
        curThreads: windowComp.threads,
        prevThreads: windowComp.prevThreads,
        stamps: qualityStamps,
        manager: doc ? deriveManager(doc) : null,
        days: windowComp.window.days,
      }),
    [windowComp, qualityStamps, doc],
  )

  useEffect(() => {
    if (!celebrate) return
    const ms = celebrate.onAction ? 4400 : 2400
    const tm = setTimeout(() => setCelebrate(null), ms)
    return () => clearTimeout(tm)
  }, [celebrate])

  const refresh = () => reload((v) => v + 1)

  useEffect(() => {
    const syncHash = () => {
      changeTab(TAB_FROM_HASH[location.hash] || 'Overview')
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
        let mode = apiMode
        if (mode === 'detect') {
          try {
            const hz = await fetch('/healthz', { signal: controller.signal, cache: 'no-store' })
            if (hz.ok) {
              const info = await hz.json()
              mode = info?.multiuser ? 'v1' : 'single'
            } else {
              mode = 'single'
            }
          } catch {
            mode = 'single'
          }
          try {
            localStorage.setItem(API_MODE_CACHE_KEY, mode)
          } catch {}
          if (!controller.signal.aborted && mode === 'single') setApiMode('single')
        }
        if (mode === 'v1' || mode === 'unauth') {
          const meRes = await fetch('/api/v1/me', {
            signal: controller.signal,
            cache: 'no-store',
            redirect: 'error',
          })
          if (meRes.status === 401) {
            await meRes.text().catch(() => {})
            mode = 'unauth'
            if (!controller.signal.aborted) {
              setApiMode('unauth')
              setMeData(null)
              setDoc(null)
              fail('')
            }
            return
          } else if (meRes.ok) {
            mode = 'v1'
            const meJson = await meRes.json()
            if (!controller.signal.aborted) {
              setApiMode('v1')
              setMeData(meJson)
              const login = meJson?.user?.github_login || ''
              const serverWeights =
                meJson?.preferences?.self_metrics ||
                (meJson?.preferences && Object.keys(meJson.preferences).length ? meJson.preferences : null)
              const resolved = loadUserWeights(login, serverWeights)
              setSelfWeights(resolved)
            }
          } else {
            throw Error()
          }
        }

        const endpoint = mode === 'v1' ? '/api/v1/board' : '/api/threads'
        const etagKey = requested || ''
        const headers = mode === 'single' && etagMapRef.current[etagKey] ? { 'If-None-Match': etagMapRef.current[etagKey] } : {}
        const response = await fetch(endpoint + (requested ? '?day=' + requested : ''), {
          signal: controller.signal,
          cache: 'no-cache',
          redirect: 'error',
          headers,
        })
        if (response.status === 304) {
          if (!controller.signal.aborted) fail('')
          return
        }
        if (mode === 'v1' && response.status === 401) {
          if (!controller.signal.aborted) {
            setApiMode('unauth')
            setDoc(null)
          }
          return
        }
        if (!response.ok) throw Error()
        const nextEtag = response.headers.get('ETag') || ''
        const data = await response.json()
        if (!controller.signal.aborted) {
          if (nextEtag) etagMapRef.current[etagKey] = nextEtag
          if (data.timezone) setZone(data.timezone)
          if (mode !== 'v1' && data.manager?.scorecard?.weights) {
            let hasStored = false
            try {
              hasStored = Boolean(localStorage.getItem('tw.selfMetrics'))
            } catch {}
            if (!hasStored) {
              const norm = normalizeWeights(data.manager.scorecard.weights)
              setSelfWeights(norm)
            }
          }
          setDoc(data)
          if (mode === 'single' && !requested) saveCachedSnapshot(data, nextEtag)
          fail('')
        }

        if (mode === 'v1') {
          const lgRes = await fetch('/api/v1/leagues', {
            signal: controller.signal,
            cache: 'no-store',
            redirect: 'error',
          })
          if (lgRes.ok) {
            const lgJson = await lgRes.json()
            const list = Array.isArray(lgJson) ? lgJson : lgJson.leagues || []
            if (!controller.signal.aborted) {
              setLeagues(list)
              setActiveLeagueId((cur) => (cur && list.some((l) => l.id === cur) ? cur : list[0]?.id || ''))
            }
          }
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
  }, [requested, bump, apiMode === 'single'])

  useEffect(() => {
    if (apiMode !== 'v1' || !activeLeagueId) {
      setActiveStandings(null)
      return
    }
    const controller = new AbortController()
    const params = new URLSearchParams()
    if (requested) params.set('day', requested)
    if (cohort) params.set('cohort', cohort)
    fetch(`/api/v1/leagues/${encodeURIComponent(activeLeagueId)}/standings?${params.toString()}`, {
      signal: controller.signal,
      cache: 'no-store',
      redirect: 'error',
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!controller.signal.aborted) {
          const myLogin = meData?.user?.github_login || doc?.player?.login || ''
          setActiveStandings(adaptV1Standings(json, myLogin))
        }
      })
      .catch(() => {})
    return () => controller.abort()
  }, [apiMode, activeLeagueId, cohort, requested, bump, meData?.user?.github_login])

  async function devLogin(participant) {
    setBusy(true)
    fail('')
    try {
      const res = await fetch('/api/v1/auth/dev-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(participant),
      })
      if (!res.ok) throw Error('Preview sign-in is disabled.')
      setActiveLeagueId('')
      setActiveStandings(null)
      setWindowDocs({})
      setRotatedInvite('')
      modal(null)
      changeTab('Overview')
      history.replaceState(null, '', location.pathname)
      setApiMode('v1')
      refresh()
    } catch (e) {
      fail(e.message || 'Could not sign in.')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (apiMode !== 'v1' || !doc || handledDeepLinkRef.current) return
    if (initialDeviceCode) {
      handledDeepLinkRef.current = true
      modal({ type: 'account', initialCode: initialDeviceCode })
    } else if (initialJoinCode) {
      handledDeepLinkRef.current = true
      modal({ type: 'room', mode: 'join', initialJoinCode })
    }
  }, [apiMode, doc])

  async function logout() {
    setBusy(true)
    fail('')
    try {
      const res = await fetch('/api/v1/auth/logout', { method: 'POST' })
      if (!res.ok) {
        fail('Could not sign out. Please try again.')
        return
      }
      modal(null)
      setDoc(null)
      setMeData(null)
      setLeagues([])
      setActiveLeagueId('')
      setActiveStandings(null)
      setWindowDocs({})
      setApiMode('unauth')
    } catch {
      fail('Could not sign out. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  async function revokeDevice(id) {
    setBusy(true)
    fail('')
    try {
      const res = await fetch(`/api/v1/devices/${encodeURIComponent(id)}`, { method: 'DELETE' })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        fail(data.error || 'Could not revoke device.')
        return
      }
      refresh()
    } catch {
      fail('Could not revoke device.')
    } finally {
      setBusy(false)
    }
  }

  async function approveDeviceCode(user_code) {
    setBusy(true)
    try {
      const res = await fetch('/api/v1/auth/device/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_code }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) refresh()
      return { ok: res.ok, error: data.error }
    } finally {
      setBusy(false)
    }
  }

  async function createLeague(payload) {
    setBusy(true)
    try {
      const res = await fetch('/api/v1/leagues', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        if (data.league?.id) setActiveLeagueId(data.league.id)
        refresh()
      }
      return { ok: res.ok, ...data }
    } finally {
      setBusy(false)
    }
  }

  async function joinLeague(codeOrSlug) {
    setBusy(true)
    try {
      const send = async (body) => {
        const res = await fetch('/api/v1/leagues/join', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        const data = await res.json().catch(() => ({}))
        return { ok: res.ok, status: res.status, ...data }
      }
      let out = await send({ invite_code: codeOrSlug })
      if (!out.ok && out.status === 404 && /^[a-z0-9-]+$/i.test(codeOrSlug)) {
        out = await send({ slug: codeOrSlug.toLowerCase() })
      }
      if (out.ok) {
        if (out.league?.id) setActiveLeagueId(out.league.id)
        modal(null)
        refresh()
      }
      return out
    } finally {
      setBusy(false)
    }
  }

  async function toggleCoop(leagueId, enabled) {
    try {
      const res = await fetch(`/api/v1/leagues/${encodeURIComponent(leagueId)}/membership`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ share_coop_stats: enabled ? 1 : 0 }),
      })
      if (res.ok) refresh()
    } catch {}
  }

  async function rotateInvite(leagueId) {
    fail('')
    try {
      const res = await fetch(`/api/v1/leagues/${encodeURIComponent(leagueId)}/invite/rotate`, {
        method: 'POST',
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        fail(data.error || 'Could not rotate invite code.')
        return
      }
      if (data.invite_code) setRotatedInvite(data.invite_code)
    } catch {
      fail('Could not rotate invite code.')
    }
  }

  async function triggerLeagueRefresh(leagueId) {
    fail('')
    try {
      const res = await fetch(`/api/v1/leagues/${encodeURIComponent(leagueId)}/refresh`, { method: 'POST' })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        fail(data.error || 'Could not refresh league.')
        return
      }
      refresh()
    } catch {
      fail('Could not refresh league.')
    }
  }

  async function saveSelfMetrics() {
    const clean = normalizeWeights(draftWeights)
    setSavingMetrics(true)
    setSelfWeights(clean)
    const login = meData?.user?.github_login || ''
    try {
      localStorage.setItem(weightStorageKey(login), JSON.stringify(clean))
    } catch {}
    if (apiMode === 'v1') {
      try {
        await fetch('/api/v1/me', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ self_metrics: clean }),
        })
      } catch {}
    }
    setSavingMetrics(false)
    modal(null)
  }

  const derivedManager = useMemo(() => (doc ? deriveManager(doc) : null), [doc])
  const customScoreObj = useMemo(
    () => (doc && derivedManager ? computeCustomScore(derivedManager, doc, selfWeights) : { composite: 0, values: {} }),
    [derivedManager, doc, selfWeights],
  )
  const metricValues = customScoreObj.values
  const rows = useMemo(() => (doc ? visible(doc.threads, f) : []), [doc, f])
  const base = useMemo(
    () => (doc ? visible(doc.threads, { scope: f.scope, host: f.host, agent: f.agent }) : []),
    [doc, f.scope, f.host, f.agent],
  )
  const affected = useMemo(
    () => (doc ? visible([...doc.threads, ...(doc.carry || [])], { scope: f.scope, host: f.host, agent: f.agent }) : []),
    [doc, f.scope, f.host, f.agent],
  )
  const queue = useMemo(() => (doc ? reviews(affected, doc.seen, false) : []), [affected, doc])
  const display = useMemo(() => (doc ? reviews(visible(affected, f), doc.seen, all) : []), [affected, f, doc, all])

  // Global Cockpit Hotkeys: Cmd+K / '/' Palette · N Neon Comms · S Review Sprint · M Audio · B Backdrop
  const hotkeysRef = useRef({})
  hotkeysRef.current = { dialog, cmdOpen, commsOpen, queue, hudScene, apiMode }
  useEffect(() => {
    const onGlobalKey = (e) => {
      const cur = hotkeysRef.current
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setCmdOpen((v) => !v)
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey || cur.dialog || cur.cmdOpen) return
      const tag = e.target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return
      const key = e.key.toLowerCase()
      if (e.key === '/') {
        e.preventDefault()
        setCmdOpen(true)
      } else if (key === 'n' && cur.apiMode === 'single') {
        e.preventDefault()
        ambientSynth.playSfx('open')
        setCommsOpen((v) => !v)
      } else if (key === 's' && cur.queue?.length > 0 && !cur.commsOpen) {
        e.preventDefault()
        ambientSynth.playSfx('step')
        modal({ type: 'thread', t: cur.queue[0], fromQueue: true, queueIndex: 0 })
      } else if (key === 'm' && !cur.commsOpen) {
        e.preventDefault()
        ambientSynth.toggle()
      } else if (key === 'b' && !cur.commsOpen) {
        e.preventDefault()
        ambientSynth.playSfx('step')
        const idx = HUD_SCENES.findIndex((s) => s.id === cur.hudScene)
        const next = HUD_SCENES[(idx + 1) % HUD_SCENES.length]
        if (next) setHudScene(next.id)
      }
    }
    window.addEventListener('keydown', onGlobalKey)
    return () => window.removeEventListener('keydown', onGlobalKey)
  }, [])

  if (apiMode === 'unauth') {
    const targetRedirect = location.pathname + location.search + location.hash
    return (
      <AuthGate
        onDevLogin={devLogin}
        busy={busy}
        error={error}
        redirectTo={targetRedirect}
        skin={skin}
        onSkinChange={setSkin}
      />
    )
  }
  if (!doc)
    return error ? (
      <main className="loading">
        <img width="42" src="/threads/mark.svg" alt="" />
        <b>{error}</b>
        <button className="primary" onClick={() => location.reload()}>
          Reload
        </button>
      </main>
    ) : (
      <BootSkeleton />
    )

  const filter = (patch) => filters((old) => ({ ...old, ...patch }))
  const nav = (page) => {
    ambientSynth.playSfx('tab')
    history.replaceState(null, '', location.pathname + (HASH_FROM_TAB[page] || ''))
    filters(defaultFilters)
    setSelectedHour(null)
    modal(null)
    if (page === 'History') requestDay('')
    changeTab(page)
    showAll(false)
    window.scrollTo(0, 0)
  }
  const availableDays = doc.days?.length ? doc.days : [doc.day]
  const changeDay = (d) => {
    requestDay(d === availableDays[0] ? '' : d)
    setSelectedHour(null)
    modal(null)
    filters(defaultFilters)
  }
  const live = doc.day === today(),
    ix = Math.max(0, availableDays.indexOf(doc.day))
  const stale =
    live &&
    (Date.now() / 1000 - doc.published > 100 ||
      !doc.sources?.length ||
      doc.sources?.some((h) => Date.now() / 1000 - h.at > 110 || Object.values(h.adapters).includes('partial')))
  const open = (t, opts = {}) =>
      modal({
        type: 'thread',
        t,
        fromQueue: Boolean(opts.fromQueue),
        queueIndex: typeof opts.queueIndex === 'number' ? opts.queueIndex : 0,
      }),
    project = (k) => modal({ type: 'project', key: k })
  const current =
    dialog?.type === 'thread' &&
    ([...doc.threads, ...(doc.carry || [])].find((t) => t.id === dialog.t.id && t.day === dialog.t.day) ||
      dialog.t)
  const reviewNav =
    dialog?.type === 'thread' && current
      ? (() => {
          const navState = resolveReviewNav(queue, current, dialog.queueIndex || 0)
          return dialog.fromQueue || navState.inQueue ? navState : null
        })()
      : null
  const stepReview = (nextThread, nextIndex = 0) => {
    if (!nextThread) return
    ambientSynth.playSfx('step')
    setTickerIndex(Math.max(0, nextIndex))
    modal({ type: 'thread', t: nextThread, fromQueue: true, queueIndex: Math.max(0, nextIndex) })
  }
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
  async function mark(t, opts = {}) {
    if (busy) return false
    setBusy(true)
    const seen = !doc.seen.includes(t.review)
    const reviewEndpoint = apiMode === 'v1' ? '/api/v1/board/review' : '/api/threads/review'
    try {
      const r = await fetch(reviewEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: t.review, seen }),
        redirect: 'error',
      })
      if (!r.ok) throw Error()
      // Invalidate local ETag so immediate refresh sees updated seen list
      delete etagMapRef.current[requested || '']
      setDoc((old) => ({
        ...old,
        seen: seen ? [...old.seen, t.review] : old.seen.filter((k) => k !== t.review),
      }))
      if (seen) {
        const s = totals([t])
        const remainingAfter = Math.max(0, queue.length - (queue.some((x) => x.review === t.review) ? 1 : 0))
        ambientSynth.playSfx(remainingAfter === 0 ? 'clear' : 'approve')
        setCelebrate({
          id: Date.now(),
          title: remainingAfter === 0 && opts.closeAfter ? 'Review Queue Clear!' : 'Thread Cleared',
          detail:
            remainingAfter > 0
              ? `${t.project || 'Workspace'} · ${remainingAfter} left to review`
              : `${t.project || 'Workspace'} · +${format(s.xp)} XP verified`,
        })
        if (opts.advanceTo) {
          const nextIdx = Math.max(0, opts.nextQueueIndex || 0)
          setTickerIndex(nextIdx)
          modal({ type: 'thread', t: opts.advanceTo, fromQueue: true, queueIndex: nextIdx })
        } else if (opts.closeAfter) {
          modal(null)
        }
      }
      refresh()
      return true
    } catch {
      fail('Review could not be saved. Try again.')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function undoSweep(ids) {
    if (!Array.isArray(ids) || !ids.length) return false
    const idSet = new Set(ids)
    setCelebrate(null)
    ambientSynth.playSfx('step')
    // 0ms optimistic restore
    setDoc((old) => (old ? { ...old, seen: old.seen.filter((k) => !idSet.has(k)) } : old))
    delete etagMapRef.current[requested || '']
    try {
      if (apiMode === 'single') {
        const r = await fetch('/api/threads/review/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids, seen: false }),
          redirect: 'error',
        })
        if (!r.ok) throw Error()
      } else {
        await Promise.all(
          ids.map((id) =>
            fetch('/api/v1/board/review', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id, seen: false }),
              redirect: 'error',
            }),
          ),
        )
      }
      refresh()
      return true
    } catch {
      fail('Undo could not be saved. Refreshing state.')
      refresh()
      return false
    }
  }

  async function sweepCleanAutopilot(items) {
    if (busy || !Array.isArray(items) || !items.length) return false
    const ids = [...new Set(items.map((t) => t?.review).filter((id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)))]
    if (!ids.length) return false
    const idSet = new Set(ids)
    const prevSeen = Array.isArray(doc?.seen) ? doc.seen : []
    const remainingAfter = queue.filter((q) => !idSet.has(q.review)).length

    // 0ms optimistic sweep + 4.4s one-click Undo toast
    setBusy(true)
    delete etagMapRef.current[requested || '']
    setDoc((old) => (old ? { ...old, seen: [...new Set([...old.seen, ...ids])] } : old))
    ambientSynth.playSfx('clear')
    setCelebrate({
      id: Date.now(),
      title: `Swept ${ids.length} Clean Autopilot`,
      detail: remainingAfter > 0 ? `${remainingAfter} priority decisions remain` : 'Review queue 100% clear!',
      actionLabel: 'Undo',
      onAction: () => undoSweep(ids),
    })

    try {
      if (apiMode === 'single') {
        const r = await fetch('/api/threads/review/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids, seen: true }),
          redirect: 'error',
        })
        if (!r.ok) throw Error()
      } else {
        await Promise.all(
          ids.map((id) =>
            fetch('/api/v1/board/review', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id, seen: true }),
              redirect: 'error',
            }),
          ),
        )
      }
      refresh()
      return true
    } catch {
      // Clean rollback if server rejected
      setDoc((old) => (old ? { ...old, seen: prevSeen } : old))
      setCelebrate(null)
      fail('Batch sweep could not be saved. Try again.')
      return false
    } finally {
      setBusy(false)
    }
  }
  const needs = tab === 'Review',
    chronicle = tab === 'History',
    competition = tab === 'League',
    focusView = tab === 'Focus',
    workflowsView = tab === 'Workflows'
  const dayOptions = availableDays.map((d) => [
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
  const activeLeague = leagues.find((l) => l.id === activeLeagueId) || leagues[0] || null
  const leagueDisplay = activeStandings || doc.league
  const meUser = meData?.user || meData
  const baseWindowThreads = tab === 'Overview' && windowId !== 'workday' ? visible(windowComp.threads, f) : rows
  const matchesSelectedHour = (t) => {
    if (selectedHour === null) return true
    const tsList = [...(Array.isArray(t.asks) ? t.asks : []), t.last].filter((x) => Number.isFinite(x))
    return tsList.some((ts) => {
      try {
        const hr = Number(
          new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: zone }).format(new Date(ts * 1000)),
        ) % 24
        return hr === selectedHour
      } catch {
        return new Date(ts * 1000).getHours() === selectedHour
      }
    })
  }
  const windowThreads = selectedHour !== null ? baseWindowThreads.filter(matchesSelectedHour) : baseWindowThreads
  const windowBase = tab === 'Overview' && windowId !== 'workday'
    ? visible(windowComp.threads, { scope: f.scope, host: f.host, agent: f.agent })
    : base
  const fmtHourShort = (h) => (h === 0 ? '12 AM' : h === 12 ? '12 PM' : h < 12 ? `${h} AM` : `${h - 12} PM`)

  const renderOverviewStream = () => (
    <div className="columns" key="stream">
      <section className="box stream">
        <div className="boxTitle">
          <div className="heading">
            <h2>Threads</h2>
            <span className="count">{windowThreads.length}</span>
            {windowId !== 'workday' && <span className="windowMiniTag">{windowComp.window.label}</span>}
          </div>
          <div className="tools">
            {searchbox}
            <Select
              options={[['', 'All statuses'], ...Object.entries(states)]}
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
        {windowThreads.map((t) => (
          <Thread key={t.id + (t.day || '')} t={t} live={live} reviewed={false} open={open} />
        ))}
        {!windowThreads.length && (
          <div className="empty">
            No threads match this view.
            <button className="textButton" onClick={() => filters(defaultFilters)}>
              Clear filters
            </button>
          </div>
        )}
      </section>
      <aside>
        <Agents
          rows={visible(windowId !== 'workday' ? windowComp.threads : doc.threads, { scope: f.scope, host: f.host })}
          pick={(v) => filter({ agent: v })}
          value={f.agent}
          hosts={live ? doc.sources : null}
          setHost={(v) => filter({ host: v })}
          host={f.host}
        />
        <Projects rows={windowBase} open={project} viewAll={() => changeTab('Projects')} manager={derivedManager} />
        {live && (
          <button className="manager" onClick={() => nav('Focus')}>
            <Sparkle weight="fill" />
            <span>
              <b>Neon · Extra High</b>
              <small>
                {derivedManager.agent?.standingSession
                  ? `Standing cycle #${derivedManager.agent.cycleCount} · Score ${customScoreObj.composite}/100`
                  : doc.neon?.queue
                    ? word(doc.neon.queue, 'update') + ' queued'
                    : 'Open Focus & efficiency brief'}
              </small>
            </span>
            <CaretRight />
          </button>
        )}
      </aside>
    </div>
  )

  const overviewModules = {
    hero: (
      <div key="hero" className="heroStack">
        <ChronoHorizonHero
          comp={windowComp}
          doc={doc}
          onLeague={() => nav('League')}
          onInfo={() => modal({ type: 'xp' })}
          selectedHour={selectedHour}
          onSelectHour={setSelectedHour}
        />
        <TrendGoalsBar trendGoals={windowComp.trendGoals} onAskNeon={askNeon} />
      </div>
    ),
    quality: (
      <QualityObservatory
        key="quality"
        comp={windowComp}
        manager={derivedManager}
        stamps={qualityStamps}
        onStamp={stampThreadQuality}
        onOpenThread={open}
      />
    ),
    compare: (
      <ComparativeBench
        key="compare"
        comp={windowComp}
        onLeague={() => nav('League')}
        onWorkflows={() => nav('Workflows')}
      />
    ),
    workflows: (
      <WorkflowsMatrix
        key="workflows"
        comp={windowComp}
        manager={derivedManager}
        quality={windowQuality}
        selectedAgent={f.agent}
        onSelectAgent={(v) => filter({ agent: v })}
        onOpenWorkflows={() => nav('Workflows')}
        onOpenThread={open}
        onAskNeon={askNeon}
      />
    ),
    quests: (
      <DailyQuestDeck
        key="quests"
        doc={doc}
        rows={windowBase}
        queue={queue}
        manager={derivedManager}
        leagueData={leagueDisplay}
        goals={studioPrefs}
        onNav={nav}
        onOpenFirstReview={open}
      />
    ),
    focusStrip: <FocusStrip key="focusStrip" doc={doc} weights={selfWeights} onOpenFocus={() => nav('Focus')} />,
    stream: renderOverviewStream(),
  }

  return (
    <>
      <WiredBackdrop active={skin === 'wired'} sceneId={hudScene} />
      <header>
        <div className="wrap nav">
          <button className="brand" onClick={() => nav('Overview')}>
            <img src="/threads/mark.svg" alt="" />
            Threadwatch
          </button>
          <nav>
            {['Overview', 'Workflows', 'Focus', 'Projects', 'Review', 'League', 'History'].map((page) => (
              <button key={page} aria-current={tab === page ? 'page' : undefined} onClick={() => nav(page)}>
                {page}
                {page === 'Review' && queue.length > 0 && <span className="badge">{queue.length}</span>}
              </button>
            ))}
          </nav>
          <div className="rightnav">
            <button
              type="button"
              className="cmdTrigger"
              onClick={() => setCmdOpen(true)}
              aria-label="Open command palette"
              title="Command Palette (Cmd+K or /)"
            >
              <MagnifyingGlass size={14} weight="bold" />
              <kbd>⌘K</kbd>
            </button>
            <AmbientAudioControl />
            <button
              className="studioBtn"
              onClick={() => modal({ type: 'studio' })}
              aria-label="Customize board studio"
              title="Customize theme, layout, modules & targets"
            >
              <PaintBrushBroad size={15} weight="bold" />
              <span>Atelier</span>
            </button>
            {apiMode === 'v1' && meUser?.github_login && (
              <button
                className="accountChip"
                onClick={() => modal({ type: 'account' })}
                title="Account, devices & participant switch"
              >
                <UserCircle size={15} /> @{meUser.github_login}
              </button>
            )}
            <button
              className="sync"
              aria-label={live ? 'Machine and Neon status' : 'Back to live'}
              title={live ? `${word(doc.sources?.length || 0, 'device')} connected` : 'Return to live day'}
              onClick={() => (live ? modal({ type: 'system' }) : changeDay(availableDays[0]))}
            >
              {live ? (
                <>
                  <i className={stale ? 'quiet' : 'online'} />
                  {stale ? 'Delayed' : 'Live'}
                </>
              ) : (
                'Live'
              )}
            </button>
            <button
              className="avatar"
              onClick={() => (apiMode === 'v1' ? modal({ type: 'account' }) : nav('League'))}
              title={apiMode === 'v1' ? 'Account & devices' : 'Open profile and league'}
              aria-label={apiMode === 'v1' ? 'Account and devices' : 'Open profile and league'}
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
        {tab === 'Overview' ? (
          <div className="overviewTopBar">
            <div className="periodPills" role="tablist" aria-label="Tracking window">
              {[
                ['workday', 'Workday'],
                ['24h', '24h'],
                ['3d', '3d'],
                ['7d', '7d'],
                ['30d', '30d'],
              ].map(([id, lbl]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={windowId === id}
                  className={'periodBtn' + (windowId === id ? ' active' : '')}
                  onClick={() => setWindowId(id)}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="overviewTopRight">
              {live && doc.neon?.queue > 0 && (
                <button className="queueNote" onClick={() => modal({ type: 'system' })} title="Neon review queue">
                  <Sparkle weight="fill" size={13} />
                  {doc.neon.queue}
                </button>
              )}
              <div className="datePick">
                <button
                  aria-label="Previous day"
                  disabled={ix >= availableDays.length - 1}
                  onClick={() => changeDay(availableDays[ix + 1])}
                >
                  <CaretLeft />
                </button>
                <Select label="Choose day" value={doc.day} onChange={changeDay} options={dayOptions}>
                  <CalendarBlank size={16} />
                  <span>{dateLabel(doc.day, { weekday: 'short', month: 'short', day: 'numeric' })}</span>
                </Select>
                <button aria-label="Next day" disabled={ix <= 0} onClick={() => changeDay(availableDays[ix - 1])}>
                  <CaretRight />
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="intro">
              <div className="pageTitle">
                <h1>
                  {chronicle
                    ? 'Work history'
                    : competition
                      ? 'Builder league'
                      : focusView
                        ? 'Focus & efficiency'
                        : workflowsView
                          ? 'My workflows'
                          : needs
                            ? 'Review queue'
                            : 'Projects'}
                </h1>
                {!chronicle && !competition && live && doc.neon?.queue > 0 && (
                  <button className="queueNote" onClick={() => modal({ type: 'system' })}>
                    <Sparkle weight="fill" />
                    {doc.neon.queue} queued
                  </button>
                )}
              </div>
              {!chronicle && (
                <div className="buttons">
                  {!competition && !focusView && !workflowsView && (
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
                      disabled={ix >= availableDays.length - 1}
                      onClick={() => changeDay(availableDays[ix + 1])}
                    >
                      <CaretLeft />
                    </button>
                    <Select label="Choose day" value={doc.day} onChange={changeDay} options={dayOptions}>
                      <CalendarBlank size={17} />
                      <span>{dateLabel(doc.day, { weekday: 'short', month: 'short', day: 'numeric' })}</span>
                    </Select>
                    <button aria-label="Next day" disabled={ix <= 0} onClick={() => changeDay(availableDays[ix - 1])}>
                      <CaretRight />
                    </button>
                  </div>
                </div>
              )}
            </div>
            {workflowsView && <PeriodBar windowId={windowId} onChange={setWindowId} comp={windowComp} />}
          </>
        )}
        {tab === 'Overview' && (
          <>
            <TacticalHud
              doc={doc}
              comp={windowComp}
              queue={queue}
              scope={f.scope}
              onSelectScope={(v) => filter({ scope: v })}
              selectedHour={selectedHour}
              onSelectHour={setSelectedHour}
              sceneId={hudScene}
              onChangeScene={setHudScene}
              onOpenThread={open}
              onMarkOne={(t) => mark(t)}
              onSweepClean={sweepCleanAutopilot}
              onAskNeon={askNeon}
              onOpenComms={() => setCommsOpen((v) => !v)}
              onStartSprint={() => {
                if (queue[0]) open(queue[0], { fromQueue: true, queueIndex: 0 })
              }}
              onOpenXp={() => modal({ type: 'xp' })}
              busy={busy}
              showAnalytics={showDeepAnalytics}
              onToggleAnalytics={() => setShowDeepAnalytics((v) => !v)}
            />
            <TrajectoryDeck doc={doc} onAskNeon={askNeon} />
          </>
        )}
        {tab !== 'Overview' && tab !== 'History' && tab !== 'League' && (
          <Ticker
            items={queue}
            open={open}
            index={tickerIndex}
            onIndex={setTickerIndex}
            review={() => {
              changeTab('Review')
              filter({ search: '', status: '' })
            }}
          />
        )}
        {(f.agent || f.host || selectedHour !== null) && (
          <div className="applied">
            {['agent', 'host'].map(
              (k) =>
                f[k] && (
                  <button key={k} onClick={() => filter({ [k]: '' })}>
                    {f[k]} <X />
                  </button>
                ),
            )}
            {selectedHour !== null && (
              <button onClick={() => setSelectedHour(null)}>
                Hour: {fmtHourShort(selectedHour)} <X />
              </button>
            )}
          </div>
        )}
        {chronicle ? (
          <Suspense fallback={<PanelFallback />}>
            <WorkHistory
              doc={doc}
              goDay={(d) => {
                nav('Overview')
                changeDay(d)
              }}
            />
          </Suspense>
        ) : workflowsView ? (
          <div className="workflowsPage">
            <TrendGoalsBar trendGoals={windowComp.trendGoals} onAskNeon={askNeon} />
            <QualityObservatory
              comp={windowComp}
              manager={derivedManager}
              stamps={qualityStamps}
              onStamp={stampThreadQuality}
              onOpenThread={open}
            />
            <ComparativeBench
              comp={windowComp}
              onLeague={() => nav('League')}
              onWorkflows={() => nav('Focus')}
            />
            <WorkflowsMatrix
              comp={windowComp}
              manager={derivedManager}
              quality={windowQuality}
              selectedAgent={f.agent}
              onSelectAgent={(v) => filter({ agent: v })}
              onOpenThread={open}
              onAskNeon={askNeon}
              full
            />
          </div>
        ) : focusView ? (
          <Suspense fallback={<PanelFallback />}>
            <FocusDashboard
              doc={doc}
              weights={selfWeights}
              live={live}
              apiMode={apiMode}
              draftPrompt={neonDraft.prompt}
              draftContext={neonDraft.context}
              onClearDraft={() => setNeonDraft({ prompt: '', context: null })}
              openThread={open}
              openProject={project}
              onEditMetrics={() => {
                setDraftWeights({ ...selfWeights })
                modal({ type: 'metrics' })
              }}
            />
          </Suspense>
        ) : competition ? (
          <Suspense fallback={<PanelFallback />}>
            <League
              key={doc.day + ':' + (activeLeagueId || '')}
              doc={doc}
              live={live}
              manager={derivedManager}
              queueCount={queue.length}
              multiUser={apiMode === 'v1'}
              leagues={leagues}
              activeLeague={activeLeague}
              activeStandings={activeStandings}
              cohort={cohort}
              rotatedInviteCode={rotatedInvite}
              onSelectLeague={(id) => {
                setRotatedInvite('')
                setActiveLeagueId(id)
              }}
              onChangeCohort={setCohort}
              onOpenRoomModal={(mode) => modal({ type: 'room', mode })}
              onToggleCoop={toggleCoop}
              onRotateInvite={rotateInvite}
              onRefreshLeague={triggerLeagueRefresh}
              onXP={() => modal({ type: 'xp' })}
              info={() => modal({ type: 'method' })}
              inspect={(row) => modal({ type: 'rival', row })}
            />
          </Suspense>
        ) : tab === 'Projects' ? (
          <Projects rows={base} full open={project} manager={derivedManager} />
        ) : tab === 'Overview' ? (
          <div className="overviewCanvas">
            {showDeepAnalytics &&
              studioPrefs.moduleOrder
                .filter((id) => id !== 'stream' && !studioPrefs.hiddenModules.includes(id))
                .map((id) => overviewModules[id])}
            {!studioPrefs.hiddenModules.includes('stream') && overviewModules.stream}
          </div>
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
              {(needs ? display : rows).map((t, rowIdx) => (
                <Thread
                  key={t.id}
                  t={t}
                  live={live}
                  reviewed={needs && doc.seen.includes(t.review)}
                  open={(item) => open(item, needs ? { fromQueue: true, queueIndex: rowIdx } : {})}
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
              <Projects rows={base} open={project} viewAll={() => changeTab('Projects')} manager={derivedManager} />
              {live && (
                <button className="manager" onClick={() => nav('Focus')}>
                  <Sparkle weight="fill" />
                  <span>
                    <b>Neon · Extra High</b>
                    <small>
                      {derivedManager.agent?.standingSession
                        ? `Standing cycle #${derivedManager.agent.cycleCount} · Score ${customScoreObj.composite}/100`
                        : doc.neon?.queue
                          ? word(doc.neon.queue, 'update') + ' queued'
                          : 'Open Focus & efficiency brief'}
                    </small>
                  </span>
                  <CaretRight />
                </button>
              )}
            </aside>
          </div>
        )}
        <footer>
          {doc.homeLink?.href &&
          typeof doc.homeLink.href === 'string' &&
          (doc.homeLink.href.startsWith('/') || doc.homeLink.href.startsWith('https://')) ? (
            <a href={doc.homeLink.href}>
              {doc.homeLink.label || 'Board Home'} <ArrowUpRight />
            </a>
          ) : (
            <a href="https://github.com/CryptoJym/threadwatch" target="_blank" rel="noreferrer">
              Threadwatch Open Source <ArrowUpRight />
            </a>
          )}
          <span>
            {zone} · {dateLabel(doc.day, { month: 'long', day: 'numeric', year: 'numeric' })}
          </span>
        </footer>
      </main>
      <LevelUp doc={doc} live={live} onLeague={() => nav('League')} />
      <CelebrateBurst event={celebrate} />
      {commsOpen && (
        <Suspense fallback={null}>
          <NeonCommsDrawer
            open={commsOpen}
            onClose={() => setCommsOpen(false)}
            onOpenFullFocus={() => {
              setCommsOpen(false)
              nav('Focus')
            }}
            draftPrompt={neonDraft.prompt}
            draftContext={neonDraft.context}
            onClearDraft={() => setNeonDraft({ prompt: '', context: null })}
            apiMode={apiMode}
          />
        </Suspense>
      )}
      {cmdOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            open={cmdOpen}
            onClose={() => setCmdOpen(false)}
            threads={windowComp.threads || doc.threads || []}
            queue={queue}
            windowId={windowId}
            skin={skin}
            onNav={nav}
            onOpenThread={(t) => open(t)}
            onStartReviewSprint={() => {
              if (queue[0]) open(queue[0], { fromQueue: true, queueIndex: 0 })
            }}
            onSetWindow={setWindowId}
            onSetSkin={setSkin}
            sceneId={hudScene}
            onSetScene={setHudScene}
            onOpenStudio={() => modal({ type: 'studio' })}
            onAskNeon={askNeon}
          />
        </Suspense>
      )}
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
              qualityStamp={qualityStamps[current.id || current.review] || ''}
              onStamp={stampThreadQuality}
              reviewNav={reviewNav}
              onStep={stepReview}
              onClose={() => modal(null)}
              onAskNeon={askNeon}
              busy={busy}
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
          {dialog.type === 'method' && leagueDisplay && (
            <Suspense fallback={<PanelFallback />}>
              <Method data={leagueDisplay} />
            </Suspense>
          )}
          {dialog.type === 'rival' && leagueDisplay && (
            <Suspense fallback={<PanelFallback />}>
              <Rival data={leagueDisplay} row={dialog.row} player={doc.player} />
            </Suspense>
          )}
          {dialog.type === 'system' && <System doc={doc} stale={stale} refresh={refresh} />}
          {dialog.type === 'studio' && (
            <Suspense fallback={<PanelFallback />}>
              <StudioCustomizer
                prefs={studioPrefs}
                onUpdate={(patch) => {
                  updateStudioPrefs(patch)
                  if (patch.defaultWindow) setWindowId(patch.defaultWindow)
                }}
                onReset={() => {
                  resetStudioPrefs()
                  setWindowId('workday')
                }}
                onEditMetrics={() => {
                  setDraftWeights({ ...selfWeights })
                  modal({ type: 'metrics' })
                }}
              />
            </Suspense>
          )}
          {dialog.type === 'metrics' && (
            <Suspense fallback={<PanelFallback />}>
              <SelfMetricsEditor
                weights={draftWeights}
                values={metricValues}
                onChange={setDraftWeights}
                onSave={saveSelfMetrics}
                saving={savingMetrics}
              />
            </Suspense>
          )}
          {dialog.type === 'account' && (
            <AccountPanel
              me={meData}
              initialCode={dialog.initialCode || ''}
              busy={busy}
              onRevoke={revokeDevice}
              onApproveCode={approveDeviceCode}
              onLogout={logout}
              onDevLogin={devLogin}
            />
          )}
          {dialog.type === 'room' && (
            <RoomModal
              initialMode={dialog.mode}
              initialJoinCode={dialog.initialJoinCode || ''}
              onCreate={createLeague}
              onJoin={joinLeague}
              busy={busy}
            />
          )}
          {error && <p className="warning">{error}</p>}
        </Dialog>
      )}
    </>
  )
}
createRoot(document.getElementById('root')).render(<App />)
