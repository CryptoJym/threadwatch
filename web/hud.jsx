import { useState, useMemo, useEffect, useRef, memo } from 'react'
import {
  WarningCircle,
  Lightning,
  Check,
  CheckCircle,
  Brain,
  ArrowRight,
  ClockCountdown,
  Pulse,
  Robot,
  ChatsCircle,
  Sparkle,
  Crosshair,
  SlidersHorizontal,
  CaretDown,
  CaretUp,
  SpeakerHigh,
  SpeakerSlash,
  Image,
  Trophy,
} from '@phosphor-icons/react'
import { ago, format, zone } from './model.mjs'
import { avatar } from './levels.mjs'
import { analyzeThreadFriction } from './quality.mjs'
import { ambientSynth, AMBIENT_TRACKS } from './synth.mjs'
import { Portrait, playerName } from './gamify.jsx'

export const HUD_SCENES = [
  { id: 'neotokyo', label: 'Neo-Tokyo', src: '/threads/scenes/neotokyo.webp', hint: 'Section 9 rainy skyline bridge' },
  { id: 'wired', label: 'Layer 07', src: '/threads/scenes/wired.webp', hint: '3 AM Wired utility lines' },
  { id: 'stealth', label: 'Stealth', src: '', hint: 'Pure obsidian HUD optics' },
]

