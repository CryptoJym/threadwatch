import { useState, useMemo, useEffect, useRef } from 'react'
import {
  Sparkle,
  Target,
  Gauge,
  SealCheck,
  Sliders,
  TrendUp,
  WarningCircle,
  CheckCircle,
  ArrowRight,
  ArrowUpRight,
  FunnelSimple,
  Lightning,
  Clock,
  Stack,
  Check,
  CaretRight,
  Flame,
  Compass,
  Brain,
  PaperPlaneRight,
  X,
} from '@phosphor-icons/react'
import { ago, totals, group, projectKey, timeLabel, zoneShort } from './model.mjs'
import { race } from './levels.mjs'
import { RadialGauge } from './gamify.jsx'

export const METRIC_CATALOG = [
  { id: 'quality', label: 'Work quality', hint: 'Verification rigor, root-cause depth, low rework' },
  { id: 'focus', label: 'Focus alignment', hint: 'Share of effort in high-leverage buckets & priority projects' },
  { id: 'efficiency', label: 'Efficiency', hint: 'Verified output per unit of friction and context-switching' },
  { id: 'improvements', label: 'Daily improvements', hint: 'Proof-anchored improvements shipped across projects today' },
  { id: 'tasks', label: 'Task completion', hint: 'Share of listed tasks & subtasks finished today' },
  { id: 'velocity', label: 'GitHub velocity', hint: '7-day public GitHub league percentile score' },
  { id: 'streak', label: 'Streak consistency', hint: 'Multi-day shipping cadence and uninterrupted streak' },
]

export const METRIC_PRESETS = {
  balanced: {
    label: 'Balanced',
    weights: { quality: 30, focus: 30, efficiency: 25, improvements: 15, tasks: 0, velocity: 0, streak: 0 },
  },
  craft: {
    label: 'Deep craft',
    weights: { quality: 40, focus: 25, efficiency: 15, improvements: 20, tasks: 0, velocity: 0, streak: 0 },
  },
  leverage: {
    label: 'High leverage',
    weights: { quality: 20, focus: 45, efficiency: 20, improvements: 15, tasks: 0, velocity: 0, streak: 0 },
  },
  shipping: {
    label: 'Ship velocity',
    weights: { quality: 20, focus: 20, efficiency: 20, improvements: 15, tasks: 10, velocity: 10, streak: 5 },
  },
}

const DEFAULT_WEIGHTS = METRIC_PRESETS.balanced.weights

const BUCKET_COLORS = [
  '#f5a623',
  '#34e5a4',
  '#4ce0ff',
  '#ff6b4a',
  '#d8b467',
  '#8fa5b8',
]

const STATUS_META = {
  advancing: { label: 'Advancing', cls: 'st-advancing' },
  shipped: { label: 'Shipped', cls: 'st-shipped' },
  blocked: { label: 'Blocked', cls: 'st-blocked' },
  stalled: { label: 'Stalled', cls: 'st-stalled' },
  maintaining: { label: 'Maintaining', cls: 'st-maintaining' },
}

const CATEGORY_LABELS = {
  feature: 'Feature',
  quality: 'Quality',
  reliability: 'Reliability',
  speed: 'Speed',
  leverage: 'Leverage',
  cleanup: 'Cleanup',
  strategy: 'Strategy',
}

export function loadSavedWeights(serverWeights) {
  try {
    const raw = localStorage.getItem('tw.selfMetrics')
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') return normalizeWeights(parsed)
    }
  } catch {}
  if (serverWeights && typeof serverWeights === 'object') return normalizeWeights(serverWeights)
  return { ...DEFAULT_WEIGHTS }
}

export function normalizeWeights(raw) {
  const out = {}
  for (const m of METRIC_CATALOG) {
    const v = Number(raw?.[m.id] ?? 0)
    out[m.id] = Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 0
  }
  const sum = Object.values(out).reduce((a, b) => a + b, 0)
  return sum > 0 ? out : { ...DEFAULT_WEIGHTS }
}

