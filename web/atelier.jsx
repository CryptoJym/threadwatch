import { useState, useEffect, useMemo } from 'react'
import {
  ClockCountdown,
  Sliders,
  ArrowUp,
  ArrowDown,
  Eye,
  EyeSlash,
  ArrowCounterClockwise,
  TrendUp,
  TrendDown,
  Minus,
  Lightning,
  GitBranch,
  ChatsCircle,
  CheckSquare,
  Trophy,
  ArrowRight,
  Sparkle,
  Pulse,
  Stack,
  Compass,
  FlagCheckered,
  Target,
  PaintBrushBroad,
  Check,
  Fire,
  SpeakerHigh,
  SpeakerSlash,
  Question,
  WarningCircle,
  Robot,
  Brain,
} from '@phosphor-icons/react'
import { PERIOD_OPTIONS } from './windows.mjs'
import { format } from './model.mjs'
import { avatar } from './levels.mjs'
import { Portrait, playerName } from './gamify.jsx'
import { QUALITY_STAMPS, FRICTION_DEFINITIONS, computeWorkQuality } from './quality.mjs'
import { ambientSynth, AMBIENT_TRACKS } from './synth.mjs'

export const STUDIO_THEMES = [
  {
    id: 'wired',
    name: 'Ghost // Lain',
    tagline: 'Section 9 optic-jade, Lain power-line violet & Neo-Tokyo rain',
    mode: 'dark',
    swatches: ['#050a10', '#0a1420', '#36f5d6', '#b88cff'],
  },
  {
    id: 'pitwall',
    name: 'Chrono Obsidian',
    tagline: 'Swiss titanium horology & tungsten gold',
    mode: 'dark',
    swatches: ['#0e1217', '#181f27', '#f5a623', '#34e5a4'],
  },
  {
    id: 'riso',
    name: 'Atelier Riso',
    tagline: 'Warm cream risograph print & vermilion ink',
    mode: 'light',
    swatches: ['#f3ecde', '#fbf7ee', '#c43018', '#0a6b49'],
  },
  {
    id: 'moss',
    name: 'Kyoto Moss',
    tagline: 'Deep cypress wood, warm parchment & brass',
    mode: 'dark',
    swatches: ['#0b1411', '#13221c', '#d9b552', '#4ae6a8'],
  },
  {
    id: 'blueprint',
    name: 'Aero Blueprint',
    tagline: 'Aerospace CAD millimeter grid & cyan',
    mode: 'dark',
    swatches: ['#0a1424', '#102038', '#4ce0ff', '#ff7847'],
  },
  {
    id: 'kiln',
    name: 'Copper Kiln',
    tagline: 'Charred volcanic basalt & molten copper',
    mode: 'dark',
    swatches: ['#141010', '#1e1716', '#ff7442', '#52d6a5'],
  },
]

export const ACCENT_PRESETS = [
  { id: 'auto', label: 'Theme Default', dot: 'linear-gradient(135deg, #f5a623 50%, #34e5a4 50%)' },
  { id: 'gold', label: 'Tungsten Gold', dot: '#f5a623' },
  { id: 'mint', label: 'Signal Mint', dot: '#2ee6a6' },
  { id: 'vermilion', label: 'Vermilion', dot: '#e84a2a' },
  { id: 'cyan', label: 'Aero Cyan', dot: '#3fd8ff' },
  { id: 'copper', label: 'Molten Copper', dot: '#ff7a45' },
  { id: 'cobalt', label: 'Royal Cobalt', dot: '#4f8dff' },
  { id: 'amber', label: 'Solar Amber', dot: '#eab308' },
]

export const FRAME_STYLES = [
  { id: 'chamfer', label: 'Chamfered', hint: 'Angled instrument cuts' },
  { id: 'crisp', label: 'Architectural', hint: 'Tight Swiss corners' },
  { id: 'sculpted', label: 'Sculpted', hint: 'Soft bezel geometry' },
]

export const DENSITY_MODES = [
  { id: 'editorial', label: 'Editorial', hint: 'Generous atelier rhythm' },
  { id: 'cockpit', label: 'Cockpit', hint: 'Tight high-density telemetry' },
]

export const MODULE_CATALOG = [
  { id: 'hero', label: '24h Chrono Dial & Comparative Pulse' },
  { id: 'quality', label: 'Work Quality Observatory & 1-Tap Calibration' },
  { id: 'compare', label: 'Self vs Prior Period & Peer Bench' },
  { id: 'workflows', label: 'My Workflows Efficiency Matrix' },
  { id: 'quests', label: 'Momentum Throttle & Daily Quests' },
  { id: 'focusStrip', label: 'Standing Neon Manager Strip' },
  { id: 'stream', label: 'Threads Timeline & Active Projects' },
]

export const DEFAULT_STUDIO_PREFS = {
  theme: 'wired',
  accent: 'auto',
  frame: 'chamfer',
  density: 'editorial',
  defaultWindow: 'workday',
  dailyXpGoal: 1800,
  highLeverageGoal: 70,
  improvementsGoal: 3,
  moduleOrder: MODULE_CATALOG.map((m) => m.id),
  hiddenModules: [],
}

const VALID_THEME_IDS = new Set(STUDIO_THEMES.map((t) => t.id))
const VALID_ACCENT_IDS = new Set(ACCENT_PRESETS.map((a) => a.id))
const VALID_FRAME_IDS = new Set(FRAME_STYLES.map((f) => f.id))
const VALID_DENSITY_IDS = new Set(DENSITY_MODES.map((d) => d.id))
const VALID_WINDOW_IDS = new Set(PERIOD_OPTIONS.map((p) => p.id))
const VALID_MODULE_IDS = MODULE_CATALOG.map((m) => m.id)

function sanitizePrefs(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const order = Array.isArray(src.moduleOrder)
    ? [
        ...src.moduleOrder.filter((id) => VALID_MODULE_IDS.includes(id)),
        ...VALID_MODULE_IDS.filter((id) => !src.moduleOrder.includes(id)),
      ]
    : [...DEFAULT_STUDIO_PREFS.moduleOrder]
  const hidden = Array.isArray(src.hiddenModules)
    ? [...new Set(src.hiddenModules.filter((id) => VALID_MODULE_IDS.includes(id)))]
    : []
  const clampNum = (v, min, max, fallback) => {
    const n = Number(v)
    return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback
  }
  return {
    theme: VALID_THEME_IDS.has(src.theme) ? src.theme : DEFAULT_STUDIO_PREFS.theme,
    accent: VALID_ACCENT_IDS.has(src.accent) ? src.accent : DEFAULT_STUDIO_PREFS.accent,
    frame: VALID_FRAME_IDS.has(src.frame) ? src.frame : DEFAULT_STUDIO_PREFS.frame,
    density: VALID_DENSITY_IDS.has(src.density) ? src.density : DEFAULT_STUDIO_PREFS.density,
    defaultWindow: VALID_WINDOW_IDS.has(src.defaultWindow) ? src.defaultWindow : DEFAULT_STUDIO_PREFS.defaultWindow,
    dailyXpGoal: clampNum(src.dailyXpGoal, 100, 10000, DEFAULT_STUDIO_PREFS.dailyXpGoal),
    highLeverageGoal: clampNum(src.highLeverageGoal, 30, 95, DEFAULT_STUDIO_PREFS.highLeverageGoal),
    improvementsGoal: clampNum(src.improvementsGoal, 1, 20, DEFAULT_STUDIO_PREFS.improvementsGoal),
    moduleOrder: order,
    hiddenModules: hidden,
  }
}