/** Live horizontal optical audio waveform ribbon inside the HUD top visor bar. */
function HudAudioRibbon() {
  const [audio, setAudio] = useState(() => ambientSynth.getState())
  const canvasRef = useRef(null)

  useEffect(() => ambientSynth.subscribe(setAudio), [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const w = 132
    const h = 18
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = w * dpr
    canvas.height = h * dpr
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const bars = 22
    const bins = new Float32Array(bars)
    const smooth = new Float32Array(bars)
    let raf = 0

    const draw = () => {
      if (audio.playing && !document.hidden) ambientSynth.getSpectrum(bins)
      else bins.fill(0)

      ctx.clearRect(0, 0, w, h)
      const gap = 2
      const bw = (w - gap * (bars - 1)) / bars
      for (let i = 0; i < bars; i++) {
        const target = audio.playing ? Math.max(0.12, bins[i]) : 0.1
        smooth[i] += (target - smooth[i]) * 0.28
        const bh = Math.max(2, smooth[i] * h)
        const y = (h - bh) / 2
        ctx.fillStyle = i > bars * 0.72 ? 'rgba(184, 140, 255, 0.9)' : 'rgba(54, 245, 214, 0.92)'
        ctx.fillRect(i * (bw + gap), y, bw, bh)
      }
      if (audio.playing) raf = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(raf)
  }, [audio.playing])

  if (!audio.supported) return null
  const activeTrack = AMBIENT_TRACKS.find((t) => t.id === audio.track) || AMBIENT_TRACKS[0]
  return (
    <button
      type="button"
      className={'hudVisorAudio' + (audio.playing ? ' live' : '')}
      onClick={() => ambientSynth.toggle()}
      title={audio.playing ? `Playing ${activeTrack.name} — click to pause` : `Play ${activeTrack.name}`}
    >
      {audio.playing ? <SpeakerHigh size={13} weight="bold" /> : <SpeakerSlash size={13} weight="bold" />}
      <canvas ref={canvasRef} width={132} height={18} className="hudAudioCanvas" aria-hidden="true" />
      <span>{audio.playing ? activeTrack.short.toUpperCase() : 'AUDIO OFF'}</span>
    </button>
  )
}

/** Precision AAA Game-Instrument Tactical Optic Reticle (24h Chrono + Autonomy/Friction Arcs). */
const HudOpticReticle = memo(function HudOpticReticle({
  chrono,
  autonomy,
  frictionPct,
  xp,
  level,
  layerTag,
  windowLabel,
  selectedHour,
  onSelectHour,
}) {
  const [hoverHour, setHoverHour] = useState(null)
  const cur = chrono?.current || Array(24).fill(0)
  const prev = chrono?.previous || Array(24).fill(0)
  const xpHr = chrono?.xpCurrent || Array(24).fill(0)
  const activeHour = Number.isFinite(chrono?.activeHour) ? chrono.activeHour : 12
  const maxVal = Math.max(2, ...cur, ...prev)
  const focusHour = hoverHour !== null ? hoverHour : selectedHour

  const cx = 140
  const cy = 140
  const polar = (deg, r) => {
    const rad = ((deg - 90) * Math.PI) / 180
    return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)]
  }
  const fmtHr = (h) => (h === 0 ? '12 AM' : h === 12 ? '12 PM' : h < 12 ? `${h} AM` : `${h - 12} PM`)
  const handAngle = ((selectedHour !== null ? selectedHour : activeHour) / 24) * 360
  const [hsx, hsy] = polar(handAngle, 51)
  const [hx, hy] = polar(handAngle, 108)

  // Volumetric inner telemetry arcs (Autonomy left semi-arc, Friction right semi-arc)
  const arcR = 57
  const circ = 2 * Math.PI * arcR
  const autoFrac = Math.min(1, Math.max(0.06, (Number(autonomy) || 0) / 1.5))
  const fricFrac = Math.min(1, Math.max(0.04, (Number(frictionPct) || 0) / 100))

  return (
    <div className="hudReticleWrap">
      <svg className="hudReticleSvg" viewBox="0 0 280 280" role="img" aria-label="24-hour tactical autonomy reticle">
        <defs>
          <radialGradient id="hudCoreGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.2" />
            <stop offset="68%" stopColor="var(--cobalt)" stopOpacity="0.06" />
            <stop offset="100%" stopColor="var(--bg)" stopOpacity="0" />
          </radialGradient>
        </defs>

        <circle cx={cx} cy={cy} r="128" fill="url(#hudCoreGlow)" />

        {/* Outer compass ring + precision crosshairs */}
        <circle cx={cx} cy={cy} r="124" className="hudRingOuter" />
        <circle cx={cx} cy={cy} r="114" className="hudRingDashed" />
        <circle cx={cx} cy={cy} r="76" className="hudRingMid" />
        <circle cx={cx} cy={cy} r="49" className="hudRingCore" />

        {/* Crosshair ticks at N/E/S/W */}
        <line x1={cx} y1="6" x2={cx} y2="20" className="hudCrossTick" />
        <line x1={cx} y1="260" x2={cx} y2="274" className="hudCrossTick" />
        <line x1="6" y1={cy} x2="20" y2={cy} className="hudCrossTick" />
        <line x1="260" y1={cy} x2="274" y2={cy} className="hudCrossTick" />

        {/* Inner volumetric Autonomy & Friction telemetry arcs */}
        <circle
          cx={cx}
          cy={cy}
          r={arcR}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={`${circ * 0.42 * autoFrac} ${circ}`}
          transform={`rotate(140 ${cx} ${cy})`}
          opacity="0.92"
        />
        <circle
          cx={cx}
          cy={cy}
          r={arcR}
          fill="none"
          stroke="var(--hazard)"
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray={`${circ * 0.34 * fricFrac} ${circ}`}
          transform={`rotate(-35 ${cx} ${cy})`}
          opacity="0.82"
        />

        {/* 24 clickable hourly telemetry vectors */}
        {Array.from({ length: 24 }, (_, h) => {
          const deg = (h / 24) * 360
          const curRatio = Math.min(1, cur[h] / maxVal)
          const prevRatio = Math.min(1, prev[h] / maxVal)
          const [p1x, p1y] = polar(deg, 65)
          const [p2x, p2y] = polar(deg, 65 + prevRatio * 10)
          const [c1x, c1y] = polar(deg, 80)
          const [c2x, c2y] = polar(deg, 80 + (cur[h] > 0 ? Math.max(6, curRatio * 29) : 3))
          const [hitX, hitY] = polar(deg, 115)
          const isNow = h === activeHour
          const isHov = h === hoverHour
          const isSel = h === selectedHour
          return (
            <g
              key={h}
              className="dialHourGroup"
              onMouseEnter={() => setHoverHour(h)}
              onMouseLeave={() => setHoverHour(null)}
              onClick={() => {
                if (!onSelectHour) return
                ambientSynth.playSfx('step')
                onSelectHour(isSel ? null : h)
              }}
            >
              <line x1={p1x} y1={p1y} x2={hitX} y2={hitY} stroke="transparent" strokeWidth="12" />
              {prev[h] > 0 && (
                <line x1={p1x} y1={p1y} x2={p2x} y2={p2y} className="dialPrevBar" strokeWidth="3" strokeLinecap="round" />
              )}
              <line
                x1={c1x}
                y1={c1y}
                x2={c2x}
                y2={c2y}
                className={
                  'dialCurBar' +
                  (cur[h] > 0 ? ' lit' : '') +
                  (isNow ? ' now' : '') +
                  (isHov ? ' hov' : '') +
                  (isSel ? ' sel' : '')
                }
                strokeWidth={isSel ? '6.5' : cur[h] > 0 ? '4.8' : '2'}
                strokeLinecap="round"
              />
            </g>
          )
        })}

        {/* Compass hour numerals */}
        {[
          [0, '00'],
          [6, '06'],
          [12, '12'],
          [18, '18'],
        ].map(([h, txt]) => {
          const [tx, ty] = polar((h / 24) * 360, 134)
          return (
            <text key={txt} x={tx} y={ty + 3.5} textAnchor="middle" className="hudReticleNum">
              {txt}
            </text>
          )
        })}

        {/* Optical sweep needle (starts cleanly outside inner readout ring) */}
        <line x1={hsx} y1={hsy} x2={hx} y2={hy} className="dialNeedle" strokeWidth="1.7" />
        <circle cx={hx} cy={hy} r="3.8" className="dialNeedleTip" />
      </svg>

      <div className="hudReticleCenter">
        {focusHour !== null ? (
          <>
            <span className="hudReticleTag">
              {fmtHr(focusHour)}
              {selectedHour === focusHour ? ' · LOCK' : ''}
            </span>
            <strong>{cur[focusHour]}</strong>
            <small>
              msgs · {prev[focusHour] || 0} prior{xpHr[focusHour] ? ` · +${xpHr[focusHour]} XP` : ''}
            </small>
          </>
        ) : (
          <>
            <span className="hudReticleTag">{layerTag || windowLabel || 'AUTONOMY'}</span>
            <strong>{autonomy}×</strong>
            <small>
              {format(xp)} XP · LV {level}
            </small>
          </>
        )}
      </div>

      {selectedHour !== null && onSelectHour && (
        <button type="button" className="dialClearBtn hudLockClear" onClick={() => onSelectHour(null)}>
          Unlock {fmtHr(selectedHour)} ×
        </button>
      )}
    </div>
  )
})

