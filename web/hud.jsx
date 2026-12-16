import { useState, useMemo, useEffect, useRef, memo } from 'react'
import {
  WarningCircle,
  Lightning,
  Check,
  CheckCircle,
  Brain,
  ArrowRight,
  ClockCountdown,
  Sparkle,
  CaretDown,
  CaretUp,
  SpeakerHigh,
  SpeakerSlash,
} from '@phosphor-icons/react'
import { ago, format, zone } from './model.mjs'
import { avatar } from './levels.mjs'
import { analyzeThreadFriction } from './quality.mjs'
import { ambientSynth, AMBIENT_TRACKS } from './synth.mjs'

export const HUD_SCENES = [
  { id: 'neotokyo', label: 'Neo-Tokyo', src: '/threads/scenes/neotokyo.webp', hint: 'Section 9 rainy skyline bridge' },
  { id: 'wired', label: 'Layer 07', src: '/threads/scenes/wired.webp', hint: '3 AM Wired utility lines' },
  { id: 'dive', label: 'Net Dive', src: '/threads/scenes/dive.webp', hint: 'Cyberspace data cathedral' },
  { id: 'stealth', label: 'Stealth', src: '', hint: 'Minimal dark optics' },
]

/** Compact minimal FFT audio toggle inside the HUD visor strip. */
function HudAudioPill() {
  const [audio, setAudio] = useState(() => ambientSynth.getState())
  const canvasRef = useRef(null)

  useEffect(() => ambientSynth.subscribe(setAudio), [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const w = 64
    const h = 14
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = w * dpr
    canvas.height = h * dpr
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const bars = 12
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
        const target = audio.playing ? Math.max(0.16, bins[i]) : 0.14
        smooth[i] += (target - smooth[i]) * 0.28
        const bh = Math.max(2, smooth[i] * h)
        const y = (h - bh) / 2
        ctx.fillStyle = i >= bars - 3 ? 'rgba(184, 140, 255, 0.9)' : 'rgba(54, 245, 214, 0.9)'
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
      title={audio.playing ? `Pause ${activeTrack.name} (M)` : `Play ${activeTrack.name} (M)`}
      aria-label={audio.playing ? 'Pause ambient music' : 'Play ambient music'}
    >
      {audio.playing ? <SpeakerHigh size={13} weight="bold" /> : <SpeakerSlash size={13} weight="bold" />}
      <canvas ref={canvasRef} width={64} height={14} className="hudAudioCanvas" aria-hidden="true" />
    </button>
  )
}

/** Interactive Live Fleet Constellation Topology Map (Hosts -> Company Sectors with live energy arcs). */
const HudFleetConstellation = memo(function HudFleetConstellation({
  sources = [],
  sectors = [],
  scope = '',
  onSelectScope,
}) {
  const hosts = sources.length
    ? sources.slice(0, 3)
    : [
        { host: 'Studio0', at: Math.floor(Date.now() / 1000) },
        { host: 'MacBook', at: Math.floor(Date.now() / 1000) },
      ]
  const topSectors = sectors.slice(0, 6)
  const hostPos = hosts.map((h, i) => ({
    ...h,
    online: Date.now() / 1000 - (h.at || 0) < 120,
    x: hosts.length === 1 ? 150 : 88 + (i * 124) / Math.max(1, hosts.length - 1),
    y: 34,
  }))
  // Clean 2-tier staggered constellation layout (zero label collisions on any company name)
  const row1Count = topSectors.length <= 3 ? topSectors.length : 3
  const row2Count = Math.max(0, topSectors.length - row1Count)
  const secPos = topSectors.map((sec, i) => {
    if (i < row1Count) {
      const xs = row1Count === 1 ? [150] : row1Count === 2 ? [90, 210] : [48, 150, 252]
      return { ...sec, x: xs[i], y: row2Count > 0 ? 110 : 144 }
    }
    const j = i - row1Count
    const xs = row2Count === 1 ? [150] : row2Count === 2 ? [96, 204] : [58, 150, 242]
    return { ...sec, x: xs[j], y: 178 }
  })

  return (
    <div className="hudFleetMapWrap">
      <svg viewBox="0 0 300 222" className="hudFleetMapSvg" role="img" aria-label="Live fleet topology map">
        {/* Subtle depth arcs */}
        <circle cx="150" cy="112" r="96" fill="none" stroke="rgba(54,245,214,0.09)" strokeDasharray="3 6" />
        <circle cx="150" cy="112" r="54" fill="none" stroke="rgba(184,140,255,0.09)" />

        {/* Energy filaments connecting machine hosts to active sectors */}
        {hostPos.map((h, hi) =>
          secPos.map((s, si) => {
            const isSelected = scope === s.name
            const stroke = s.errors > 0 ? 'var(--hazard)' : s.working > 0 ? 'var(--accent)' : 'rgba(132,167,188,0.28)'
            const opacity = isSelected ? 0.92 : s.errors > 0 || s.working > 0 ? 0.42 : 0.15
            const mx = (h.x + s.x) / 2
            const my = (h.y + s.y) / 2 - 14
            return (
              <path
                key={`${hi}-${si}`}
                d={`M${h.x} ${h.y} Q${mx} ${my} ${s.x} ${s.y}`}
                fill="none"
                stroke={stroke}
                strokeWidth={isSelected ? '2' : s.working > 0 ? '1.25' : '0.85'}
                opacity={opacity}
              />
            )
          }),
        )}

        {/* Host Core Nodes */}
        {hostPos.map((h) => (
          <g key={h.host}>
            <circle cx={h.x} cy={h.y} r="12" fill="rgba(5,14,25,0.92)" stroke={h.online ? 'var(--accent)' : 'var(--line-strong)'} strokeWidth="1.5" />
            <circle cx={h.x} cy={h.y} r="3.5" fill={h.online ? 'var(--mint)' : 'var(--muted)'} />
            <text x={h.x} y={h.y - 17} textAnchor="middle" className="fleetNodeLbl host">
              {h.host}
            </text>
          </g>
        ))}

        {/* Clickable Company Sector Nodes */}
        {secPos.map((s) => {
          const isSelected = scope === s.name
          const r = Math.min(15.5, 9 + Math.sqrt(s.total) * 1.45)
          const stroke = s.errors > 0 ? 'var(--hazard)' : s.working > 0 ? 'var(--mint)' : 'var(--cobalt)'
          return (
            <g
              key={s.name}
              className="fleetSectorNode"
              onClick={() => {
                ambientSynth.playSfx('step')
                onSelectScope?.(isSelected ? '' : s.name)
              }}
            >
              {s.working > 0 && <circle cx={s.x} cy={s.y} r={r + 4.5} fill="none" stroke="var(--mint)" strokeWidth="1" opacity="0.34" />}
              <circle
                cx={s.x}
                cy={s.y}
                r={r}
                fill={isSelected ? 'var(--accent-soft)' : 'rgba(6,16,28,0.9)'}
                stroke={isSelected ? 'var(--accent)' : stroke}
                strokeWidth={isSelected ? '2.2' : '1.4'}
              />
              <text x={s.x} y={s.y + 3.5} textAnchor="middle" className="fleetNodeCount">
                {s.total}
              </text>
              <text x={s.x} y={s.y + r + 12} textAnchor="middle" className="fleetNodeLbl">
                {s.name.length > 11 ? s.name.slice(0, 10) + '…' : s.name}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
})

/** Clean AAA Optical Telemetry Reticle with radar sweep + orbiting live agent blips. */
const HudOpticReticle = memo(function HudOpticReticle({
  chrono,
  autonomy,
  frictionPct,
  level,
  layerTag,
  selectedHour,
  onSelectHour,
  liveAgents = [],
  onOpenThread,
}) {
  const [hoverHour, setHoverHour] = useState(null)
  const [hoverBlip, setHoverBlip] = useState(null)
  const haloRef = useRef(null)
  const cur = chrono?.current || Array(24).fill(0)
  const prev = chrono?.previous || Array(24).fill(0)
  const activeHour = Number.isFinite(chrono?.activeHour) ? chrono.activeHour : 12
  const maxVal = Math.max(2, ...cur, ...prev)
  const focusHour = hoverHour !== null ? hoverHour : selectedHour

  // Subtle audio-reactive inner halo pulse when music plays
  useEffect(() => {
    let raf = 0
    const sync = () => {
      const el = haloRef.current
      if (el && !document.hidden) {
        const e = ambientSynth.getEnergy()
        el.style.opacity = e > 0.01 ? (0.24 + e * 0.58).toFixed(2) : '0.16'
        el.style.transform = e > 0.01 ? `scale(${(1 + e * 0.08).toFixed(3)})` : 'scale(1)'
      }
      if (ambientSynth.getState().playing) raf = requestAnimationFrame(sync)
    }
    const unsub = ambientSynth.subscribe((st) => {
      if (st.playing && !raf) raf = requestAnimationFrame(sync)
    })
    if (ambientSynth.getState().playing) raf = requestAnimationFrame(sync)
    return () => {
      unsub()
      if (raf) cancelAnimationFrame(raf)
    }
  }, [])

  const cx = 140
  const cy = 140
  const polar = (deg, r) => {
    const rad = ((deg - 90) * Math.PI) / 180
    return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)]
  }
  const fmtHr = (h) => (h === 0 ? '12a' : h === 12 ? '12p' : h < 12 ? `${h}a` : `${h - 12}p`)
  const handAngle = ((selectedHour !== null ? selectedHour : activeHour) / 24) * 360
  const [hsx, hsy] = polar(handAngle, 56)
  const [hx, hy] = polar(handAngle, 108)

  const arcR = 59
  const circ = 2 * Math.PI * arcR
  const autoFrac = Math.min(1, Math.max(0.06, (Number(autonomy) || 0) / 1.5))
  const fricFrac = Math.min(1, Math.max(0.04, (Number(frictionPct) || 0) / 100))

  // Orbiting live agent blips on outer rim (r = 122)
  const blips = liveAgents.slice(0, 8).map((t, i) => {
    const deg = (i * 360) / Math.max(1, Math.min(8, liveAgents.length)) + 22
    const [bx, by] = polar(deg, 122)
    return { t, bx, by }
  })

  return (
    <div className="hudReticleWrap">
      <svg className="hudReticleSvg" viewBox="0 0 280 280" role="img" aria-label="24-hour autonomy reticle">
        <defs>
          <radialGradient id="hudCoreGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.22" />
            <stop offset="68%" stopColor="var(--cobalt)" stopOpacity="0.06" />
            <stop offset="100%" stopColor="var(--bg)" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="hudSweepGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
        </defs>

        <circle ref={haloRef} cx={cx} cy={cy} r="126" fill="url(#hudCoreGlow)" className="hudAudioHalo" />

        {/* Subtle rotating radar sweep sector */}
        <path
          d={`M${cx} ${cy} L${cx} 28 A112 112 0 0 1 ${polar(38, 112)[0]} ${polar(38, 112)[1]} Z`}
          fill="url(#hudSweepGrad)"
          className="hudRadarBeam"
        />

        <circle cx={cx} cy={cy} r="122" className="hudRingOuter" />
        <circle cx={cx} cy={cy} r="113" className="hudRingDashed" />
        <circle cx={cx} cy={cy} r="76" className="hudRingMid" />
        <circle cx={cx} cy={cy} r="52" className="hudRingCore" />

        <line x1={cx} y1="8" x2={cx} y2="20" className="hudCrossTick" />
        <line x1={cx} y1="260" x2={cx} y2="272" className="hudCrossTick" />
        <line x1="8" y1={cy} x2="20" y2={cy} className="hudCrossTick" />
        <line x1="260" y1={cy} x2="272" y2={cy} className="hudCrossTick" />

        <circle
          cx={cx}
          cy={cy}
          r={arcR}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="3.2"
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
          strokeWidth="2.8"
          strokeLinecap="round"
          strokeDasharray={`${circ * 0.34 * fricFrac} ${circ}`}
          transform={`rotate(-35 ${cx} ${cy})`}
          opacity="0.82"
        />

        {Array.from({ length: 24 }, (_, h) => {
          const deg = (h / 24) * 360
          const curRatio = Math.min(1, cur[h] / maxVal)
          const prevRatio = Math.min(1, prev[h] / maxVal)
          const [p1x, p1y] = polar(deg, 66)
          const [p2x, p2y] = polar(deg, 66 + prevRatio * 9)
          const [c1x, c1y] = polar(deg, 80)
          const [c2x, c2y] = polar(deg, 80 + (cur[h] > 0 ? Math.max(6, curRatio * 28) : 3))
          const [hitX, hitY] = polar(deg, 114)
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
                <line x1={p1x} y1={p1y} x2={p2x} y2={p2y} className="dialPrevBar" strokeWidth="2.8" strokeLinecap="round" />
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
                strokeWidth={isSel ? '6.5' : cur[h] > 0 ? '4.6' : '2'}
                strokeLinecap="round"
              />
            </g>
          )
        })}

        {/* Live Orbiting Agent Blips on outer rim (click to open live thread) */}
        {blips.map(({ t, bx, by }) => (
          <g
            key={t.id}
            className="hudAgentBlip"
            onMouseEnter={() => setHoverBlip(t)}
            onMouseLeave={() => setHoverBlip(null)}
            onClick={() => {
              ambientSynth.playSfx('step')
              onOpenThread?.(t)
            }}
          >
            <circle cx={bx} cy={by} r="9" fill="transparent" />
            <circle cx={bx} cy={by} r="5.5" fill="var(--mint)" opacity="0.22" />
            <circle cx={bx} cy={by} r="3" fill={t.status === 'working' ? 'var(--mint)' : 'var(--accent)'} />
          </g>
        ))}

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

        <line x1={hsx} y1={hsy} x2={hx} y2={hy} className="dialNeedle" strokeWidth="1.6" />
        <circle cx={hx} cy={hy} r="3.6" className="dialNeedleTip" />
      </svg>

      <div className="hudReticleCenter">
        {hoverBlip ? (
          <>
            <span className="hudReticleTag">{hoverBlip.agent}</span>
            <b className="hudBlipTitle">{hoverBlip.project || hoverBlip.company}</b>
            <small>{ago(hoverBlip.last)}</small>
          </>
        ) : focusHour !== null ? (
          <>
            <span className="hudReticleTag">{fmtHr(focusHour)}</span>
            <strong>{cur[focusHour]}</strong>
            <small>vs {prev[focusHour] || 0}</small>
          </>
        ) : (
          <>
            <span className="hudReticleTag">{layerTag || 'AUTONOMY'}</span>
            <strong>{autonomy}×</strong>
            <small>LV {level}</small>
          </>
        )}
      </div>

      {selectedHour !== null && onSelectHour && (
        <button type="button" className="dialClearBtn hudLockClear" onClick={() => onSelectHour(null)}>
          {fmtHr(selectedHour)} ×
        </button>
      )}
    </div>
  )
})

const AGENT_DOT = {
  Codex: '#24c08d',
  Antigravity: '#5e8bff',
  Claude: '#e07b42',
  Cursor: '#a28bff',
}

/**
 * Clean, curated Section 9 Tactical HUD — minimal words, open visor glass, Dual-Mode Radar/Fleet Map.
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
  onOpenComms,
  onStartSprint,
  onOpenXp,
  busy = false,
  showAnalytics = false,
  onToggleAnalytics,
}) {
  const [triageLane, setTriageLane] = useState('critical')
  const [centerMode, setCenterMode] = useState('radar') // radar | fleet
  const [clock, setClock] = useState(() => {
    try {
      return new Intl.DateTimeFormat('en-US', {
        hour: '2-digit',
        minute: '2-digit',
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
            hour12: false,
            timeZone: zone,
          }).format(new Date()),
        )
      } catch {}
    }, 15000)
    return () => clearInterval(id)
  }, [])

  const allThreads = useMemo(() => [...(doc?.threads || []), ...(doc?.carry || [])], [doc])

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

  const liveWorking = useMemo(
    () =>
      (doc?.threads || [])
        .filter((t) => t.status === 'working' || t.status === 'active')
        .sort((a, b) => (b.status === 'working' ? 1 : 0) - (a.status === 'working' ? 1 : 0) || (b.last || 0) - (a.last || 0)),
    [doc],
  )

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
      .slice(0, 3)
  }, [allThreads])

  const sectors = useMemo(() => {
    const map = new Map()
    for (const t of doc?.threads || []) {
      const key = t.company || 'Other'
      if (key === 'Sorting') continue
      const cur = map.get(key) || { name: key, total: 0, working: 0, errors: 0 }
      cur.total += 1
      if (t.status === 'working' || t.status === 'active') cur.working += 1
      if (t.error) cur.errors += 1
      map.set(key, cur)
    }
    return [...map.values()]
      .sort((a, b) => b.errors - a.errors || b.working - a.working || b.total - a.total)
      .slice(0, 7)
  }, [doc])

  const av = avatar(doc?.player)
  const cur = comp.current
  const d = comp.deltas
  const autoGoal = comp.trendGoals?.goals?.find((g) => g.id === 'autonomy')
  const fricGoal = comp.trendGoals?.goals?.find((g) => g.id === 'friction')
  const autonomyVal = autoGoal?.current ?? 0
  const frictionPct = fricGoal?.current ?? 0
  const maxSinkholeAsks = Math.max(10, sinkholes[0]?.asks || 10)

  const fmtDelta = (delta) => {
    if (!delta || delta.dir === 'flat') return '0%'
    return `${delta.pct > 0 ? '+' : ''}${delta.pct}%`
  }

  return (
    <section className="tacticalHud" aria-label="Section 9 Tactical HUD">
      <span className="hudCorner tl" aria-hidden="true" />
      <span className="hudCorner tr" aria-hidden="true" />
      <span className="hudCorner bl" aria-hidden="true" />
      <span className="hudCorner br" aria-hidden="true" />

      {/* Minimal Top Visor Strip */}
      <div className="hudTopStrip">
        <div className="hudSysId">
          <span className="hudLiveDot" />
          <b>SECTION 9</b>
          <span className="hudSep">/</span>
          <span>{liveWorking.length} LIVE</span>
          {clock && (
            <>
              <span className="hudSep">/</span>
              <span className="hudClock">{clock}</span>
            </>
          )}
        </div>

        <div className="hudTopRight">
          <button
            type="button"
            className="hudNeonPill"
            onClick={onOpenComms}
            title="Open floating Neon xhigh comms drawer (N)"
          >
            <Brain size={13} weight="duotone" />
            <span>Neon</span>
            <kbd>N</kbd>
          </button>
          <HudAudioPill />
          <div className="hudSceneSwitch" role="group" aria-label="HUD backdrop">
            {HUD_SCENES.map((sc) => (
              <button
                key={sc.id}
                type="button"
                className={'hudSceneBtn' + (sceneId === sc.id ? ' active' : '')}
                aria-pressed={sceneId === sc.id}
                title={sc.hint + ' (B to cycle)'}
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
      </div>

      {/* Clean Sector Filter Strip */}
      {sectors.length > 0 && (
        <div className="hudSectorStrip" role="group" aria-label="Filter by sector">
          <button
            type="button"
            className={'hudSectorPill' + (!scope ? ' active' : '')}
            onClick={() => onSelectScope?.('')}
          >
            All <em>{doc?.threads?.length || 0}</em>
          </button>
          {sectors.map((sec) => (
            <button
              key={sec.name}
              type="button"
              className={'hudSectorPill' + (scope === sec.name ? ' active' : '') + (sec.errors > 0 ? ' hasErr' : '')}
              onClick={() => {
                ambientSynth.playSfx('step')
                onSelectScope?.(scope === sec.name ? '' : sec.name)
              }}
            >
              <i className={sec.errors > 0 ? 'pipErr' : sec.working > 0 ? 'pipWork' : 'pipIdle'} />
              {sec.name} <em>{sec.total}</em>
            </button>
          ))}
        </div>
      )}

      {/* 3-Column Open Visor Core */}
      <div className="hudCoreGrid">
        {/* LEFT: DECISIONS */}
        <div className="hudWing hudTriageWing">
          <div className="hudWingHead">
            <div className="hudHeadInline">
              <h2>Decisions</h2>
              <span className="hudCountBadge">{queue.length}</span>
            </div>
            <div className="hudHeadActions">
              {triage.clean.length > 0 && (
                <button
                  type="button"
                  className="hudSweepBtn"
                  disabled={busy}
                  title="Mark all clean, zero-error autopilot threads reviewed in 1 click (with instant Undo)"
                  onClick={() => onSweepClean?.(triage.clean)}
                >
                  <CheckCircle size={13} weight="fill" />
                  Sweep {triage.clean.length}
                </button>
              )}
              {queue.length > 0 && (
                <button
                  type="button"
                  className="hudPrimaryBtn"
                  onClick={onStartSprint}
                  disabled={busy}
                  title="Keyboard triage (S): A Approve, 1-3 Quality, Arrows Step"
                >
                  <Lightning size={12} weight="fill" /> Sprint
                </button>
              )}
            </div>
          </div>

          <div className="hudLaneTabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={effectiveLane === 'critical'}
              className={'hudLaneTab crit' + (effectiveLane === 'critical' ? ' active' : '')}
              onClick={() => setTriageLane('critical')}
            >
              <WarningCircle size={12} weight="fill" />
              Errors <em>{triage.critical.length}</em>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveLane === 'stalled'}
              className={'hudLaneTab stall' + (effectiveLane === 'stalled' ? ' active' : '')}
              onClick={() => setTriageLane('stalled')}
            >
              <ClockCountdown size={12} weight="bold" />
              Stalled <em>{triage.stalled.length}</em>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveLane === 'clean'}
              className={'hudLaneTab clean' + (effectiveLane === 'clean' ? ' active' : '')}
              onClick={() => setTriageLane('clean')}
            >
              <Check size={12} weight="bold" />
              Clean <em>{triage.clean.length}</em>
            </button>
          </div>

          <div className="hudCleanList">
            {laneItems.length === 0 ? (
              <div className="hudEmptyInline">All clear in this lane.</div>
            ) : (
              laneItems.slice(0, 4).map((t) => (
                <div className={'hudRow lane-' + effectiveLane} key={t.id + (t.day || '')}>
                  <i className="hudAgentDot" style={{ background: AGENT_DOT[t.agent] || 'var(--accent)' }} title={t.agent} />
                  <button
                    type="button"
                    className="hudRowMain"
                    onClick={() => onOpenThread?.(t, { fromQueue: true, queueIndex: queue.indexOf(t) })}
                  >
                    <b>{t.title}</b>
                    <small>
                      {t.project || t.company} · {ago(t.last)}
                    </small>
                  </button>
                  <div className="hudRowActions">
                    {effectiveLane !== 'clean' && (
                      <button
                        type="button"
                        className="hudIconBtn neon"
                        title={effectiveLane === 'critical' ? 'Dispatch fix to Neon' : 'Push forward via Neon'}
                        aria-label={'Ask Neon about ' + t.title}
                        onClick={() =>
                          onAskNeon?.(
                            effectiveLane === 'critical'
                              ? `Agent error on "${t.title}" (${t.agent}, ${t.project}). Diagnose root cause and push the fix forward.`
                              : `Thread "${t.title}" (${t.agent}, ${t.project}) is stalled (${ago(t.last)}). Push forward, deactivate, or automate the handoff.`,
                            { id: t.id, title: t.title, project: t.project, agent: t.agent, status: t.status, error: t.error },
                          )
                        }
                      >
                        <Brain size={14} weight="duotone" />
                      </button>
                    )}
                    <button
                      type="button"
                      className="hudIconBtn done"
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
          </div>
          {laneItems.length > 4 && (
            <button type="button" className="hudQuietLink" onClick={onStartSprint}>
              +{laneItems.length - 4} more <ArrowRight size={11} />
            </button>
          )}
        </div>

        {/* CENTER: DUAL-MODE AAA OPTICAL RETICLE / LIVE FLEET CONSTELLATION */}
        <div className="hudWing hudCenterWing">
          <div className="hudModeSwitch" role="tablist" aria-label="Center telemetry view">
            <button
              type="button"
              role="tab"
              aria-selected={centerMode === 'radar'}
              className={centerMode === 'radar' ? 'active' : ''}
              onClick={() => {
                ambientSynth.playSfx('step')
                setCenterMode('radar')
              }}
            >
              24H RADAR
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={centerMode === 'fleet'}
              className={centerMode === 'fleet' ? 'active' : ''}
              onClick={() => {
                ambientSynth.playSfx('step')
                setCenterMode('fleet')
              }}
            >
              FLEET MAP
            </button>
          </div>

          {centerMode === 'fleet' ? (
            <HudFleetConstellation
              sources={doc?.sources || []}
              sectors={sectors}
              scope={scope}
              onSelectScope={onSelectScope}
            />
          ) : (
            <HudOpticReticle
              chrono={comp.chrono}
              autonomy={autonomyVal}
              frictionPct={frictionPct}
              level={av.level}
              layerTag={av.layerTag}
              selectedHour={selectedHour}
              onSelectHour={onSelectHour}
              liveAgents={liveWorking}
              onOpenThread={onOpenThread}
            />
          )}

          <div className="hudStatStrip">
            <button type="button" className="hudMetric" onClick={onOpenXp} title="View XP & autonomy curve">
              <span>XP</span>
              <strong>{format(cur.xp)}</strong>
              <em className={d.xp?.dir === 'down' ? 'bad' : 'good'}>{fmtDelta(d.xp)}</em>
            </button>
            <div className="hudMetric" title="Fewer human interjections is better">
              <span>ASKS</span>
              <strong>{format(cur.interactions)}</strong>
              <em className={d.interactions?.dir === 'up' ? 'bad' : 'good'}>{fmtDelta(d.interactions)}</em>
            </div>
            <div className="hudMetric" title={comp.window.id === 'workday' ? 'Monotonic tasks completed since 12:00 AM' : 'Tasks completed in rolling window'}>
              <span>TASKS</span>
              <strong>{format(cur.tasksDone)}</strong>
              <em className={d.tasksDone?.dir === 'down' ? 'bad' : 'good'}>{fmtDelta(d.tasksDone)}</em>
            </div>
            <div className="hudMetric" title="Target ≤ 15% threads with friction">
              <span>FRICTION</span>
              <strong>{frictionPct}%</strong>
              <em className={frictionPct <= 15 ? 'good' : 'bad'}>≤15%</em>
            </div>
          </div>
        </div>

        {/* RIGHT: LIVE AGENTS + HIGH-INTERJECTION LOOPS */}
        <div className="hudWing hudRadarWing">
          <div className="hudSubSection">
            <div className="hudWingHead">
              <div className="hudHeadInline">
                <h2>Live</h2>
                <span className="hudCountBadge">{liveWorking.length}</span>
              </div>
            </div>
            {liveWorking.length === 0 ? (
              <div className="hudEmptyInline">Idle.</div>
            ) : (
              <div className="hudCleanList">
                {liveWorking.slice(0, 4).map((t) => (
                  <button type="button" key={t.id} className="hudRow clickable" onClick={() => onOpenThread?.(t)}>
                    <i className={t.status === 'working' ? 'pipWork' : 'pipIdle'} />
                    <span className="hudRowMain">
                      <b>{t.title}</b>
                      <small>{t.project || t.company}</small>
                    </span>
                    <span className="hudRowStat">{t.asks?.length || 0}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="hudSubSection hudSubDivider">
            <div className="hudWingHead">
              <div className="hudHeadInline">
                <h2>High Asks</h2>
              </div>
            </div>
            {sinkholes.length === 0 ? (
              <div className="hudEmptyInline">Running clean autopilot.</div>
            ) : (
              <div className="hudCleanList">
                {sinkholes.map(({ t, asks, diag }) => (
                  <div className="hudSinkItem" key={t.id}>
                    <div className="hudSinkHead">
                      <button type="button" className="hudRowMain" onClick={() => onOpenThread?.(t)}>
                        <b>{t.title}</b>
                      </button>
                      <span className="hudSinkNum">{asks}</span>
                      <button
                        type="button"
                        className="hudIconBtn neon"
                        title="Ask Neon how to automate this loop"
                        aria-label={'Automate ' + t.title}
                        onClick={() =>
                          onAskNeon?.(
                            `"${t.title}" (${t.agent}, ${t.project}) took ${asks} interjections (${diag.autonomyRatio}× autonomy). Design a skill, hook, or daemon so it runs solo.`,
                            { id: t.id, title: t.title, project: t.project, agent: t.agent, asks },
                          )
                        }
                      >
                        <Sparkle size={13} weight="fill" />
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

      {/* Minimal Hairline Footer */}
      <div className="hudBottomBar">
        <span className="hudBottomMeta">
          {comp.window.id === 'workday' ? 'Since 12:00 AM' : `${comp.window.label} rolling`}
          {comp.isLiveToday && comp.reset?.label ? ` · ${comp.reset.label}` : ''}
        </span>
        <button type="button" className="hudExpandBtn" onClick={onToggleAnalytics} aria-expanded={showAnalytics}>
          {showAnalytics ? 'Hide analytics' : 'Analytics'}
          {showAnalytics ? <CaretUp size={12} weight="bold" /> : <CaretDown size={12} weight="bold" />}
        </button>
      </div>
    </section>
  )
}