function readStoredPrefs() {
  try {
    const raw = localStorage.getItem('tw.studio.v3')
    if (raw) return sanitizePrefs(JSON.parse(raw))
    const legacySkin = localStorage.getItem('tw.cabinetSkin.v3')
    if (legacySkin && VALID_THEME_IDS.has(legacySkin)) {
      return sanitizePrefs({ theme: legacySkin })
    }
  } catch {}
  return { ...DEFAULT_STUDIO_PREFS }
}

export function useStudioPrefs() {
  const [prefs, setPrefsState] = useState(readStoredPrefs)

  useEffect(() => {
    const root = document.documentElement
    root.dataset.skin = prefs.theme
    root.dataset.accent = prefs.accent
    root.dataset.frame = prefs.frame
    root.dataset.density = prefs.density
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) {
      const map = {
        wired: '#050a10',
        pitwall: '#0e1217',
        blueprint: '#0a1424',
        riso: '#f3ecde',
        moss: '#0b1411',
        kiln: '#141010',
      }
      meta.setAttribute('content', map[prefs.theme] || '#050a10')
    }
  }, [prefs.theme, prefs.accent, prefs.frame, prefs.density])

  useEffect(() => {
    const syncStudio = (e) => {
      if (e?.detail?.prefs) setPrefsState(sanitizePrefs(e.detail.prefs))
      else setPrefsState(readStoredPrefs())
    }
    const syncLegacySkin = (e) => {
      const next = e?.detail?.skin
      if (next && VALID_THEME_IDS.has(next)) {
        setPrefsState((old) => (old.theme === next ? old : { ...old, theme: next }))
      }
    }
    window.addEventListener('tw-studio', syncStudio)
    window.addEventListener('tw-skin', syncLegacySkin)
    window.addEventListener('storage', syncStudio)
    return () => {
      window.removeEventListener('tw-studio', syncStudio)
      window.removeEventListener('tw-skin', syncLegacySkin)
      window.removeEventListener('storage', syncStudio)
    }
  }, [])

  const updatePrefs = (patch) => {
    setPrefsState((old) => {
      const next = sanitizePrefs(typeof patch === 'function' ? patch(old) : { ...old, ...patch })
      try {
        localStorage.setItem('tw.studio.v3', JSON.stringify(next))
        localStorage.setItem('tw.cabinetSkin.v3', next.theme)
      } catch {}
      window.dispatchEvent(new CustomEvent('tw-studio', { detail: { prefs: next } }))
      window.dispatchEvent(new CustomEvent('tw-skin', { detail: { skin: next.theme } }))
      return next
    })
  }

  const resetPrefs = () => updatePrefs({ ...DEFAULT_STUDIO_PREFS })

  return [prefs, updatePrefs, resetPrefs]
}

const AGENT_COLORS = {
  Codex: '#24c08d',
  Antigravity: '#5e8bff',
  Claude: '#e07b42',
  Cursor: '#a28bff',
  Grok: '#8da2b8',
}

function DeltaPill({ delta, suffix = '%', invert = false }) {
  if (!delta) return null
  const dir = delta.dir || 'flat'
  const good = invert ? dir === 'down' : dir === 'up'
  const bad = invert ? dir === 'up' : dir === 'down'
  const cls = 'deltaPill ' + (good ? 'good' : bad ? 'bad' : 'flat')
  const Icon = dir === 'up' ? TrendUp : dir === 'down' ? TrendDown : Minus
  return (
    <span className={cls}>
      <Icon size={11} weight="bold" />
      {dir === 'flat' ? 'EVEN' : `${delta.pct > 0 ? '+' : ''}${delta.pct}${suffix}`}
    </span>
  )
}

/** Rolling Time-Window Selector Ribbon (Workday | 24h | 3d | 7d | 30d + Daily Reset Countdown). */
export function PeriodBar({ windowId, onChange, comp }) {
  return (
    <section className="periodBar" aria-label="Comparative rolling time window">
      <div className="periodPills" role="tablist" aria-label="Tracking window">
        {PERIOD_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            role="tab"
            aria-selected={windowId === opt.id}
            className={'periodBtn' + (windowId === opt.id ? ' active' : '')}
            onClick={() => onChange(opt.id)}
          >
            <span className="periodFull">{opt.label}</span>
            <span className="periodShort">{opt.short}</span>
          </button>
        ))}
      </div>
      <div className="periodMeta">
        {comp?.window?.compareLabel && <span className="compareChip">{comp.window.compareLabel}</span>}
        {comp?.isLiveToday && comp?.reset?.label && (
          <span className="resetChip" title="Workday resets at local midnight">
            <ClockCountdown size={14} weight="bold" />
            {comp.reset.label}
          </span>
        )}
      </div>
    </section>
  )
}