/** Deterministic client-side fallback when doc.manager hasn't been generated yet. */
export function deriveManager(doc) {
  if (doc?.manager?.scorecard) return doc.manager
  const threads = doc?.threads || []
  const s = totals(threads)
  const grouped = group(
    threads.filter((t) => t.company !== 'Sorting'),
    projectKey,
  )
  const completedTasks = threads.flatMap((t) =>
    (t.tasks || [])
      .filter((task) => task.done)
      .map((task, idx) => ({
        id: `${t.id}-${idx}`,
        company: t.company || 'Workspace',
        project: t.project || 'General',
        bucketId: t.personal ? 'personal' : 'core_shipping',
        title: task.name,
        detail: t.summary || 'Completed tracked task.',
        category: 'feature',
        impact: task.proof >= 2 ? 'high' : 'medium',
        proofUid: t.id,
        proofTs: task.done || t.last,
      })),
  )
  const workThreads = threads.filter((t) => !t.personal).length
  const focus = threads.length ? Math.round((100 * workThreads) / threads.length) : 0
  const quality = s.tasks ? Math.min(100, Math.round(50 + (s.done / Math.max(1, s.tasks)) * 45)) : threads.length ? 68 : 0
  const stoppedErrors = threads.filter((t) => t.error).length
  const efficiency = threads.length
    ? Math.max(25, Math.min(100, Math.round(62 + (s.done + s.steps) * 4 - stoppedErrors * 12)))
    : 0
  const composite = Math.round(quality * 0.3 + focus * 0.3 + efficiency * 0.25 + Math.min(100, completedTasks.length * 22) * 0.15)
  const totalThreads = Math.max(1, threads.length)
  const buckets = [
    {
      id: 'core_shipping',
      name: 'Core Shipping',
      highLeverage: true,
      targetShare: 0.55,
      actualShare: workThreads / totalThreads,
      threads: workThreads,
      tasksDone: threads.filter((t) => !t.personal).reduce((n, t) => n + t.tasks.filter((x) => x.done).length, 0),
      improvements: completedTasks.filter((i) => i.bucketId === 'core_shipping').length,
    },
    {
      id: 'personal',
      name: 'Personal',
      highLeverage: false,
      targetShare: 0.15,
      actualShare: (threads.length - workThreads) / totalThreads,
      threads: threads.length - workThreads,
      tasksDone: threads.filter((t) => t.personal).reduce((n, t) => n + t.tasks.filter((x) => x.done).length, 0),
      improvements: completedTasks.filter((i) => i.bucketId === 'personal').length,
    },
  ].filter((b) => b.threads > 0 || b.id === 'core_shipping')

  const projects = grouped.map(([key, items]) => {
    const ps = totals(items)
    const hasError = items.some((t) => t.error)
    const allDone = items.every((t) => t.status === 'done')
    return {
      key,
      company: items[0].company,
      project: items[0].project,
      bucketId: items[0].personal ? 'personal' : 'core_shipping',
      status: hasError ? 'blocked' : allDone ? 'shipped' : 'advancing',
      momentum: ps.progress ?? 60,
      summary: items[0].summary || `${items.length} active thread(s) tracked today.`,
      blockers: hasError ? ['Agent reported an error on one or more threads.'] : [],
      trajectory: allDone ? 'Completed tracked tasks today.' : 'In active progress.',
      improvementsToday: completedTasks.filter((i) => `${i.company} · ${i.project}` === key).length,
    }
  })

  return {
    scorecard: {
      efficiency,
      quality,
      focus,
      composite,
      weights: DEFAULT_WEIGHTS,
      rationale:
        threads.length > 0
          ? 'Live local heuristic preview. Start `python3 manager.py` for persistent Gemini 4 Neon Extra High reviews across days.'
          : 'No threads recorded yet for this day.',
      whatMovedNeedle: completedTasks.slice(0, 3).map((i) => `${i.project}: ${i.title}`),
      frictionNotes: stoppedErrors ? [`${stoppedErrors} thread(s) hit an agent error and need a check-in.`] : [],
      nextFocus: projects.filter((p) => p.status === 'blocked').map((p) => `Unblock ${p.project}`),
      source: 'fallback',
      model: 'gemini-4-neon',
      effort: 'xhigh',
      evaluatedAt: doc?.published || Math.floor(Date.now() / 1000),
    },
    buckets,
    projects,
    improvements: completedTasks,
    agent: {
      model: 'gemini-4-neon',
      effort: 'xhigh',
      cycleCount: 0,
      lastRunAt: doc?.published || 0,
      standingSession: false,
    },
  }
}