/**
 * Full-Viewport Section 9 × Serial Experiments Lain Tactical Command HUD.
 * Turns passive stats into an action-first decision cockpit:
 * - Sector Radar (filter by company with live error/working beacons)
 * - 3-Lane Decision Triage (Critical Errors + Stalled Nudges + 1-Click Sweep All Clean Autopilot)
 * - AAA Optical Autonomy Reticle (24h interactive click-to-lock radar)
 * - Live Working Fleet + Interjection Sinkhole Radar with 1-click "Automate (Neon)" dispatch
 */
export function TacticalHud({
  doc,
  comp,
  queue = [],
  scope = '',
  onSelectScope,
  selectedHour = null,
  onSelectHour,
  sceneId = 'neotokyo',
  onChangeScene,
  onOpenThread,
  onMarkOne,
  onSweepClean,
  onAskNeon,
  onStartSprint,
  onOpenLeague,
  onOpenXp,
  busy = false,
  showAnalytics = false,
  onToggleAnalytics,
}) {
  const [triageLane, setTriageLane] = useState('critical') // critical | stalled | clean
  const [clock, setClock] = useState(() => {
    try {
      return new Intl.DateTimeFormat('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
        timeZone: zone,
      }).format(new Date())
    } catch {
      return ''
    }
  })

  useEffect(() => {
    const id = setInterval(() => {
      if (document.hidden) return
      try {
        setClock(
          new Intl.DateTimeFormat('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
            timeZone: zone,
          }).format(new Date()),
        )
      } catch {}
    }, 1000)
    return () => clearInterval(id)
  }, [])

  const allThreads = useMemo(() => [...(doc?.threads || []), ...(doc?.carry || [])], [doc])

  // Split unreviewed queue into 3 actionable priority tiers
  const triage = useMemo(() => {
    const critical = []
    const stalled = []
    const clean = []
    for (const t of queue) {
      const asks = Array.isArray(t.asks) ? t.asks.length : 0
      if (t.error) critical.push(t)
      else if (t.status === 'stopped') stalled.push(t)
      else if (t.status === 'done' && asks <= 3) clean.push(t)
      else stalled.push(t)
    }
    return { critical, stalled, clean }
  }, [queue])

  // Default to stalled if there are 0 critical errors, or clean if only clean remain
  const effectiveLane =
    triageLane === 'critical' && triage.critical.length === 0
      ? triage.stalled.length > 0
        ? 'stalled'
        : 'clean'
      : triageLane === 'stalled' && triage.stalled.length === 0 && triage.critical.length > 0
        ? 'critical'
        : triageLane

  const laneItems =
    effectiveLane === 'critical' ? triage.critical : effectiveLane === 'stalled' ? triage.stalled : triage.clean

  // Live currently working / active agents
  const liveWorking = useMemo(
    () =>
      (doc?.threads || [])
        .filter((t) => t.status === 'working' || t.status === 'active')
        .sort((a, b) => (b.status === 'working' ? 1 : 0) - (a.status === 'working' ? 1 : 0) || (b.last || 0) - (a.last || 0))
        .slice(0, 5),
    [doc],
  )

  // Top Interjection Sinkholes ("Where are you babysitting agents most?")
  const sinkholes = useMemo(() => {
    const seenIds = new Set()
    return allThreads
      .filter((t) => {
        if (!t?.id || seenIds.has(t.id)) return false
        seenIds.add(t.id)
        return (t.asks?.length || 0) >= 5
      })
      .map((t) => ({ t, asks: t.asks?.length || 0, diag: analyzeThreadFriction(t) }))
      .sort((a, b) => b.asks - a.asks)
      .slice(0, 4)
  }, [allThreads])

  // Company / Sector Radar pills
  const sectors = useMemo(() => {
    const map = new Map()
    for (const t of doc?.threads || []) {
      const key = t.company || 'Other'
      if (key === 'Sorting') continue
      const cur = map.get(key) || { name: key, total: 0, working: 0, errors: 0, stalled: 0 }
      cur.total += 1
      if (t.status === 'working') cur.working += 1
      if (t.error) cur.errors += 1
      else if (t.status === 'stopped') cur.stalled += 1
      map.set(key, cur)
    }
    return [...map.values()]
      .sort((a, b) => b.errors - a.errors || b.working - a.working || b.total - a.total)
      .slice(0, 8)
  }, [doc])

  const player = doc?.player
  const av = avatar(player)
  const name = playerName(player)
  const cur = comp.current
  const d = comp.deltas
  const autoGoal = comp.trendGoals?.goals?.find((g) => g.id === 'autonomy')
  const fricGoal = comp.trendGoals?.goals?.find((g) => g.id === 'friction')
  const autonomyVal = autoGoal?.current ?? 0
  const frictionPct = fricGoal?.current ?? 0
  const workingCount = (doc?.threads || []).filter((t) => t.status === 'working' || t.status === 'active').length
  const onlineSources = (doc?.sources || []).filter((s) => Date.now() / 1000 - (s.at || 0) < 110).length
  const maxSinkholeAsks = Math.max(10, sinkholes[0]?.asks || 10)

  return (
    <section className="tacticalHud" aria-label="Section 9 Tactical Command HUD">
      {/* Precision Optical Corner Targeting Brackets */}
      <span className="hudCorner tl" aria-hidden="true" />
      <span className="hudCorner tr" aria-hidden="true" />
      <span className="hudCorner bl" aria-hidden="true" />
      <span className="hudCorner br" aria-hidden="true" />

      {/* Top Visor Telemetry Ribbon */}
      <div className="hudTopStrip">
        <div className="hudSysId">
          <span className="hudLiveDot" />
          <b>SECTION 9 // TACTICAL HUD</b>
          <span className="hudSep">·</span>
          <span>{onlineSources}/{doc?.sources?.length || 0} NODES</span>
          <span className="hudSep">·</span>
          <span>{workingCount} LIVE AGENTS</span>
          {clock && (
            <>
              <span className="hudSep">·</span>
              <span className="hudClock">{clock}</span>
            </>
          )}
        </div>

        <HudAudioRibbon />

        <div className="hudSceneSwitch" role="group" aria-label="HUD backdrop scene">
          <Image size={13} weight="bold" className="hudSceneIcon" aria-hidden="true" />
          {HUD_SCENES.map((sc) => (
            <button
              key={sc.id}
              type="button"
              className={'hudSceneBtn' + (sceneId === sc.id ? ' active' : '')}
              aria-pressed={sceneId === sc.id}
              title={sc.hint}
              onClick={() => {
                ambientSynth.playSfx('step')
                onChangeScene?.(sc.id)
              }}
            >
              {sc.label}
            </button>
          ))}
        </div>
      </div>

      {/* Company / Sector Radar Strip */}
      {sectors.length > 0 && (
        <div className="hudSectorStrip" role="group" aria-label="Filter by company sector">
          <button
            type="button"
            className={'hudSectorPill' + (!scope ? ' active' : '')}
            onClick={() => onSelectScope?.('')}
          >
            <Crosshair size={12} weight="bold" />
            ALL SECTORS
            <em>{doc?.threads?.length || 0}</em>
          </button>
          {sectors.map((sec) => (
            <button
              key={sec.name}
              type="button"
              className={
                'hudSectorPill' +
                (scope === sec.name ? ' active' : '') +
                (sec.errors > 0 ? ' hasErr' : sec.working > 0 ? ' hasWork' : '')
              }
              onClick={() => {
                ambientSynth.playSfx('step')
                onSelectScope?.(scope === sec.name ? '' : sec.name)
              }}
            >
              <i className={sec.errors > 0 ? 'pipErr' : sec.working > 0 ? 'pipWork' : 'pipIdle'} />
              {sec.name}
              <em>{sec.total}</em>
            </button>
          ))}
        </div>
      )}

      {/* 3-Wing Tactical Command Deck */}
      <div className="hudCoreGrid">
        {/* LEFT WING: PRIORITY DECISION TRIAGE + 1-CLICK AUTOPILOT SWEEP */}
        <div className="hudWing hudTriageWing">
          <div className="hudWingHead">
            <div>
              <span className="hudEyebrow">COCKPIT DECISION QUEUE</span>
              <h2>{queue.length} Pending Decisions</h2>
            </div>
            {queue.length > 0 && (
              <button type="button" className="hudPrimaryBtn" onClick={onStartSprint} disabled={busy}>
                <Lightning size={13} weight="fill" /> Sprint
              </button>
            )}
          </div>

          {/* 1-Click Sweep All Clean Autopilot Banner */}
          {triage.clean.length > 0 && (
            <div className="hudSweepBanner">
              <div>
                <b>{triage.clean.length} clean autopilot threads</b>
                <small>Finished cleanly with ≤3 asks &amp; 0 errors — clear in 1 click</small>
              </div>
              <button
                type="button"
                className="hudSweepBtn"
                disabled={busy}
                onClick={() => onSweepClean?.(triage.clean)}
              >
                <CheckCircle size={15} weight="fill" />
                Sweep {triage.clean.length}
              </button>
            </div>
          )}

          {/* 3-Lane Priority Tabs */}
          <div className="hudLaneTabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={effectiveLane === 'critical'}
              className={'hudLaneTab crit' + (effectiveLane === 'critical' ? ' active' : '')}
              onClick={() => setTriageLane('critical')}
            >
              <WarningCircle size={13} weight="fill" />
              Errors <em>{triage.critical.length}</em>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveLane === 'stalled'}
              className={'hudLaneTab stall' + (effectiveLane === 'stalled' ? ' active' : '')}
              onClick={() => setTriageLane('stalled')}
            >
              <ClockCountdown size={13} weight="bold" />
              Stalled <em>{triage.stalled.length}</em>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveLane === 'clean'}
              className={'hudLaneTab clean' + (effectiveLane === 'clean' ? ' active' : '')}
              onClick={() => setTriageLane('clean')}
            >
              <Check size={13} weight="bold" />
              Clean <em>{triage.clean.length}</em>
            </button>
          </div>

          <div className="hudTriageList">
            {laneItems.length === 0 ? (
              <div className="hudEmptyState">
                <CheckCircle size={20} weight="duotone" />
                <span>Zero items in this priority lane.</span>
              </div>
            ) : (
              laneItems.slice(0, 5).map((t) => (
                <div className={'hudTriageRow lane-' + effectiveLane} key={t.id + (t.day || '')}>
                  <button
                    type="button"
                    className="hudTriageMain"
                    onClick={() => onOpenThread?.(t, { fromQueue: true, queueIndex: queue.indexOf(t) })}
                  >
                    <div className="hudTriageMeta">
                      <span className="hudAgentTag">{t.agent}</span>
                      <span className="hudProjTag">{t.project || t.company}</span>
                      <small>{ago(t.last)}</small>
                    </div>
                    <b>{t.title}</b>
                  </button>
                  <div className="hudTriageBtns">
                    {effectiveLane !== 'clean' && (
                      <button
                        type="button"
                        className="hudMiniAction neon"
                        title="Dispatch to Neon xhigh to investigate, fix, or push forward"
                        onClick={() =>
                          onAskNeon?.(
                            effectiveLane === 'critical'
                              ? `Agent error on "${t.title}" (${t.agent}, ${t.project}). Diagnose root cause, check live state, and tell me the exact fix or push it forward.`
                              : `Thread "${t.title}" (${t.agent}, ${t.project}) is stalled (${ago(t.last)}). Should we push it forward, close/deactivate it, or automate a handoff?`,
                            { id: t.id, title: t.title, project: t.project, agent: t.agent, status: t.status, error: t.error },
                          )
                        }
                      >
                        <Brain size={13} weight="duotone" />
                        {effectiveLane === 'critical' ? 'Fix' : 'Push'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="hudMiniAction done"
                      disabled={busy}
                      title="Mark reviewed"
                      aria-label={'Mark ' + t.title + ' reviewed'}
                      onClick={() => onMarkOne?.(t)}
                    >
                      <Check size={13} weight="bold" />
                    </button>
                  </div>
                </div>
              ))
            )}
            {laneItems.length > 5 && (
              <button type="button" className="hudMoreLink" onClick={onStartSprint}>
                +{laneItems.length - 5} more in queue — launch keyboard Sprint <ArrowRight size={12} />
              </button>
            )}
          </div>
        </div>

        {/* CENTERPIECE: AAA OPTICAL AUTONOMY RETICLE & PRECISION READOUTS */}
        <div className="hudWing hudCenterWing">
          <HudOpticReticle
            chrono={comp.chrono}
            autonomy={autonomyVal}
            frictionPct={frictionPct}
            xp={cur.xp}
            level={av.level}
            layerTag={av.layerTag}
            windowLabel={comp.window.label}
            selectedHour={selectedHour}
            onSelectHour={onSelectHour}
          />

          <div className="hudTelemetryGrid">
            <div className="hudStatCell">
              <span>{comp.window.short} XP</span>
              <strong>{format(cur.xp)}</strong>
              <em className={d.xp?.dir === 'down' ? 'bad' : 'good'}>
                {d.xp?.dir === 'flat' ? 'EVEN' : `${d.xp?.pct > 0 ? '+' : ''}${d.xp?.pct || 0}%`}
              </em>
            </div>
            <div className="hudStatCell">
              <span>INTERJECTIONS</span>
              <strong>{format(cur.interactions)}</strong>
              {/* Fewer interjections = GOOD */}
              <em className={d.interactions?.dir === 'up' ? 'bad' : 'good'}>
                {d.interactions?.dir === 'flat' ? 'EVEN' : `${d.interactions?.pct > 0 ? '+' : ''}${d.interactions?.pct || 0}%`}
              </em>
            </div>
            <div className="hudStatCell">
              <span>TASKS CLOSED</span>
              <strong>{format(cur.tasksDone)}</strong>
              <em className={d.tasksDone?.dir === 'down' ? 'bad' : 'good'}>
                {d.tasksDone?.dir === 'flat' ? 'EVEN' : `${d.tasksDone?.pct > 0 ? '+' : ''}${d.tasksDone?.pct || 0}%`}
              </em>
            </div>
            <div className="hudStatCell">
              <span>FRICTION RATE</span>
              <strong>{frictionPct}%</strong>
              <em className={frictionPct <= 15 ? 'good' : 'bad'}>TARGET ≤15%</em>
            </div>
          </div>

          <div className="hudOperatorBar">
            <button type="button" className="hudOperatorId" onClick={onOpenLeague}>
              <Portrait stage={av.stage} player={player} className="hudMiniPortrait" />
              <span>
                <b>
                  {name} <i>{av.layerTag}</i>
                </b>
                <small>
                  LV {av.level} · {av.title} · {format(av.remaining)} XP to LV {av.level + 1}
                </small>
              </span>
            </button>
            <div className="hudOperatorBtns">
              <button type="button" onClick={onOpenXp} title="XP & autonomy formula">
                <Lightning size={13} weight="fill" /> Curve
              </button>
              <button type="button" onClick={onOpenLeague} title="Builder league podium">
                <Trophy size={13} weight="fill" />
                {comp.peerBenchmark ? `#${comp.peerBenchmark.rank}` : 'League'}
              </button>
            </div>
          </div>
        </div>

        {/* RIGHT WING: LIVE FLEET BEACON + INTERJECTION SINKHOLE RADAR */}
        <div className="hudWing hudRadarWing">
          <div className="hudSubPanel">
            <div className="hudWingHead compact">
              <div>
                <span className="hudEyebrow">ACTIVE FLEET TELEMETRY</span>
                <h3>
                  <Pulse size={14} weight="bold" className="hudAccentIco" /> Live Agents ({liveWorking.length})
                </h3>
              </div>
            </div>
            {liveWorking.length === 0 ? (
              <div className="hudEmptyInline">All agents currently idle or awaiting review.</div>
            ) : (
              <div className="hudFleetList">
                {liveWorking.map((t) => (
                  <button
                    type="button"
                    key={t.id}
                    className={'hudFleetRow' + (t.status === 'working' ? ' working' : '')}
                    onClick={() => onOpenThread?.(t)}
                  >
                    <i className={t.status === 'working' ? 'pipWork' : 'pipIdle'} />
                    <span className="hudFleetInfo">
                      <b>{t.title}</b>
                      <small>
                        {t.agent} · {t.project || t.company} · {ago(t.last)}
                      </small>
                    </span>
                    <span className="hudFleetAsks">
                      <ChatsCircle size={12} /> {t.asks?.length || 0}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="hudSubPanel hudSinkholePanel">
            <div className="hudWingHead compact">
              <div>
                <span className="hudEyebrow">INTERJECTION DRAIN RADAR</span>
                <h3>
                  <Robot size={14} weight="duotone" className="hudWarnIco" /> Top Babysitting Loops
                </h3>
              </div>
            </div>
            {sinkholes.length === 0 ? (
              <div className="hudEmptyInline">Zero high-interjection loops detected today — pure autopilot.</div>
            ) : (
              <div className="hudSinkholeList">
                {sinkholes.map(({ t, asks, diag }) => (
                  <div className="hudSinkholeRow" key={t.id}>
                    <div className="hudSinkTop">
                      <button type="button" className="hudSinkTitle" onClick={() => onOpenThread?.(t)}>
                        <b>{t.title}</b>
                        <small>
                          {t.agent} · {t.project || t.company} · {diag.autonomyRatio}× autonomy
                        </small>
                      </button>
                      <span className="hudSinkCount">{asks} asks</span>
                      <button
                        type="button"
                        className="hudMiniAction neon"
                        title="Ask Neon how to automate this high-interjection loop"
                        onClick={() =>
                          onAskNeon?.(
                            `"${t.title}" (${t.agent}, ${t.project}) took ${asks} manual interjections today (${diag.autonomyRatio}× autonomy). Design the exact skill, hook, or standing daemon so this runs hands-off next time.`,
                            { id: t.id, title: t.title, project: t.project, agent: t.agent, asks },
                          )
                        }
                      >
                        <Sparkle size={12} weight="fill" /> Automate
                      </button>
                    </div>
                    <div className="hudSinkBar">
                      <span style={{ width: `${Math.min(100, Math.round((100 * asks) / maxSinkholeAsks))}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Bottom Progressive Disclosure Control ("Adding Means Cutting") */}
      <div className="hudBottomBar">
        <span className="hudBottomMeta">
          {comp.window.id === 'workday'
            ? 'WORKDAY · COUNTS UP FROM 12:00 AM'
            : `${comp.window.label.toUpperCase()} · ROLLING VELOCITY`}
          {' · '}
          {comp.window.compareLabel}
          {comp.isLiveToday && comp.reset?.label ? ` · ${comp.reset.label}` : ''}
        </span>
        <button type="button" className="hudExpandBtn" onClick={onToggleAnalytics} aria-expanded={showAnalytics}>
          <SlidersHorizontal size={13} weight="bold" />
          {showAnalytics ? 'Hide Deep Analytics' : 'Expand Deep Analytics (Goals, Quality, Benchmarks)'}
          {showAnalytics ? <CaretUp size={13} weight="bold" /> : <CaretDown size={13} weight="bold" />}
        </button>
      </div>
    </section>
  )
}