/** Bespoke Watchmaker-Inspired 24-Hour Horological Chrono-Dial SVG. */
export function ChronoDial24h({ chrono, currentXp, level, title, windowLabel }) {
  const [hoverHour, setHoverHour] = useState(null)
  const cur = chrono?.current || Array(24).fill(0)
  const prev = chrono?.previous || Array(24).fill(0)
  const xpHr = chrono?.xpCurrent || Array(24).fill(0)
  const activeHour = Number.isFinite(chrono?.activeHour) ? chrono.activeHour : 12
  const maxVal = Math.max(2, ...cur, ...prev)

  const cx = 110
  const cy = 110
  const polar = (deg, r) => {
    const rad = ((deg - 90) * Math.PI) / 180
    return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)]
  }
  const fmtHr = (h) => (h === 0 ? '12 AM' : h === 12 ? '12 PM' : h < 12 ? `${h} AM` : `${h - 12} PM`)
  const handAngle = (activeHour / 24) * 360
  const [hx, hy] = polar(handAngle, 86)

  return (
    <div className="chronoDialWrap">
      <svg className="chronoDialSvg" viewBox="0 0 220 220" role="img" aria-label="24-hour activity chrono dial">
        {/* Outer horological chapter ring */}
        <circle cx={cx} cy={cy} r="96" className="dialOuterRing" />
        <circle cx={cx} cy={cy} r="62" className="dialInnerRing" />
        <circle cx={cx} cy={cy} r="44" className="dialCoreBg" />

        {/* 24 hourly wedges: inner ring = previous 24h shadow, outer ring = current 24h intensity */}
        {Array.from({ length: 24 }, (_, h) => {
          const deg = (h / 24) * 360
          const curRatio = Math.min(1, cur[h] / maxVal)
          const prevRatio = Math.min(1, prev[h] / maxVal)
          const [p1x, p1y] = polar(deg, 49)
          const [p2x, p2y] = polar(deg, 49 + prevRatio * 11)
          const [c1x, c1y] = polar(deg, 65)
          const [c2x, c2y] = polar(deg, 65 + (cur[h] > 0 ? Math.max(5, curRatio * 24) : 3))
          const isNow = h === activeHour
          const isHov = h === hoverHour
          return (
            <g
              key={h}
              className="dialHourGroup"
              onMouseEnter={() => setHoverHour(h)}
              onMouseLeave={() => setHoverHour(null)}
            >
              {/* Invisible hit target */}
              <line x1={p1x} y1={p1y} x2={polar(deg, 94)[0]} y2={polar(deg, 94)[1]} stroke="transparent" strokeWidth="10" />
              {prev[h] > 0 && (
                <line x1={p1x} y1={p1y} x2={p2x} y2={p2y} className="dialPrevBar" strokeWidth="3.2" strokeLinecap="round" />
              )}
              <line
                x1={c1x}
                y1={c1y}
                x2={c2x}
                y2={c2y}
                className={'dialCurBar' + (cur[h] > 0 ? ' lit' : '') + (isNow ? ' now' : '') + (isHov ? ' hov' : '')}
                strokeWidth={cur[h] > 0 ? '5' : '2'}
                strokeLinecap="round"
              />
            </g>
          )
        })}

        {/* Cardinal horology numerals */}
        {[
          [0, '00'],
          [6, '06'],
          [12, '12'],
          [18, '18'],
        ].map(([h, txt]) => {
          const [tx, ty] = polar((h / 24) * 360, 105)
          return (
            <text key={txt} x={tx} y={ty + 3.5} textAnchor="middle" className="dialNumeral">
              {txt}
            </text>
          )
        })}

        {/* Live sweep hand */}
        <line x1={cx} y1={cy} x2={hx} y2={hy} className="dialNeedle" strokeWidth="1.6" />
        <circle cx={hx} cy={hy} r="3.2" className="dialNeedleTip" />
      </svg>

      <div className="chronoCenterReadout">
        {hoverHour !== null ? (
          <>
            <span className="chronoSub">{fmtHr(hoverHour)}</span>
            <strong>{cur[hoverHour]}</strong>
            <small>
              msgs · {prev[hoverHour] ? `${prev[hoverHour]} prior` : '0 prior'}
              {xpHr[hoverHour] ? ` · +${xpHr[hoverHour]} XP` : ''}
            </small>
          </>
        ) : (
          <>
            <span className="chronoSub">{windowLabel || 'WORKDAY'}</span>
            <strong>{format(currentXp)}</strong>
            <small>XP · LV {level}</small>
          </>
        )}
      </div>

      <div className="chronoLegend">
        <span>
          <i className="legCur" /> Active 24h
        </span>
        <span>
          <i className="legPrev" /> Prior 24h
        </span>
      </div>
    </div>
  )
}

/** Dual-Layer Comparative Wave Chart (Current luminous curve vs Previous dashed baseline). */
function ComparativeWave({ wave, compareLabel }) {
  const [hoverIdx, setHoverIdx] = useState(null)
  const cur = wave?.current || []
  const prev = wave?.previous || []
  const labels = wave?.labels || []
  const unit = wave?.unit || 'XP'
  const n = Math.max(cur.length, 2)
  const max = Math.max(3, ...cur, ...prev)
  const w = 1000
  const h = 112

  const x = (i) => (n <= 1 ? 0 : (w * i) / (n - 1))
  const y = (v) => h - 10 - (v * (h - 24)) / max

  const buildSmoothPath = (vals) => {
    if (!vals.length) return `M0 ${y(0)} H${w}`
    let d = `M${x(0)} ${y(vals[0])}`
    for (let i = 1; i < vals.length; i++) {
      const mid = (x(i - 1) + x(i)) / 2
      d += ` C${mid} ${y(vals[i - 1])} ${mid} ${y(vals[i])} ${x(i)} ${y(vals[i])}`
    }
    return d
  }

  const curPath = buildSmoothPath(cur)
  const prevPath = buildSmoothPath(prev)
  const lastIdx = Math.max(0, cur.length - 1)
  const activeIdx = hoverIdx !== null && hoverIdx >= 0 && hoverIdx < cur.length ? hoverIdx : lastIdx
  const tickStep = Math.max(1, Math.ceil(labels.length / 7))

  return (
    <div className="compWave">
      <div className="compWaveLegend">
        <span className="waveKeyCur">
          <i /> Current window
        </span>
        <span className="waveKeyPrev">
          <i /> {compareLabel || 'Prior period'}
        </span>
      </div>
      <div
        className="compPlot"
        role="img"
        aria-label={`Current vs previous period ${unit} timeline`}
        onPointerMove={(e) => {
          const b = e.currentTarget.getBoundingClientRect()
          const ratio = Math.max(0, Math.min(1, (e.clientX - b.left) / Math.max(1, b.width)))
          setHoverIdx(Math.round(ratio * (cur.length - 1)))
        }}
        onPointerLeave={() => setHoverIdx(null)}
      >
        <svg width="100%" height="100%" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="compTint" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" style={{ stopColor: 'var(--chart-stroke)', stopOpacity: 0.36 }} />
              <stop offset="100%" style={{ stopColor: 'var(--chart-stroke)', stopOpacity: 0.02 }} />
            </linearGradient>
          </defs>
          {[0, 0.5, 1].map((f) => (
            <path
              key={f}
              d={`M0 ${y(max * f)} H${w}`}
              stroke="var(--chart-grid)"
              strokeDasharray={f ? '3 6' : ''}
              opacity=".28"
            />
          ))}
          {prev.length > 1 && (
            <path
              d={prevPath}
              vectorEffect="non-scaling-stroke"
              fill="none"
              stroke="var(--hero-muted)"
              strokeWidth="1.75"
              strokeDasharray="6 5"
              opacity=".65"
            />
          )}
          <path d={`${curPath} V${h} H0 Z`} fill="url(#compTint)" />
          <path
            d={curPath}
            vectorEffect="non-scaling-stroke"
            fill="none"
            stroke="var(--chart-stroke)"
            strokeWidth="2.6"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </svg>
        {cur.length > 0 && (
          <span
            className="point"
            style={{
              left: `${(x(activeIdx) / w) * 100}%`,
              top: `${(y(cur[activeIdx]) / h) * 100}%`,
            }}
          />
        )}
        {hoverIdx !== null && cur[hoverIdx] !== undefined && (
          <span
            className="tt"
            style={{ left: `clamp(88px, ${(x(hoverIdx) / w) * 100}%, calc(100% - 88px))` }}
          >
            {labels[hoverIdx]} · {format(cur[hoverIdx])} vs {format(prev[hoverIdx] || 0)} {unit}
          </span>
        )}
      </div>
      <div className="ticks">
        {labels.map((lbl, i) =>
          i % tickStep === 0 || i === labels.length - 1 ? <span key={i}>{lbl}</span> : null,
        )}
      </div>
    </div>
  )
}