export function computeCustomScore(manager, doc, weights) {
  const sc = manager?.scorecard || {}
  const threads = doc?.threads || []
  const s = totals(threads)
  const improvements = manager?.improvements || []
  const impScore = Math.min(
    100,
    improvements.reduce((sum, item) => sum + (item.impact === 'high' ? 30 : item.impact === 'medium' ? 18 : 10), 0),
  )
  const tasksScore = s.progress !== null ? s.progress : s.done > 0 ? Math.min(100, s.done * 25) : 0
  let velocityScore = 0
  if (doc?.league) {
    try {
      const r = race(doc.league, 'public')
      velocityScore = Math.round(r.me?.points || 0)
    } catch {}
  }
  const streak = doc?.player?.streak || 0
  const streakScore = streak > 0 ? Math.min(100, 25 + streak * 8) : 0

  const values = {
    quality: Math.max(0, Math.min(100, Number(sc.quality || 0))),
    focus: Math.max(0, Math.min(100, Number(sc.focus || 0))),
    efficiency: Math.max(0, Math.min(100, Number(sc.efficiency || 0))),
    improvements: impScore,
    tasks: tasksScore,
    velocity: velocityScore,
    streak: streakScore,
  }
  const norm = normalizeWeights(weights)
  const totalWeight = Object.values(norm).reduce((a, b) => a + b, 0) || 1
  const weighted = Object.entries(norm).reduce((acc, [k, w]) => acc + (values[k] || 0) * w, 0)
  return {
    composite: Math.round(weighted / totalWeight),
    values,
    weights: norm,
    totalWeight,
  }
}

function scoreTone(score) {
  if (score >= 80) return 'good'
  if (score >= 60) return 'mid'
  return 'low'
}

export function FocusStrip({ doc, weights, onOpenFocus }) {
  const manager = useMemo(() => deriveManager(doc), [doc])
  const custom = useMemo(() => computeCustomScore(manager, doc, weights), [manager, doc, weights])
  const highLeverageShare = Math.round(
    100 *
      (manager.buckets || [])
        .filter((b) => b.highLeverage)
        .reduce((sum, b) => sum + Number(b.actualShare || 0), 0),
  )
  const impCount = (manager.improvements || []).length
  const sc = manager.scorecard || {}
  return (
    <button className="focusStrip" onClick={onOpenFocus}>
      <div className="focusStripBrand">
        <span className="focusStripIcon">
          <Sparkle weight="fill" />
        </span>
        <div>
          <b>
            Neon Manager · Personal Score {custom.composite}
            <span className="focusUnit">/100</span>
          </b>
          <small>
            {manager.agent?.standingSession
              ? `Standing Gemini 4 Neon (xhigh) · Cycle #${manager.agent.cycleCount}`
              : sc.source === 'baseline'
                ? 'Baseline personal manager score'
                : 'Live focus & efficiency preview'}
          </small>
        </div>
      </div>
      <div className="focusStripPills">
        <span>
          <small>Efficiency</small>
          <b>{sc.efficiency ?? 0}</b>
        </span>
        <span>
          <small>Quality</small>
          <b>{sc.quality ?? 0}</b>
        </span>
        <span>
          <small>Focus</small>
          <b>{sc.focus ?? 0}</b>
        </span>
        <span>
          <small>High-leverage</small>
          <b>{highLeverageShare}%</b>
        </span>
        <span>
          <small>Improvements</small>
          <b>{impCount}</b>
        </span>
      </div>
      <span className="focusStripCta">
        Open Focus <ArrowRight weight="bold" />
      </span>
    </button>
  )
}