/** Header Ambient Synth Control (Ghost in the Shell × Lain Web Audio soundtrack). */
export function AmbientAudioControl() {
  const [audio, setAudio] = useState(() => ambientSynth.getState())
  const [openMenu, setOpenMenu] = useState(false)

  useEffect(() => ambientSynth.subscribe(setAudio), [])

  if (!audio.supported) return null
  const activeTrack = AMBIENT_TRACKS.find((t) => t.id === audio.track) || AMBIENT_TRACKS[0]

  return (
    <div className="ambientAudioWrap">
      <button
        type="button"
        className={'ambientBtn' + (audio.playing ? ' playing' : '')}
        onClick={() => ambientSynth.toggle()}
        title={audio.playing ? `Pause ${activeTrack.name}` : `Play ambient synth (${activeTrack.name})`}
        aria-pressed={audio.playing}
        aria-label={audio.playing ? 'Pause ambient soundtrack' : 'Play Ghost in the Shell ambient soundtrack'}
      >
        {audio.playing ? (
          <span className="eqBars" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
        ) : (
          <SpeakerSlash size={15} weight="bold" />
        )}
        <span className="ambientLabel">{audio.playing ? activeTrack.name.split(' ')[0] : 'Synth'}</span>
      </button>
      <button
        type="button"
        className="ambientTuneBtn"
        aria-label="Choose ambient soundtrack and volume"
        aria-expanded={openMenu}
        onClick={() => setOpenMenu((v) => !v)}
      >
        <SpeakerHigh size={14} weight="bold" />
      </button>
      {openMenu && (
        <div className="ambientPopover" role="dialog" aria-label="Ambient soundtrack settings">
          <div className="ambientPopHead">
            <span>WIRED AUDIO SYNTH</span>
            <button type="button" onClick={() => setOpenMenu(false)} aria-label="Close audio menu">
              ×
            </button>
          </div>
          <div className="ambientTrackList">
            {AMBIENT_TRACKS.map((tr) => (
              <button
                key={tr.id}
                type="button"
                className={'ambientTrackItem' + (audio.track === tr.id ? ' active' : '')}
                onClick={() => {
                  if (audio.track === tr.id && audio.playing) ambientSynth.stop()
                  else ambientSynth.play(tr.id)
                }}
              >
                <b>{tr.name}</b>
                <small>{tr.subtitle}</small>
              </button>
            ))}
          </div>
          <label className="ambientVolRow">
            <span>Volume ({Math.round(audio.volume * 100)}%)</span>
            <input
              type="range"
              min="0.05"
              max="1"
              step="0.05"
              value={audio.volume}
              onChange={(e) => ambientSynth.setVolume(Number(e.target.value))}
            />
          </label>
        </div>
      )}
    </div>
  )
}

/** Trend-Calibrated Protocol Goals HUD (autonomy-first targets derived from real 14d history). */
export function TrendGoalsBar({ trendGoals, onAskNeon }) {
  if (!trendGoals?.goals?.length) return null
  return (
    <section className="trendGoalsDeck" aria-label="Trend-calibrated autonomy goals">
      <div className="trendGoalsHead">
        <div>
          <span className="benchEyebrow">
            AUTONOMY PROTOCOL GOALS · CALIBRATED FROM YOUR LAST {trendGoals.sampleDays || 14} DAYS
          </span>
          <h3>Automate more, interject less</h3>
        </div>
        {onAskNeon && (
          <button
            type="button"
            className="textButton"
            onClick={() =>
              onAskNeon(
                `Review my current autonomy goals (Autonomy ${trendGoals.goals[0]?.current} vs target ${trendGoals.goals[0]?.target}, ${trendGoals.goals[1]?.current} asks/thread, ${trendGoals.goals[2]?.current}% friction). What concrete skills, hooks, or daemons should I build next so agents ship without me interjecting?`,
              )
            }
          >
            <Brain size={15} weight="duotone" /> Tune goals with Neon <ArrowRight size={13} />
          </button>
        )}
      </div>
      <div className="trendGoalsGrid">
        {trendGoals.goals.map((g) => (
          <div className={'trendGoalCard' + (g.met ? ' met' : '')} key={g.id} title={g.hint}>
            <div className="trendGoalTop">
              <span>{g.label}</span>
              <b className={g.met ? 'goodTxt' : ''}>
                {g.id === 'leverageXp' ? format(g.current) : g.current}
                <small>
                  {' '}
                  / {g.direction === 'down' ? '≤' : '≥'} {g.id === 'leverageXp' ? format(g.target) : g.target} {g.unit}
                </small>
              </b>
            </div>
            <div className="trendGoalTrack">
              <span style={{ width: `${Math.max(5, Math.min(100, g.pct))}%` }} className={g.met ? 'good' : ''} />
            </div>
            <small className="trendGoalHint">{g.hint}</small>
          </div>
        ))}
      </div>
    </section>
  )
}

/** Signature Asymmetric Chrono-Horizon Hero (Overview Top). */
export function ChronoHorizonHero({ comp, doc, onLeague, onInfo }) {
  const { player } = doc || {}
  const { stage, level, title, layerTag, stepSize, intoLevel, remaining, progress } = avatar(player)
  const name = playerName(player)
  const cur = comp.current
  const d = comp.deltas
  const mePeer = comp.peerBenchmark
  const tg = comp.trendGoals
  const autoGoal = tg?.goals?.find((g) => g.id === 'autonomy')

  const kpis = [
    { Icon: Lightning, label: `${comp.window.short} XP`, value: cur.xp, delta: d.xp },
    { Icon: Robot, label: 'Autonomy', value: `${autoGoal?.current ?? 0}×`, raw: true, sub: 'units / ask' },
    { Icon: ChatsCircle, label: 'Interjections', value: cur.interactions, delta: d.interactions },
    { Icon: CheckSquare, label: 'Tasks done', value: cur.tasksDone, delta: d.tasksDone },
  ]

  return (
    <section className="chronoHero">
      <div className="chronoHeroLeft">
        <div className="chronoKpis">
          {kpis.map(({ Icon, label, value, delta, raw, sub }) => (
            <div className="chronoKpi" key={label}>
              <div className="chronoKpiHead">
                <Icon size={15} weight="bold" />
                <span>{label}</span>
              </div>
              <div className="chronoKpiVal">
                <strong>{raw ? value : format(value)}</strong>
                {delta ? <DeltaPill delta={delta} /> : sub ? <small className="kpiSubTag">{sub}</small> : null}
              </div>
            </div>
          ))}
        </div>
        <ComparativeWave wave={comp.wave} compareLabel={comp.window.compareLabel} />
      </div>

      <div className="chronoHeroRight">
        <ChronoDial24h
          chrono={comp.chrono}
          currentXp={cur.xp}
          level={level}
          title={title}
          windowLabel={comp.window.label}
        />
        <div className="chronoPilotFoot">
          <button type="button" className="chronoPilotRow" onClick={onLeague}>
            <Portrait stage={stage} player={player} className="chronoMiniPortrait" />
            <span className="chronoPilotMeta">
              <b>
                {name} <em className="layerTag">{layerTag}</em>
              </b>
              <small>
                LV {level} · {title} · {format(intoLevel)} / {format(stepSize)} XP ({format(remaining)} to LV {level + 1})
              </small>
              <span className="chronoPilotBar">
                <i style={{ width: Math.max(4, progress) + '%' }} />
              </span>
            </span>
          </button>
          <div className="chronoPilotBtns">
            <button type="button" onClick={onInfo}>
              <Lightning weight="fill" size={14} /> XP Curve
            </button>
            <button type="button" onClick={onLeague}>
              <Trophy weight="fill" size={14} />
              {mePeer ? `#${mePeer.rank} / ${mePeer.total} Peers` : 'League'}
              <ArrowRight size={13} weight="bold" />
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}

/** Open-Split Comparative Bench: You vs Your Prior Window + You vs External Peers. */
export function ComparativeBench({ comp, onLeague, onWorkflows }) {
  const cur = comp.current
  const prev = comp.previous
  const peer = comp.peerBenchmark

  const selfRows = [
    { label: 'XP Earned', cur: cur.xp, prev: prev.xp, fmt: (v) => format(v), delta: comp.deltas.xp },
    { label: 'Tasks Done', cur: cur.tasksDone, prev: prev.tasksDone, fmt: (v) => format(v), delta: comp.deltas.tasksDone },
    { label: 'Interactions', cur: cur.interactions, prev: prev.interactions, fmt: (v) => format(v), delta: comp.deltas.interactions },
    { label: 'Workflow Yield', cur: cur.yieldPerAsk, prev: prev.yieldPerAsk, fmt: (v) => `${v} XP/msg`, delta: comp.deltas.yieldPerAsk },
    { label: 'High-Leverage', cur: cur.highLeveragePct, prev: prev.highLeveragePct, fmt: (v) => `${v}%`, delta: comp.deltas.highLeveragePct },
  ]

  return (
    <section className="compBench" aria-label="Comparative self and peer benchmarks">
      <div className="benchWing">
        <div className="benchHead">
          <div>
            <span className="benchEyebrow">SELF COMPARATIVE</span>
            <h2>
              {comp.window.label} <small>{comp.window.compareLabel}</small>
            </h2>
          </div>
          <button type="button" className="textButton" onClick={onWorkflows}>
            Workflows <ArrowRight size={14} />
          </button>
        </div>
        <div className="benchRows">
          {selfRows.map((row) => {
            const top = Math.max(1, row.cur, row.prev)
            return (
              <div className="benchRow" key={row.label}>
                <div className="benchRowTop">
                  <span>{row.label}</span>
                  <div className="benchRowNums">
                    <b>{row.fmt(row.cur)}</b>
                    <small>vs {row.fmt(row.prev)}</small>
                    <DeltaPill delta={row.delta} />
                  </div>
                </div>
                <div className="benchDualBar">
                  <span className="bCur" style={{ width: `${Math.max(3, (100 * row.cur) / top)}%` }} />
                  <span className="bPrev" style={{ width: `${Math.max(3, (100 * row.prev) / top)}%` }} />
                </div>
              </div>
            )
          })}
        </div>
      </div>

      <div className="benchWing peerWing">
        <div className="benchHead">
          <div>
            <span className="benchEyebrow">EXTERNAL PEER BENCHMARK</span>
            <h2>
              You vs Verified Peers{' '}
              {peer && (
                <small>
                  Rank #{peer.rank} of {peer.total}
                </small>
              )}
            </h2>
          </div>
          <button type="button" className="textButton" onClick={onLeague}>
            Open Podium <ArrowRight size={14} />
          </button>
        </div>
        {peer ? (
          <div className="peerBenchBody">
            <div className="peerScoreBanner">
              <div>
                <small>Your 7d Verified Score</small>
                <strong>{peer.myPoints.toFixed(1)}</strong>
                <span>/ 100 pts</span>
              </div>
              <div className="peerGapBox">
                {peer.nextRival ? (
                  <>
                    <small>Next target (@{peer.nextRival.login})</small>
                    <b>-{peer.nextRival.gapPts.toFixed(1)} pts to #{peer.nextRival.rank}</b>
                  </>
                ) : (
                  <>
                    <small>Pace status</small>
                    <b>Setting #1 pace</b>
                  </>
                )}
              </div>
            </div>
            {[
              { label: 'Merged PRs / day', mine: peer.myPrDay, median: peer.medianPrDay, leader: peer.leaderPrDay },
              { label: 'Commits / day', mine: peer.myCommitsDay, median: peer.medianCommitsDay, leader: peer.leaderCommitsDay },
              { label: 'Active days / 7d', mine: peer.myDays, median: 5, leader: 7 },
            ].map((m) => {
              const ceil = Math.max(1, m.mine, m.median, m.leader)
              return (
                <div className="peerMetricRow" key={m.label}>
                  <div className="benchRowTop">
                    <span>{m.label}</span>
                    <div className="benchRowNums">
                      <b>You {m.mine}</b>
                      <small>
                        Med {m.median} · #1 {m.leader}
                      </small>
                    </div>
                  </div>
                  <div className="peerTrack">
                    <i className="peerFill" style={{ width: `${(100 * m.mine) / ceil}%` }} />
                    <em className="peerPin med" style={{ left: `${(100 * m.median) / ceil}%` }} title={`Median: ${m.median}`} />
                    <em className="peerPin top" style={{ left: `${(100 * m.leader) / ceil}%` }} title={`Leader: ${m.leader}`} />
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="empty">Sync GitHub peer cohorts to compare against external builders.</div>
        )}
      </div>
    </section>
  )
}

/** My Workflows Efficiency Matrix — Unique bespoke visual card per workflow/agent + bucket alignment. */
export function WorkflowsMatrix({
  comp,
  manager,
  quality = null,
  selectedAgent = '',
  onSelectAgent,
  onOpenWorkflows,
  onOpenThread,
  onAskNeon,
  full = false,
}) {
  const [inspectAgent, setInspectAgent] = useState('')
  const [showGlossary, setShowGlossary] = useState(false)
  const workflows = comp?.workflows || []
  const buckets = manager?.buckets || []
  const topYield = Math.max(1, ...workflows.map((w) => w.yieldPerAsk))
  const qByAgent = new Map((quality?.byAgent || []).map((a) => [a.agent, a]))
  const inspectedWf = workflows.find((w) => w.agent === inspectAgent) || null

  return (
    <section className={'workflowsSection' + (full ? ' full' : '')} aria-label="My workflows efficiency matrix">
      <div className="sectionMast">
        <div>
          <span className="benchEyebrow">OWN WORKFLOWS · {comp.window.label.toUpperCase()}</span>
          <h2>Workflows, Autonomy &amp; Friction X-Ray</h2>
        </div>
        <div className="wfMastTools">
          <button
            type="button"
            className={'glossaryToggle' + (showGlossary ? ' active' : '')}
            onClick={() => setShowGlossary((v) => !v)}
            aria-expanded={showGlossary}
          >
            <Question size={14} weight="bold" /> What is Friction?
          </button>
          {!full && onOpenWorkflows ? (
            <button type="button" className="textButton" onClick={onOpenWorkflows}>
              Full Workflow Lab <ArrowRight size={14} />
            </button>
          ) : (
            <span className="count">{workflows.length} active</span>
          )}
        </div>
      </div>

      {showGlossary && (
        <div className="frictionGlossary" role="region" aria-label="Friction indicators explained">
          <div className="frictionGlossaryHead">
            <WarningCircle size={16} weight="duotone" />
            <b>What Friction Means (4 Verifiable Signals)</b>
            <small>
              Friction measures where an agent needed repeated human babysitting, hit errors, or stalled instead of
              finishing autonomously.
            </small>
          </div>
          <div className="frictionDefGrid">
            {Object.values(FRICTION_DEFINITIONS).map((def) => (
              <div className={'frictionDefCard code-' + def.code} key={def.code}>
                <span className={'frictionChip code-' + def.code}>{def.label}</span>
                <p>{def.summary}</p>
                <small>
                  <b>Automate it:</b> {def.automationHint}
                </small>
              </div>
            ))}
          </div>
        </div>
      )}

      {workflows.length === 0 ? (
        <div className="box empty">No workflow telemetry recorded in this window yet.</div>
      ) : (
        <div className="workflowGrid">
          {workflows.map((wf, idx) => {
            const color = AGENT_COLORS[wf.agent] || 'var(--accent)'
            const maxSpark = Math.max(1, ...wf.spark)
            const active = selectedAgent === wf.agent
            const inspecting = inspectAgent === wf.agent
            const yieldPct = Math.round((100 * wf.yieldPerAsk) / topYield)
            const fb = wf.frictionByCode || {}
            const reasonChips = [
              fb.error > 0 && { code: 'error', text: `${fb.error} err` },
              fb.handholding > 0 && { code: 'handholding', text: `${fb.handholding} hand-held` },
              fb.stalled > 0 && { code: 'stalled', text: `${fb.stalled} stalled` },
              fb.unclosed_churn > 0 && { code: 'unclosed_churn', text: `${fb.unclosed_churn} open churn` },
            ].filter(Boolean)

            return (
              <div
                key={wf.agent}
                className={'workflowCard' + (active ? ' active' : '') + (idx === 0 ? ' leader' : '')}
                style={{ '--wf-color': color }}
              >
                <button
                  type="button"
                  className="wfCardClickArea"
                  onClick={() => onSelectAgent?.(active ? '' : wf.agent)}
                >
                  <div className="wfCardTop">
                    <span className="wfBadge">
                      {['Codex', 'Antigravity', 'Claude', 'Cursor'].includes(wf.agent) ? (
                        <img src={'/threads/' + wf.agent.toLowerCase() + '.svg'} alt="" />
                      ) : (
                        <span>{wf.agent.slice(0, 2).toUpperCase()}</span>
                      )}
                    </span>
                    <div className="wfTitleBlock">
                      <b>
                        {wf.agent}
                        {qByAgent.get(wf.agent) && (
                          <span className="wfGradeChip" title={`Workflow Quality: ${qByAgent.get(wf.agent).score}/100`}>
                            {qByAgent.get(wf.agent).grade}
                          </span>
                        )}
                      </b>
                      <small>
                        {wf.threads} {wf.threads === 1 ? 'thread' : 'threads'} · {wf.avgAsksPerThread ?? 0} asks/thr
                      </small>
                    </div>
                    <DeltaPill delta={wf.xpDelta} />
                  </div>

                  <div className="wfSparkBars" aria-hidden="true">
                    {wf.spark.map((v, si) => (
                      <span
                        key={si}
                        style={{ height: `${Math.max(14, Math.round((100 * v) / maxSpark))}%` }}
                        className={v > 0 ? 'lit' : ''}
                      />
                    ))}
                  </div>

                  <div className="wfMetrics">
                    <div>
                      <small>Autonomy</small>
                      <b>{wf.autonomyRatio ?? 0}×</b>
                    </div>
                    <div>
                      <small>Done</small>
                      <b>{wf.completionPct}%</b>
                    </div>
                    <div>
                      <small>Friction</small>
                      <b className={wf.frictionPct > 20 ? 'warnTxt' : ''}>{wf.frictionPct}%</b>
                    </div>
                    <div>
                      <small>Yield</small>
                      <b>{wf.yieldPerAsk} XP/m</b>
                    </div>
                  </div>
                </button>

                <div className="wfFrictionFoot">
                  {reasonChips.length > 0 ? (
                    <>
                      <div className="wfFrictionChips">
                        {reasonChips.map((c) => (
                          <span key={c.code} className={'frictionChip mini code-' + c.code}>
                            {c.text}
                          </span>
                        ))}
                      </div>
                      <button
                        type="button"
                        className={'wfInspectBtn' + (inspecting ? ' active' : '')}
                        onClick={() => setInspectAgent(inspecting ? '' : wf.agent)}
                      >
                        {inspecting ? 'Hide X-Ray' : `Inspect ${wf.frictionCount} friction`}
                      </button>
                    </>
                  ) : (
                    <span className="wfCleanTag">Zero friction detected · clean autonomous flow</span>
                  )}
                </div>

                <div className="wfYieldRail">
                  <span style={{ width: `${Math.max(8, yieldPct)}%` }} />
                </div>
              </div>
            )
          })}
        </div>
      )}

      {inspectedWf && inspectedWf.frictionThreads?.length > 0 && (
        <section className="box frictionXrayPanel" aria-label={`Friction X-Ray for ${inspectedWf.agent}`}>
          <div className="boxTitle">
            <div className="heading">
              <WarningCircle size={20} weight="duotone" className="warnTxt" />
              <h2>
                {inspectedWf.agent} Friction X-Ray ({inspectedWf.frictionThreads.length}{' '}
                {inspectedWf.frictionThreads.length === 1 ? 'thread' : 'threads'})
              </h2>
            </div>
            <button type="button" className="textButton" onClick={() => setInspectAgent('')}>
              Close X-Ray
            </button>
          </div>
          <div className="xrayList">
            {inspectedWf.frictionThreads.map(({ thread, reasons, asks, tasksDone, autonomyRatio }) => (
              <div className="xrayRow" key={thread.id + ':' + (thread.day || '')}>
                <div className="xrayMain">
                  <div className="xrayChips">
                    {reasons.map((r) => (
                      <span key={r.code} className={'frictionChip code-' + r.code}>
                        {r.label}
                      </span>
                    ))}
                    <small className="xrayStat">
                      {asks} interjections · {tasksDone} tasks closed · {autonomyRatio}× autonomy
                    </small>
                  </div>
                  <b>{thread.title}</b>
                  <p>{reasons.map((r) => r.detail).join(' ')}</p>
                  <small className="xrayHint">
                    <b>Automation lever:</b> {reasons[0]?.automationHint}
                  </small>
                </div>
                <div className="xrayActions">
                  {onOpenThread && (
                    <button type="button" className="outline" onClick={() => onOpenThread(thread)}>
                      Open thread
                    </button>
                  )}
                  {onAskNeon && (
                    <button
                      type="button"
                      className="primary"
                      onClick={() =>
                        onAskNeon(
                          `Diagnose why "${thread.title}" (${thread.agent}, ${thread.project}) had friction (${reasons
                            .map((r) => `${r.label}: ${r.detail}`)
                            .join('; ')}) and propose the exact skill, hook, or automation to prevent me from having to interject like this again.`,
                          {
                            id: thread.id,
                            title: thread.title,
                            project: thread.project,
                            agent: thread.agent,
                            asks,
                            tasksDone,
                            friction: reasons.map((r) => r.label),
                          },
                        )
                      }
                    >
                      <Brain size={14} weight="duotone" /> Ask Neon
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {full && buckets.length > 0 && (
        <section className="box workstreamAlignment">
          <div className="boxTitle">
            <div className="heading">
              <Compass size={20} weight="duotone" className="accentIcon" />
              <h2>Workstream Target vs Actual Drift</h2>
            </div>
            <small>Spot where your time drifted relative to your strategic bucket targets</small>
          </div>
          <div className="driftList">
            {buckets.map((b) => {
              const actual = Math.round((b.actualShare || 0) * 100)
              const target = Math.round((b.targetShare || 0) * 100)
              const drift = actual - target
              return (
                <div className="driftRow" key={b.id}>
                  <div className="driftHead">
                    <div>
                      <b>{b.name}</b>
                      {b.highLeverage && <span className="hlBadge">High-leverage</span>}
                    </div>
                    <div className="driftNums">
                      <b>{actual}% actual</b>
                      <small>target {target}%</small>
                      <span className={'deltaPill ' + (drift >= 0 && b.highLeverage ? 'good' : drift < -5 && b.highLeverage ? 'bad' : 'flat')}>
                        {drift > 0 ? `+${drift}%` : `${drift}%`}
                      </span>
                    </div>
                  </div>
                  <div className="driftTrack">
                    <span className="driftFill" style={{ width: `${Math.min(100, actual)}%` }} />
                    {target > 0 && <em className="driftMarker" style={{ left: `${Math.min(98, target)}%` }} title={`Target ${target}%`} />}
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      )}
    </section>
  )
}

/** 1-Tap Craft / Solid / Rework stamp control (used in Quality Observatory & Thread Detail). */
export function QualityStampBar({ threadId, value, onStamp, compact = false }) {
  return (
    <div className={'stampBar' + (compact ? ' compact' : '')} role="group" aria-label="Rate thread quality">
      {Object.values(QUALITY_STAMPS).map((st) => (
        <button
          key={st.id}
          type="button"
          className={'stampBtn stamp-' + st.id + (value === st.id ? ' active' : '')}
          aria-pressed={value === st.id}
          title={st.hint}
          onClick={(e) => {
            e.stopPropagation()
            onStamp?.(threadId, value === st.id ? '' : st.id)
          }}
        >
          {st.label}
        </button>
      ))}
    </div>
  )
}

/** Work Quality Observatory: 4 Evidence-Backed Pillars + 1-Tap Human Calibration + Diagnostics. */
export function QualityObservatory({ comp, manager, stamps = {}, onStamp, onOpenThread }) {
  const quality = useMemo(
    () =>
      computeWorkQuality({
        curThreads: comp?.threads || [],
        prevThreads: comp?.prevThreads || [],
        stamps,
        manager,
        days: comp?.window?.days || 1,
      }),
    [comp, stamps, manager],
  )

  const pillarList = [
    { id: 'closure', label: 'Closure & Proof', weight: '30%', ...quality.pillars.closure },
    { id: 'cleanliness', label: 'Clean Execution', weight: '25%', ...quality.pillars.cleanliness },
    { id: 'focus', label: 'Focus & Depth', weight: '25%', ...quality.pillars.focus },
    { id: 'delivery', label: 'Delivery Velocity', weight: '20%', ...quality.pillars.delivery },
  ]

  // Top 3 recent threads for instant 1-tap calibration
  const rateable = (comp?.threads || []).slice(0, 3)

  return (
    <section className="qualityDeck" aria-label="Work quality observatory">
      <div className="qualityLead">
        <div className="qualityGradeBox">
          <span className="benchEyebrow">WORK QUALITY · {comp?.window?.label?.toUpperCase()}</span>
          <div className="qualityHeroRow">
            <span className="qualityGradeBadge">{quality.grade}</span>
            <div>
              <div className="qualityScoreLine">
                <strong>{quality.score}</strong>
                <small>/ 100</small>
                {quality.prevScore !== null && <DeltaPill delta={quality.delta} suffix=" pts" />}
              </div>
              <small className="qualityBasis">
                {quality.stampedCount > 0
                  ? `4 automated signals + ${quality.stampedCount} personal ${quality.stampedCount === 1 ? 'stamp' : 'stamps'}`
                  : '4 automated signals · stamp a thread to calibrate'}
              </small>
            </div>
          </div>
        </div>

        <div className="qualityPillars">
          {pillarList.map((p) => (
            <div className="qPillar" key={p.id}>
              <div className="qPillarTop">
                <b>{p.label}</b>
                <span>
                  <em>{p.weight}</em> <strong>{p.score}</strong>
                </span>
              </div>
              <div className="qPillarTrack">
                <span
                  style={{ width: `${p.score}%` }}
                  className={p.score >= 80 ? 'good' : p.score >= 60 ? 'mid' : 'low'}
                />
              </div>
              <small>{p.detail}</small>
            </div>
          ))}
        </div>
      </div>

      <div className="qualityLower">
        <div className="qualityCalibrate">
          <div className="qSubHead">
            <span className="benchEyebrow">1-TAP QUALITY CALIBRATION</span>
            <small>Rate recent output (Craft / Solid / Rework) — updates your live score immediately</small>
          </div>
          {rateable.length === 0 ? (
            <small>No threads in this window yet.</small>
          ) : (
            <div className="qRateList">
              {rateable.map((t) => {
                const key = t.id || t.review
                return (
                  <div className="qRateRow" key={key}>
                    <button type="button" className="qRateTitle" onClick={() => onOpenThread?.(t)}>
                      <b>{t.title}</b>
                      <small>
                        {t.agent} · {t.project}
                      </small>
                    </button>
                    <QualityStampBar threadId={key} value={stamps[key] || ''} onStamp={onStamp} compact />
                  </div>
                )
              })}
            </div>
          )}
        </div>

        <div className="qualityDiag">
          <div className="qSubHead">
            <span className="benchEyebrow">EVIDENCE DIAGNOSTICS</span>
            <small>What raised or lowered work quality in this window</small>
          </div>
          <ul className="qDiagList">
            {quality.diagnostics.map((d, i) => (
              <li key={i} className={'diag-' + d.tone}>
                <i />
                <span>{d.text}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  )
}

/** Live Board Atelier Customizer Modal (Themes, Custom Accent, Frame Craft, Density, Modules & Goals). */
export function StudioCustomizer({ prefs, onUpdate, onReset, onEditMetrics }) {
  const moveModule = (id, dir) => {
    const arr = [...prefs.moduleOrder]
    const i = arr.indexOf(id)
    const j = i + dir
    if (i < 0 || j < 0 || j >= arr.length) return
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
    onUpdate({ moduleOrder: arr })
  }
  const toggleModule = (id) => {
    const hidden = new Set(prefs.hiddenModules)
    if (hidden.has(id)) hidden.delete(id)
    else hidden.add(id)
    onUpdate({ hiddenModules: [...hidden] })
  }

  return (
    <div className="studioDrawer">
      <div className="eyebrow">
        <PaintBrushBroad size={18} weight="duotone" />
        Personal Board Atelier
      </div>
      <h2>Customize your instrument</h2>
      <p>Tailor aesthetics, frame geometry, default comparative window, visible modules, and daily targets live.</p>

      <div className="studioSection">
        <span className="studioLabel">Architectural Theme</span>
        <div className="themeCardGrid">
          {STUDIO_THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              className={'themeCard' + (prefs.theme === t.id ? ' active' : '')}
              aria-pressed={prefs.theme === t.id}
              onClick={() => onUpdate({ theme: t.id })}
            >
              <div className="themeSwatchStrip">
                {t.swatches.map((c, idx) => (
                  <span key={idx} style={{ background: c }} />
                ))}
              </div>
              <b>{t.name}</b>
              <small>{t.tagline}</small>
            </button>
          ))}
        </div>
      </div>

      <div className="studioSection">
        <span className="studioLabel">Custom Accent Override</span>
        <div className="accentRow">
          {ACCENT_PRESETS.map((a) => (
            <button
              key={a.id}
              type="button"
              className={'accentDotBtn' + (prefs.accent === a.id ? ' active' : '')}
              aria-pressed={prefs.accent === a.id}
              onClick={() => onUpdate({ accent: a.id })}
              title={a.label}
            >
              <i style={{ background: a.dot }} />
              <span>{a.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="studioSplit">
        <div className="studioSection">
          <span className="studioLabel">Frame Geometry</span>
          <div className="segChoice">
            {FRAME_STYLES.map((f) => (
              <button
                key={f.id}
                type="button"
                aria-pressed={prefs.frame === f.id}
                onClick={() => onUpdate({ frame: f.id })}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
        <div className="studioSection">
          <span className="studioLabel">Layout Density</span>
          <div className="segChoice">
            {DENSITY_MODES.map((d) => (
              <button
                key={d.id}
                type="button"
                aria-pressed={prefs.density === d.id}
                onClick={() => onUpdate({ density: d.id })}
              >
                {d.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="studioSection">
        <span className="studioLabel">Default Rolling Window</span>
        <div className="segChoice">
          {PERIOD_OPTIONS.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={prefs.defaultWindow === p.id}
              onClick={() => onUpdate({ defaultWindow: p.id })}
            >
              {p.short}
            </button>
          ))}
        </div>
      </div>

      <div className="studioSection">
        <span className="studioLabel">Personal Daily Targets</span>
        <div className="goalSliders">
          <label className="sliderRow">
            <div className="sliderHead">
              <b>Daily XP Goal</b>
              <span className="sliderVal">
                <b>{prefs.dailyXpGoal} XP</b>
              </span>
            </div>
            <input
              type="range"
              min="30"
              max="500"
              step="10"
              value={prefs.dailyXpGoal}
              onChange={(e) => onUpdate({ dailyXpGoal: Number(e.target.value) })}
            />
          </label>
          <label className="sliderRow">
            <div className="sliderHead">
              <b>High-Leverage Focus Target</b>
              <span className="sliderVal">
                <b>{prefs.highLeverageGoal}%</b>
              </span>
            </div>
            <input
              type="range"
              min="40"
              max="95"
              step="5"
              value={prefs.highLeverageGoal}
              onChange={(e) => onUpdate({ highLeverageGoal: Number(e.target.value) })}
            />
          </label>
          <label className="sliderRow">
            <div className="sliderHead">
              <b>Verified Improvements / Day Goal</b>
              <span className="sliderVal">
                <b>{prefs.improvementsGoal}</b>
              </span>
            </div>
            <input
              type="range"
              min="1"
              max="10"
              step="1"
              value={prefs.improvementsGoal}
              onChange={(e) => onUpdate({ improvementsGoal: Number(e.target.value) })}
            />
          </label>
        </div>
      </div>

      <div className="studioSection">
        <span className="studioLabel">Overview Module Order &amp; Visibility</span>
        <div className="moduleOrderList">
          {prefs.moduleOrder.map((id, idx) => {
            const meta = MODULE_CATALOG.find((m) => m.id === id)
            if (!meta) return null
            const hidden = prefs.hiddenModules.includes(id)
            return (
              <div className={'moduleOrderRow' + (hidden ? ' isHidden' : '')} key={id}>
                <span>{meta.label}</span>
                <div className="moduleOrderBtns">
                  <button
                    type="button"
                    aria-label={'Move ' + meta.label + ' up'}
                    disabled={idx === 0}
                    onClick={() => moveModule(id, -1)}
                  >
                    <ArrowUp size={13} weight="bold" />
                  </button>
                  <button
                    type="button"
                    aria-label={'Move ' + meta.label + ' down'}
                    disabled={idx === prefs.moduleOrder.length - 1}
                    onClick={() => moveModule(id, 1)}
                  >
                    <ArrowDown size={13} weight="bold" />
                  </button>
                  <button
                    type="button"
                    aria-label={(hidden ? 'Show ' : 'Hide ') + meta.label}
                    aria-pressed={!hidden}
                    onClick={() => toggleModule(id)}
                  >
                    {hidden ? <EyeSlash size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      </div>

      <div className="actions">
        {onEditMetrics && (
          <button type="button" className="outline" onClick={onEditMetrics}>
            <Sliders size={15} weight="bold" /> Scorecard weights
          </button>
        )}
        <button type="button" className="outline" onClick={onReset}>
          <ArrowCounterClockwise size={15} weight="bold" /> Reset defaults
        </button>
      </div>
    </div>
  )
}