export function SelfMetricsEditor({ weights, values, onChange, onSave, saving }) {
  const norm = normalizeWeights(weights)
  const total = Object.values(norm).reduce((a, b) => a + b, 0) || 1
  const previewScore = Math.round(
    Object.entries(norm).reduce((acc, [k, w]) => acc + (values[k] || 0) * w, 0) / total,
  )
  return (
    <div className="metricsEditor">
      <div className="eyebrow">
        <Sliders weight="duotone" />
        Personal Scorecard Weights
      </div>
      <h2>Measure what matters to you</h2>
      <p>
        External GitHub leagues only see public commits and PRs. Configure how your private composite score weighs
        efficiency, craft, strategic focus, daily improvements, and velocity.
      </p>
      <div className="presetRow" role="group" aria-label="Scorecard presets">
        {Object.entries(METRIC_PRESETS).map(([id, preset]) => (
          <button key={id} className="presetBtn" onClick={() => onChange({ ...preset.weights })}>
            {preset.label}
          </button>
        ))}
      </div>
      <div className="previewComposite">
        <span>Live composite with these weights</span>
        <strong>
          {previewScore}
          <small>/100</small>
        </strong>
      </div>
      <div className="sliderList">
        {METRIC_CATALOG.map((m) => {
          const w = norm[m.id] || 0
          const share = Math.round((100 * w) / total)
          return (
            <label className="sliderRow" key={m.id}>
              <div className="sliderHead">
                <span>
                  <b>{m.label}</b>
                  <small>{m.hint}</small>
                </span>
                <span className="sliderVal">
                  <em>{values[m.id] ?? 0} pts</em>
                  <b>{share}%</b>
                </span>
              </div>
              <input
                type="range"
                min="0"
                max="100"
                step="5"
                value={w}
                aria-label={m.label + ' weight'}
                onChange={(e) => onChange({ ...norm, [m.id]: Number(e.target.value) })}
              />
            </label>
          )
        })}
      </div>
      <div className="actions">
        <button className="primary" onClick={onSave} disabled={saving}>
          <Check weight="bold" />
          {saving ? 'Saving…' : 'Save my metrics'}
        </button>
      </div>
    </div>
  )
}

const NEON_QUICK_PROMPTS = [
  'Diagnose today’s highest-friction threads and tell me exactly how to automate them so I interject less.',
  'Review my autonomy trend and recommend realistic hands-off targets for this week.',
  'Which repeated steering patterns should become a permanent skill, hook, or background daemon?',
  'What long-term rules and priorities do you remember from Hindsight?',
]

export function NeonConsole({ manager, apiMode = 'single', draftPrompt = '', draftContext = null, onClearDraft }) {
  const [messages, setMessages] = useState([])
  const [pendingCount, setPendingCount] = useState(0)
  const [input, setInput] = useState('')
  const [context, setContext] = useState(null)
  const [sending, setSending] = useState(false)
  const [chatErr, setChatErr] = useState('')
  const boxRef = useRef(null)
  const feedRef = useRef(null)

  const mem = manager?.memory || {}
  const chatEnabled = apiMode === 'single'

  useEffect(() => {
    if (draftPrompt) {
      setInput(draftPrompt)
      setContext(draftContext || null)
      onClearDraft?.()
      setTimeout(() => boxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80)
    }
  }, [draftPrompt, draftContext])

  useEffect(() => {
    if (!chatEnabled) return
    let stop = false
    const load = async () => {
      try {
        const r = await fetch('/api/threads/manager/chat', { cache: 'no-store' })
        if (!r.ok || stop) return
        const d = await r.json()
        if (!stop && Array.isArray(d.messages)) {
          setMessages(d.messages)
          setPendingCount(Number(d.pendingCount || 0))
        }
      } catch {}
    }
    load()
    const timer = setInterval(load, pendingCount > 0 ? 3000 : 12000)
    return () => {
      stop = true
      clearInterval(timer)
    }
  }, [chatEnabled, pendingCount])

  useEffect(() => {
    if (feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight
    }
  }, [messages.length, pendingCount])

  const send = async (textOverride) => {
    const body = String(textOverride !== undefined ? textOverride : input).trim()
    if (!body || sending || !chatEnabled) return
    setSending(true)
    setChatErr('')
    try {
      const r = await fetch('/api/threads/manager/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body, context }),
      })
      if (!r.ok) throw Error()
      const d = await r.json()
      setMessages(d.messages || [])
      setPendingCount(Number(d.pendingCount || 1))
      setInput('')
      setContext(null)
    } catch {
      setChatErr('Could not deliver message to Neon manager. Try again.')
    } finally {
      setSending(false)
    }
  }

  return (
    <section className="neonConsoleBox" ref={boxRef} aria-label="Direct interactive Neon Extra High Manager console">
      <div className="neonConsoleHead">
        <div>
          <span className="benchEyebrow">DIRECT NEURAL LINK · STANDING MANAGER + HINDSIGHT</span>
          <h2>
            <Brain size={20} weight="duotone" className="seaIcon" /> Talk Directly to Neon Extra High
          </h2>
        </div>
        <span
          className="hindsightBadge"
          title={`Dedicated Hindsight memory bank: ${mem.bank || 'threadwatch-manager'}`}
        >
          <Sparkle size={12} weight="fill" />
          Hindsight · {mem.bank || 'threadwatch-manager'}
          {mem.connected ? ` (${mem.factCount || 0} nodes)` : ' · syncing'}
        </span>
      </div>

      <div className="neonQuickPrompts">
        {NEON_QUICK_PROMPTS.map((q) => (
          <button key={q} type="button" className="neonQuickChip" onClick={() => setInput(q)}>
            {q}
          </button>
        ))}
      </div>

      <div className="neonChatFeed" ref={feedRef}>
        {messages.length === 0 ? (
          <div className="empty">
            Ask Neon Extra High anything about today’s threads, friction hotspots, automation ideas, or give it standing
            rules to remember in Hindsight.
          </div>
        ) : (
          messages.map((m) => (
            <article className={'neonChatMsg role-' + m.role} key={m.id}>
              <div className="neonChatMsgHead">
                <b>{m.role === 'user' ? 'You' : `Neon (${m.effort || 'xhigh'})`}</b>
                <span>{m.createdAt ? `${timeLabel(m.createdAt)} ${zoneShort(m.createdAt)}` : ''}</span>
                {m.role === 'user' && m.status === 'pending' && <em>queued for Studio0…</em>}
              </div>
              {m.context?.title && (
                <small className="neonMemChip">
                  Thread context: {m.context.project ? `${m.context.project} · ` : ''}
                  {m.context.title}
                </small>
              )}
              <div className="neonChatMsgBody">{m.body}</div>
              {Array.isArray(m.memoryRefs) && m.memoryRefs.length > 0 && (
                <div className="neonMemRefs">
                  {m.memoryRefs.map((ref, idx) => (
                    <span className="neonMemChip" key={idx}>
                      Hindsight: {ref}
                    </span>
                  ))}
                </div>
              )}
            </article>
          ))
        )}
        {pendingCount > 0 && (
          <div className="neonChatPending">
            <Sparkle size={14} weight="fill" />
            Neon Extra High is recalling Hindsight memory &amp; analyzing live telemetry…
          </div>
        )}
      </div>

      {chatErr && <p className="warning">{chatErr}</p>}

      <form
        className="neonComposer"
        onSubmit={(e) => {
          e.preventDefault()
          send()
        }}
      >
        {context?.title && (
          <div className="neonAttachPill">
            <span>
              Attached friction context: <b>{context.title}</b> ({context.asks} interjections ·{' '}
              {(context.friction || []).join(', ')})
            </span>
            <button type="button" onClick={() => setContext(null)} aria-label="Remove attached thread context">
              <X size={14} />
            </button>
          </div>
        )}
        <div className="neonComposerRow">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault()
                send()
              }
            }}
            placeholder={
              chatEnabled
                ? 'Ask Neon how to automate a friction hotspot, review autonomy goals, or store a standing rule in Hindsight… (⌘+Enter to send)'
                : 'Direct manager chat is available in single-owner live mode.'
            }
            disabled={!chatEnabled || sending}
          />
          <button type="submit" className="primary" disabled={!chatEnabled || sending || !input.trim()}>
            <PaperPlaneRight size={15} weight="bold" />
            {sending ? 'Sending…' : 'Send to Neon'}
          </button>
        </div>
      </form>
    </section>
  )
}

export function FocusDashboard({
  doc,
  weights,
  onEditMetrics,
  openThread,
  openProject,
  live,
  apiMode = 'single',
  draftPrompt = '',
  draftContext = null,
  onClearDraft,
}) {
  const manager = useMemo(() => deriveManager(doc), [doc])
  const custom = useMemo(() => computeCustomScore(manager, doc, weights), [manager, doc, weights])
  const [bucketFilter, setBucketFilter] = useState('')
  const [impactFilter, setImpactFilter] = useState('')

  const sc = manager.scorecard || {}
  const buckets = manager.buckets || []
  const projects = manager.projects || []
  const improvements = manager.improvements || []
  const agent = manager.agent || {}

  const bucketById = useMemo(() => {
    const m = new Map()
    buckets.forEach((b, idx) => m.set(b.id, { ...b, color: BUCKET_COLORS[idx % BUCKET_COLORS.length] }))
    return m
  }, [buckets])

  const highLeveragePct = Math.round(
    100 * buckets.filter((b) => b.highLeverage).reduce((acc, b) => acc + Number(b.actualShare || 0), 0),
  )
  const targetHighLeveragePct = Math.round(
    100 * buckets.filter((b) => b.highLeverage).reduce((acc, b) => acc + Number(b.targetShare || 0), 0),
  )

  const filteredProjects = projects.filter((p) => !bucketFilter || p.bucketId === bucketFilter)
  const filteredImprovements = improvements.filter(
    (imp) => (!bucketFilter || imp.bucketId === bucketFilter) && (!impactFilter || imp.impact === impactFilter),
  )

  const threadById = useMemo(() => {
    const map = new Map()
    for (const t of [...(doc.threads || []), ...(doc.carry || [])]) map.set(t.id, t)
    return map
  }, [doc.threads, doc.carry])

  const activeWeights = METRIC_CATALOG.filter((m) => (custom.weights[m.id] || 0) > 0)

  return (
    <div className="focusPage">
      <section className="focusHero">
        <div className="focusHeroMain">
          <div className="focusAgentPill">
            <Sparkle weight="fill" />
            <span>
              {agent.standingSession
                ? `Standing ${agent.model || 'gemini-4-neon'} · ${(agent.effort || 'xhigh').toUpperCase()}`
                : sc.source === 'baseline'
                  ? 'Baseline Personal Manager'
                  : 'Personal Efficiency Engine'}
            </span>
            {agent.cycleCount > 0 && <em>Cycle #{agent.cycleCount}</em>}
          </div>
          <div className="focusHeroScore">
            <div className="compositeReadout">
              <strong>{custom.composite}</strong>
              <div>
                <span>Personal Composite</span>
                <small>
                  Weighted across {activeWeights.length} chosen {activeWeights.length === 1 ? 'metric' : 'metrics'}
                </small>
              </div>
            </div>
            <button className="customizeBtn" onClick={onEditMetrics}>
              <Sliders weight="bold" />
              Customize my metrics
            </button>
          </div>
          <p className="focusRationale">{sc.rationale}</p>
          <div className="focusWeightTags">
            {activeWeights.map((m) => {
              const pct = Math.round((100 * custom.weights[m.id]) / custom.totalWeight)
              return (
                <span key={m.id}>
                  {m.label} <b>{pct}%</b>
                </span>
              )
            })}
          </div>
        </div>
        <div className="focusPillars">
          {[
            { id: 'efficiency', label: 'Efficiency', value: sc.efficiency ?? 0, sub: 'Output vs friction' },
            { id: 'quality', label: 'Work Quality', value: sc.quality ?? 0, sub: 'Craft & verification' },
            { id: 'focus', label: 'Focus Alignment', value: sc.focus ?? 0, sub: `${highLeveragePct}% high-leverage` },
          ].map(({ id, label, value, sub }) => (
            <div className={'pillarCard ' + scoreTone(value)} key={id}>
              <RadialGauge value={value} label={label} sub={sub} tone={scoreTone(value)} size={104} />
            </div>
          ))}
        </div>
      </section>

      <section className="box bucketBox">
        <div className="boxTitle">
          <div className="heading">
            <Compass size={20} weight="duotone" className="seaIcon" />
            <h2>Strategic Buckets</h2>
            <span className="count">{buckets.length}</span>
          </div>
          <div className="bucketSummaryMeta">
            <span className="leverageTag">
              <Flame weight="fill" />
              High-leverage: <b>{highLeveragePct}%</b>
              {targetHighLeveragePct > 0 ? ` (target ${targetHighLeveragePct}%)` : ''}
            </span>
            {bucketFilter && (
              <button className="textButton" onClick={() => setBucketFilter('')}>
                Show all buckets
              </button>
            )}
          </div>
        </div>
        <div className="bucketBarWrap">
          <div className="bucketStackedBar" role="img" aria-label="Effort share across strategic buckets">
            {buckets
              .filter((b) => (b.actualShare || 0) > 0)
              .map((b) => {
                const meta = bucketById.get(b.id)
                return (
                  <button
                    key={b.id}
                    className={bucketFilter === b.id ? 'seg activeSeg' : 'seg'}
                    style={{
                      width: Math.max(4, Math.round((b.actualShare || 0) * 100)) + '%',
                      backgroundColor: meta?.color || '#0f7a5a',
                    }}
                    title={`${b.name}: ${Math.round((b.actualShare || 0) * 100)}%`}
                    onClick={() => setBucketFilter(bucketFilter === b.id ? '' : b.id)}
                  />
                )
              })}
          </div>
          <div className="bucketGrid">
            {buckets.map((b) => {
              const meta = bucketById.get(b.id)
              const actual = Math.round((b.actualShare || 0) * 100)
              const target = Math.round((b.targetShare || 0) * 100)
              return (
                <button
                  key={b.id}
                  className={'bucketCard' + (bucketFilter === b.id ? ' selected' : '')}
                  aria-pressed={bucketFilter === b.id}
                  onClick={() => setBucketFilter(bucketFilter === b.id ? '' : b.id)}
                >
                  <div className="bucketCardHead">
                    <i style={{ background: meta?.color }} />
                    <b>{b.name}</b>
                    {b.highLeverage && <span className="hlBadge">High-leverage</span>}
                  </div>
                  <div className="bucketCardNums">
                    <strong>{actual}%</strong>
                    {target > 0 && <small>target {target}%</small>}
                  </div>
                  <small>
                    {b.threads} {b.threads === 1 ? 'thread' : 'threads'} · {b.tasksDone} tasks done · {b.improvements}{' '}
                    {b.improvements === 1 ? 'improvement' : 'improvements'}
                  </small>
                </button>
              )
            })}
          </div>
        </div>
      </section>

      <div className="focusColumns">
        <div className="focusPrimary">
          <section className="box improvementsBox">
            <div className="boxTitle">
              <div className="heading">
                <TrendUp size={20} weight="duotone" className="seaIcon" />
                <h2>Improvements Shipped Today</h2>
                <span className="count">{filteredImprovements.length}</span>
              </div>
              <div className="impactFilterGroup" role="group" aria-label="Filter improvements by impact">
                {['', 'high', 'medium', 'low'].map((lvl) => (
                  <button
                    key={lvl || 'all'}
                    aria-pressed={impactFilter === lvl}
                    onClick={() => setImpactFilter(lvl)}
                  >
                    {lvl ? lvl[0].toUpperCase() + lvl.slice(1) : 'All'}
                  </button>
                ))}
              </div>
            </div>
            {filteredImprovements.length === 0 ? (
              <div className="empty">
                No verified improvements match the current filter.
                {(bucketFilter || impactFilter) && (
                  <button
                    className="textButton"
                    onClick={() => {
                      setBucketFilter('')
                      setImpactFilter('')
                    }}
                  >
                    Clear filters
                  </button>
                )}
              </div>
            ) : (
              <div className="impList">
                {filteredImprovements.map((imp) => {
                  const bMeta = bucketById.get(imp.bucketId)
                  const proofThread = threadById.get(imp.proofUid)
                  return (
                    <article className="impItem" key={imp.id}>
                      <div className="impMeta">
                        <span className="impProject">
                          <i style={{ background: bMeta?.color || '#0f7a5a' }} />
                          <b>{imp.project}</b>
                          <small>{imp.company}</small>
                        </span>
                        <div className="impTags">
                          <span className={'catTag cat-' + imp.category}>
                            {CATEGORY_LABELS[imp.category] || imp.category}
                          </span>
                          <span className={'impactTag imp-' + imp.impact}>{imp.impact} impact</span>
                        </div>
                      </div>
                      <h3>{imp.title}</h3>
                      <p>{imp.detail}</p>
                      <div className="impFooter">
                        <small>
                          <Clock size={13} />
                          {imp.proofTs ? (live ? ago(imp.proofTs) : timeLabel(imp.proofTs)) : 'Verified today'}
                          {bMeta ? ` · ${bMeta.name}` : ''}
                        </small>
                        {proofThread && (
                          <button className="textButton" onClick={() => openThread(proofThread)}>
                            Inspect proof thread <ArrowUpRight />
                          </button>
                        )}
                      </div>
                    </article>
                  )
                })}
              </div>
            )}
          </section>

          <section className="box progressionBox">
            <div className="boxTitle">
              <div className="heading">
                <Stack size={20} weight="duotone" className="seaIcon" />
                <h2>Project Progression</h2>
                <span className="count">{filteredProjects.length}</span>
              </div>
              {bucketFilter && (
                <span className="filterPill">
                  <FunnelSimple size={14} /> {bucketById.get(bucketFilter)?.name || bucketFilter}
                </span>
              )}
            </div>
            {filteredProjects.length === 0 ? (
              <div className="empty">No projects in this bucket yet.</div>
            ) : (
              <div className="progList">
                {filteredProjects.map((p) => {
                  const bMeta = bucketById.get(p.bucketId)
                  const st = STATUS_META[p.status] || STATUS_META.advancing
                  return (
                    <button className="progCard" key={p.key} onClick={() => openProject(p.key)}>
                      <div className="progTop">
                        <div>
                          <div className="progEyebrow">
                            <span>{p.company}</span>
                            {bMeta && (
                              <span className="bucketMini">
                                <i style={{ background: bMeta.color }} />
                                {bMeta.name}
                              </span>
                            )}
                          </div>
                          <b>{p.project}</b>
                        </div>
                        <span className={'progStatus ' + st.cls}>{st.label}</span>
                      </div>
                      <p className="progSummary">{p.summary}</p>
                      {p.trajectory && <small className="progTrajectory">{p.trajectory}</small>}
                      {p.blockers?.length > 0 && (
                        <div className="progBlocker">
                          <WarningCircle weight="fill" size={15} />
                          <span>{p.blockers.join(' · ')}</span>
                        </div>
                      )}
                      <div className="progFoot">
                        <div className="progMomentum">
                          <span>Momentum</span>
                          <div className="bar">
                            <span style={{ width: Math.max(0, Math.min(100, p.momentum || 0)) + '%' }} />
                          </div>
                          <b>{p.momentum ?? 0}</b>
                        </div>
                        <small>
                          {p.improvementsToday || 0}{' '}
                          {(p.improvementsToday || 0) === 1 ? 'improvement' : 'improvements'} today
                        </small>
                        <CaretRight />
                      </div>
                    </button>
                  )
                })}
              </div>
            )}
          </section>
        </div>

        <aside className="focusAside">
          <section className="box managerBrief">
            <div className="boxTitle">
              <div className="heading">
                <Sparkle size={19} weight="fill" className="seaIcon" />
                <h2>Manager Brief</h2>
              </div>
              <small>
                {sc.evaluatedAt
                  ? live
                    ? ago(sc.evaluatedAt)
                    : `${timeLabel(sc.evaluatedAt)} ${zoneShort(sc.evaluatedAt)}`
                  : ''}
              </small>
            </div>
            <div className="briefBody">
              <div className="briefBlock">
                <h3>
                  <CheckCircle weight="fill" className="goodIcon" /> What moved the needle
                </h3>
                {(sc.whatMovedNeedle || []).length ? (
                  <ul>
                    {sc.whatMovedNeedle.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                ) : (
                  <small>Waiting for verified completions today.</small>
                )}
              </div>

              <div className="briefBlock">
                <h3>
                  <WarningCircle weight="fill" className="warnIcon" /> Friction &amp; drift spotted
                </h3>
                {(sc.frictionNotes || []).length ? (
                  <ul>
                    {sc.frictionNotes.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                ) : (
                  <small>No major friction or drift flagged today.</small>
                )}
              </div>

              <div className="briefBlock">
                <h3>
                  <Lightning weight="fill" className="seaIcon" /> Highest-leverage next moves
                </h3>
                {(sc.nextFocus || []).length ? (
                  <ul>
                    {sc.nextFocus.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                ) : (
                  <small>Keep executing on your active high-leverage bucket.</small>
                )}
              </div>

              <div className="agentMetaFoot">
                <div>
                  <span>Agent</span>
                  <b>
                    {agent.model || 'gemini-4-neon'} ({agent.effort || 'xhigh'})
                  </b>
                </div>
                <div>
                  <span>Mode</span>
                  <b>{agent.standingSession ? `Standing memory · Cycle #${agent.cycleCount}` : sc.source || 'preview'}</b>
                </div>
              </div>
            </div>
          </section>
        </aside>
      </div>

      <NeonConsole
        manager={manager}
        apiMode={apiMode}
        draftPrompt={draftPrompt}
        draftContext={draftContext}
        onClearDraft={onClearDraft}
      />
    </div>
  )
}
