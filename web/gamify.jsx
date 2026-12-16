import { useState, useEffect, useMemo } from 'react'
import {
  Flame,
  Trophy,
  Lightning,
  Target,
  Check,
  CheckCircle,
  ArrowRight,
  ArrowCounterClockwise,
  Plus,
  Minus,
  FlagCheckered,
  Sparkle,
  RocketLaunch,
  ShieldCheck,
  Desktop,
  Crown,
  Gauge,
  Swatches,
  Star,
} from '@phosphor-icons/react'
import { avatar, skins, race, perDay, simulateStandings } from './levels.mjs'
import { format, totals } from './model.mjs'
import { deriveManager, computeCustomScore } from './manager-model.mjs'
import { ambientSynth } from './synth.mjs'

export const CREST_THEMES = ['Alpine', 'Emerald', 'Cobalt', 'Summit']

export function playerName(player, fallbackLogin = '') {
  return player?.name || (player?.login ? '@' + player.login : fallbackLogin ? '@' + fallbackLogin : 'Builder')
}

function initialsOf(name) {
  const parts = String(name || 'TW')
    .replace(/^@/, '')
    .trim()
    .split(/[\s._-]+/)
    .filter(Boolean)
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase()
  return (parts[0] || 'TW').slice(0, 2).toUpperCase()
}

function readCrestTheme() {
  try {
    const i = Number(localStorage.getItem('tw.theme'))
    return CREST_THEMES[i] ? i : 0
  } catch {
    return 0
  }
}

export function useCrestTheme() {
  const [value, set] = useState(readCrestTheme)
  useEffect(() => {
    const change = (e) => set(e.detail?.theme ?? readCrestTheme())
    window.addEventListener('tw-theme', change)
    window.addEventListener('storage', change)
    return () => {
      window.removeEventListener('tw-theme', change)
      window.removeEventListener('storage', change)
    }
  }, [])
  return value
}

export function Portrait({ stage, className = '', picture, player }) {
  const selected = useCrestTheme()
  const tile = picture ?? selected
  const label = playerName(player)
  const avatarUrl = player?.avatar && picture === undefined ? player.avatar : ''
  return (
    <span
      className={'portrait tile' + tile + ' tier' + stage + ' ' + className}
      role="img"
      aria-label={label + ' · ' + CREST_THEMES[tile] + ' · ' + skins[stage][0]}
    >
      {avatarUrl ? (
        <img src={avatarUrl} alt="" loading="lazy" />
      ) : (
        <span className="initials">{initialsOf(label)}</span>
      )}
    </span>
  )
}

export const CABINET_SKINS = [
  { id: 'wired', label: 'Ghost // Lain', swatch: ['#060c14', '#36f5d6', '#b88cff'] },
  { id: 'pitwall', label: 'Pit-Wall', swatch: ['#171c22', '#f5a623', '#34e5a4'] },
  { id: 'blueprint', label: 'Blueprint', swatch: ['#0d192b', '#4ce0ff', '#ff7847'] },
  { id: 'riso', label: 'Riso Ink', swatch: ['#f4ede0', '#c43018', '#0a6b49'] },
  { id: 'moss', label: 'Moss CRT', swatch: ['#0d1714', '#d9b552', '#4ae6a8'] },
  { id: 'kiln', label: 'Copper Kiln', swatch: ['#141010', '#ff7442', '#52d6a5'] },
]

function readStoredSkin() {
  try {
    const saved = localStorage.getItem('tw.cabinetSkin.v3')
    if (CABINET_SKINS.some((s) => s.id === saved)) return saved
  } catch {}
  return 'wired'
}

export function useCabinetSkin() {
  const [skin, setSkinState] = useState(readStoredSkin)
  useEffect(() => {
    document.documentElement.dataset.skin = skin
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) {
      const themeMap = {
        wired: '#050a10',
        pitwall: '#0f1216',
        blueprint: '#091220',
        riso: '#f4ede0',
        moss: '#09120f',
        kiln: '#141010',
      }
      meta.setAttribute('content', themeMap[skin] || '#050a10')
    }
  }, [skin])

  useEffect(() => {
    const sync = (e) => {
      const next = e?.detail?.skin || readStoredSkin()
      if (CABINET_SKINS.some((s) => s.id === next)) setSkinState(next)
    }
    window.addEventListener('tw-skin', sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener('tw-skin', sync)
      window.removeEventListener('storage', sync)
    }
  }, [])

  const setSkin = (next) => {
    if (!CABINET_SKINS.some((s) => s.id === next)) return
    setSkinState(next)
    try {
      localStorage.setItem('tw.cabinetSkin.v3', next)
    } catch {}
    window.dispatchEvent(new CustomEvent('tw-skin', { detail: { skin: next } }))
  }

  return [skin, setSkin]
}

export function SkinSwitcher({ skin, onChange }) {
  return (
    <div className="skinDeck" role="group" aria-label="Console skin">
      <Swatches size={14} weight="bold" className="skinDeckIcon" aria-hidden="true" />
      {CABINET_SKINS.map((s) => (
        <button
          key={s.id}
          type="button"
          className={'skinChip' + (skin === s.id ? ' active' : '')}
          aria-pressed={skin === s.id}
          aria-label={'Switch theme to ' + s.label}
          title={s.label}
          onClick={() => onChange(s.id)}
        >
          <span className="skinSwatch" style={{ background: s.swatch[0], borderColor: s.swatch[1] }}>
            <i style={{ background: s.swatch[1] }} />
          </span>
          <span className="skinLabel">{s.label}</span>
        </button>
      ))}
    </div>
  )
}

/** Bespoke SVG hexagonal trophy/crown shield for top-3 podium spots. */
function PodiumCrest({ rank }) {
  const palette =
    rank === 1
      ? { stroke: '#f5b82e', fill: '#332509', inner: '#ffd76a', label: 'P1' }
      : rank === 2
        ? { stroke: '#b7c7d6', fill: '#1c242e', inner: '#e2ecf5', label: 'P2' }
        : { stroke: '#d6824d', fill: '#2e1b10', inner: '#f3ad7e', label: 'P3' }
  return (
    <svg className={'podiumCrest rank' + rank} viewBox="0 0 56 56" width="46" height="46" aria-hidden="true">
      <polygon
        points="28,3 50,15.5 50,40.5 28,53 6,40.5 6,15.5"
        fill={palette.fill}
        stroke={palette.stroke}
        strokeWidth="2.5"
      />
      <polygon
        points="28,8 45,17.8 45,38.2 28,48 11,38.2 11,17.8"
        fill="none"
        stroke={palette.inner}
        strokeOpacity="0.4"
        strokeWidth="1.2"
      />
      {rank === 1 ? (
        <path
          d="M18 33L20 21L28 26.5L36 21L38 33Z"
          fill={palette.inner}
          stroke={palette.stroke}
          strokeWidth="1.2"
          strokeLinejoin="miter"
        />
      ) : (
        <text
          x="28"
          y="33"
          textAnchor="middle"
          fill={palette.inner}
          fontFamily="Chakra, sans-serif"
          fontWeight="700"
          fontSize="16"
        >
          {palette.label}
        </text>
      )}
    </svg>
  )
}

/** Dramatic 3-step championship podium for League tab. */
export function PodiumStage({ data, scope, stage, player, inspect, simRows = null }) {
  const base = race(data, scope)
  const rows = simRows || base.rows
  if (!rows.length) return null
  const isSimulated = Boolean(simRows)
  const top3 = rows.slice(0, 3)
  // Order visually: #2 left, #1 center, #3 right (when 3 exist); #1 left, #2 right when 2 exist.
  const ordered =
    top3.length >= 3
      ? [
          { row: top3[1], slot: 2 },
          { row: top3[0], slot: 1 },
          { row: top3[2], slot: 3 },
        ]
      : top3.map((row, idx) => ({ row, slot: idx + 1 }))

  const name = playerName(player, base.me?.login)
  const meRow = rows.find((r) => r.me)
  const podiumCutoff = rows[2]

  return (
    <section className="box podiumStage" aria-label="Championship podium">
      <div className="podiumHeader">
        <div className="heading">
          <Crown size={20} weight="fill" className="accentIcon" />
          <h2>Podium Stage</h2>
          {isSimulated ? (
            <span className="simTag">SIMULATED</span>
          ) : (
            <span className="liveTag">7D VERIFIED</span>
          )}
        </div>
        {meRow && (isSimulated ? meRow.simRank : meRow.rank) > 3 && podiumCutoff && (
          <span className="podiumGapCallout">
            {((isSimulated ? podiumCutoff.simPoints : podiumCutoff.points) -
              (isSimulated ? meRow.simPoints : meRow.points)
            ).toFixed(1)}{' '}
            pts to Podium
          </span>
        )}
      </div>

      <div className={'podiumDeck count-' + ordered.length}>
        {ordered.map(({ row, slot }) => {
          const pts = isSimulated ? row.simPoints : row.points
          const rnk = isSimulated ? row.simRank : row.rank
          const prs = isSimulated ? row.simPr : row.pr
          const commits = isSimulated ? row.simCount : row.count
          return (
            <button
              key={row.key}
              type="button"
              className={'podiumPillar slot-' + slot + (row.me ? ' isMe' : '')}
              onClick={() => inspect(row)}
            >
              <div className="podiumTopMeta">
                <PodiumCrest rank={slot} />
                {row.me && <span className="youBeacon">YOU</span>}
              </div>
              <div className="podiumAvatarWrap">
                {row.me ? (
                  <Portrait stage={stage} player={player} />
                ) : (
                  <span className="monogram">{row.login.slice(0, 2).toUpperCase()}</span>
                )}
              </div>
              <b className="podiumName">{row.me ? name : row.display_name || row.login}</b>
              <small className="podiumHandle">@{row.login}</small>
              <div className="podiumPedestal">
                <span className="podiumRankNum">#{rnk}</span>
                <strong className="podiumPts">{pts.toFixed(1)}</strong>
                <small className="podiumUnit">PTS</small>
                <div className="podiumMiniStats">
                  <span>{perDay(prs)} PR/d</span>
                  <span>{perDay(commits)} cmt/d</span>
                </div>
              </div>
            </button>
          )
        })}
      </div>
    </section>
  )
}

/** Interactive Sprint Race Track + What-If Climb Simulator. */
export function RaceTrackSimulator({ data, scope, stage, player, inspect, onSimRows, awardsXpBonus = true }) {
  const [addPr, setAddPr] = useState(0)
  const [addCommits, setAddCommits] = useState(0)
  const [addDays, setAddDays] = useState(0)
  const [focusedKey, setFocusedKey] = useState('')

  const base = useMemo(() => race(data, scope), [data, scope])
  const isDirty = addPr > 0 || addCommits > 0 || addDays > 0
  const sim = useMemo(
    () => (isDirty ? simulateStandings(data, scope, { addPr, addCommits, addDays }) : null),
    [data, scope, isDirty, addPr, addCommits, addDays],
  )

  useEffect(() => {
    setAddPr(0)
    setAddCommits(0)
    setAddDays(0)
    setFocusedKey('')
  }, [scope, data])

  useEffect(() => {
    onSimRows?.(sim ? sim.rows : null)
  }, [sim, onSimRows])

  const activeRows = sim ? sim.rows : base.rows
  const simMe = sim ? sim.me : base.me

  // Always run hooks before conditional return (React Rules of Hooks)
  const trackRows = useMemo(() => {
    if (!activeRows.length) return []
    const picked = new Map()
    for (const r of activeRows.slice(0, 7)) picked.set(r.key, r)
    if (simMe) picked.set(simMe.key, simMe)
    return [...picked.values()].sort((a, b) => {
      const pa = isDirty ? a.simPoints : a.points
      const pb = isDirty ? b.simPoints : b.points
      return pa - pb
    })
  }, [activeRows, simMe, isDirty])

  if (!base.rows.length || !base.me) return null

  const myRankBefore = base.me.rank
  const myRankAfter = sim ? simMe.simRank : base.me.rank
  const myPtsBefore = base.me.points
  const myPtsAfter = sim ? simMe.simPoints : base.me.points
  const ptsDelta = myPtsAfter - myPtsBefore
  const rankDelta = myRankBefore - myRankAfter
  const xpDelta = sim ? sim.bonusAfter - sim.bonusBefore : 0
  const maxAddDays = Math.max(0, 7 - base.me.days)
  const name = playerName(player, base.me.login)

  const inspected = activeRows.find((r) => r.key === focusedKey) || simMe

  const reset = () => {
    setAddPr(0)
    setAddCommits(0)
    setAddDays(0)
  }

  return (
    <section className="box raceArena" aria-label="Sprint race track and climb simulator">
      <div className="raceArenaHead">
        <div className="heading">
          <FlagCheckered size={20} weight="fill" className="accentIcon" />
          <h2>Telemetry Sprint Track</h2>
          {isDirty && <span className="simTag">CLIMB SIMULATOR ACTIVE</span>}
        </div>
        <div className="raceSummaryChip">
          {isDirty ? (
            <>
              <span className="deltaRank">
                #{myRankBefore} <ArrowRight size={12} weight="bold" /> #{myRankAfter}
              </span>
              <span className="deltaPts">
                {ptsDelta >= 0 ? '+' : ''}
                {ptsDelta.toFixed(1)} pts
              </span>
              {awardsXpBonus && xpDelta > 0 && <span className="deltaXp">+{xpDelta} XP bonus</span>}
            </>
          ) : (
            <span>
              Live position: <b>#{myRankBefore}</b> · {myPtsBefore.toFixed(1)} / 100 pts
            </span>
          )}
        </div>
      </div>

      <div className="trackField">
        <div className="trackRuler" aria-hidden="true">
          <span>0</span>
          <span>25</span>
          <span>50</span>
          <span>75</span>
          <span>100 FINISH</span>
        </div>
        <div className="trackLane">
          <div className="trackFinishGate" aria-hidden="true" />
          <div className="trackCenterRail" aria-hidden="true" />
          {trackRows.map((r, idx) => {
            const pts = isDirty ? r.simPoints : r.points
            const rnk = isDirty ? r.simRank : r.rank
            const leftPct = Math.max(4, Math.min(95, pts))
            const laneOffset = r.me ? 0 : idx % 2 === 0 ? -16 : 16
            return (
              <button
                key={r.key}
                type="button"
                className={'trackMarker' + (r.me ? ' me' : '') + (focusedKey === r.key ? ' selected' : '')}
                style={{
                  left: leftPct + '%',
                  '--lane-y': laneOffset + 'px',
                }}
                onMouseEnter={() => setFocusedKey(r.key)}
                onFocus={() => setFocusedKey(r.key)}
                onClick={() => inspect(r)}
                aria-label={`${r.me ? name : '@' + r.login}: rank #${rnk}, ${pts.toFixed(1)} points`}
              >
                <span className="markerToken">
                  {r.me ? (
                    <Portrait stage={stage} player={player} />
                  ) : (
                    <span className="markerInit">{r.login.slice(0, 2).toUpperCase()}</span>
                  )}
                </span>
                <span className="markerRank">#{rnk}</span>
              </button>
            )
          })}
        </div>
        {inspected && (
          <div className="trackTelemetryStrip">
            <span className="trackFocusName">
              <b>{inspected.me ? name + ' (You)' : inspected.display_name || inspected.login}</b>
              <small>@{inspected.login}</small>
            </span>
            <span className="trackFocusNums">
              <span>
                Rank <b>#{isDirty ? inspected.simRank : inspected.rank}</b>
              </span>
              <span>
                Score <b>{(isDirty ? inspected.simPoints : inspected.points).toFixed(1)}</b>
              </span>
              <span>
                PRs <b>{isDirty ? inspected.simPr : inspected.pr}</b>
              </span>
              <span>
                Commits <b>{isDirty ? inspected.simCount : inspected.count}</b>
              </span>
              <span>
                Days <b>{isDirty ? inspected.simDays : inspected.days}/7</b>
              </span>
            </span>
          </div>
        )}
      </div>

      <div className="simDeck">
        <div className="simDeckLabel">
          <RocketLaunch size={16} weight="fill" />
          <b>Simulate your climb</b>
          <small>Test extra output against today’s real judge weights</small>
        </div>
        <div className="simControls">
          <div className="simStepper">
            <span>Merged PRs</span>
            <div className="simBtns">
              <button
                type="button"
                aria-label="Remove simulated PR"
                disabled={addPr <= 0}
                onClick={() => setAddPr((v) => Math.max(0, v - 1))}
              >
                <Minus size={12} weight="bold" />
              </button>
              <b>+{addPr}</b>
              <button
                type="button"
                aria-label="Add 1 simulated PR"
                onClick={() => setAddPr((v) => Math.min(20, v + 1))}
              >
                <Plus size={12} weight="bold" />
              </button>
            </div>
          </div>

          <div className="simStepper">
            <span>Commits</span>
            <div className="simBtns">
              <button
                type="button"
                aria-label="Remove 5 simulated commits"
                disabled={addCommits <= 0}
                onClick={() => setAddCommits((v) => Math.max(0, v - 5))}
              >
                <Minus size={12} weight="bold" />
              </button>
              <b>+{addCommits}</b>
              <button
                type="button"
                aria-label="Add 5 simulated commits"
                onClick={() => setAddCommits((v) => Math.min(100, v + 5))}
              >
                <Plus size={12} weight="bold" />
              </button>
            </div>
          </div>

          <div className="simStepper">
            <span>Active days</span>
            <div className="simBtns">
              <button
                type="button"
                aria-label="Remove simulated active day"
                disabled={addDays <= 0}
                onClick={() => setAddDays((v) => Math.max(0, v - 1))}
              >
                <Minus size={12} weight="bold" />
              </button>
              <b>+{addDays}</b>
              <button
                type="button"
                aria-label="Add 1 simulated active day"
                disabled={addDays >= maxAddDays}
                onClick={() => setAddDays((v) => Math.min(maxAddDays, v + 1))}
              >
                <Plus size={12} weight="bold" />
              </button>
            </div>
          </div>

          {isDirty && (
            <button type="button" className="simResetBtn" onClick={reset}>
              <ArrowCounterClockwise size={14} weight="bold" /> Reset
            </button>
          )}
        </div>
        {isDirty && (
          <div className="simOutcome">
            {rankDelta > 0 ? (
              <span className="simWin">
                <Trophy weight="fill" size={15} />
                You climb <b>{rankDelta}</b> {rankDelta === 1 ? 'spot' : 'spots'} to <b>#{myRankAfter}</b>
                {sim.overtaken.length > 0 && (
                  <>
                    {' '}
                    — overtaking{' '}
                    {sim.overtaken
                      .slice(0, 3)
                      .map((r) => '@' + r.login)
                      .join(', ')}
                    {sim.overtaken.length > 3 ? ` +${sim.overtaken.length - 3} more` : ''}
                  </>
                )}
                !
              </span>
            ) : (
              <span className="simSteady">
                Score moves to <b>{myPtsAfter.toFixed(1)} pts</b> (holding <b>#{myRankAfter}</b>). Add another PR or
                active day to leapfrog!
              </span>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

/** Custom SVG hexagonal enamel pin with unique geometric artwork per achievement. */
function HexBadgeSvg({ id, accent, unlocked, glyph }) {
  const stroke = unlocked ? accent : 'var(--muted)'
  const art = {
    streak: (
      <path
        d="M32 16c4 6 9 9 9 16a9 9 0 0 1-18 0c0-4 2-7 4-10 0 3 2 5 4 5-1-4 0-8 1-11Z"
        fill={unlocked ? accent : 'none'}
        fillOpacity={unlocked ? 0.25 : 0}
        stroke={stroke}
        strokeWidth="2.1"
        strokeLinejoin="round"
      />
    ),
    podium: (
      <path
        d="M21 36l2.5-12 8.5 5.5 8.5-5.5L43 36H21Zm2 4h18"
        fill={unlocked ? accent : 'none'}
        fillOpacity={unlocked ? 0.25 : 0}
        stroke={stroke}
        strokeWidth="2.1"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    ),
    closer: (
      <g stroke={stroke} strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="24" cy="21" r="3.2" />
        <circle cx="40" cy="21" r="3.2" />
        <circle cx="24" cy="39" r="3.2" />
        <path d="M24 24.5V35.5M40 24.5c0 6-5 8-12.5 8H24" />
      </g>
    ),
    sniper: (
      <g stroke={stroke} strokeWidth="2.1" fill="none" strokeLinecap="round">
        <circle cx="32" cy="30" r="9.5" />
        <circle cx="32" cy="30" r="3.5" fill={unlocked ? accent : 'none'} />
        <path d="M32 16v4M32 40v4M18 30h4M42 30h4" />
      </g>
    ),
    forger: (
      <polygon
        points="32,17 43,28 32,42 21,28"
        fill={unlocked ? accent : 'none'}
        fillOpacity={unlocked ? 0.24 : 0}
        stroke={stroke}
        strokeWidth="2.1"
        strokeLinejoin="miter"
      />
    ),
    zero: (
      <g stroke={stroke} strokeWidth="2.1" fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d="M32 17l11 4.5v8.5c0 6.5-4.8 11.2-11 13.5-6.2-2.3-11-7-11-13.5v-8.5L32 17Z" />
        <path d="M27 30.5l3.5 3.5 7-7" />
      </g>
    ),
    rig: (
      <g stroke={stroke} strokeWidth="2.1" fill="none" strokeLinecap="round" strokeLinejoin="round">
        <rect x="19" y="20" width="12" height="9" rx="1.5" />
        <rect x="33" y="31" width="12" height="9" rx="1.5" />
        <path d="M31 24.5h6v6.5M25 29v6.5h8" />
      </g>
    ),
    overdrive: (
      <polygon
        points="34,16 22,32 31,32 29,44 42,27 33,27"
        fill={unlocked ? accent : 'none'}
        fillOpacity={unlocked ? 0.28 : 0}
        stroke={stroke}
        strokeWidth="2.1"
        strokeLinejoin="round"
      />
    ),
  }

  return (
    <div className="hexBadgeWrap">
      <svg className={'hexBadgeSvg' + (unlocked ? ' unlocked' : ' locked')} viewBox="0 0 64 64" width="58" height="58" aria-hidden="true">
        <polygon
          points="32,3 57,17.5 57,46.5 32,61 7,46.5 7,17.5"
          fill={unlocked ? 'var(--badge-fill)' : 'transparent'}
          stroke={unlocked ? accent : 'var(--line-strong)'}
          strokeWidth={unlocked ? '2.6' : '1.5'}
          strokeDasharray={unlocked ? '' : '4 3'}
        />
        {unlocked && (
          <polygon
            points="32,9 51,20 51,44 32,55 13,44 13,20"
            fill={accent}
            fillOpacity="0.11"
            stroke={accent}
            strokeOpacity="0.48"
            strokeWidth="1.1"
          />
        )}
        {art[id] || (
          <text
            x="32"
            y="37"
            textAnchor="middle"
            fill={stroke}
            fontFamily="Chakra, sans-serif"
            fontWeight="700"
            fontSize="15"
          >
            {glyph}
          </text>
        )}
      </svg>
      <span className="hexMicroStat" style={{ color: unlocked ? accent : 'var(--muted)' }}>
        {glyph}
      </span>
    </div>
  )
}

/** Compute real collectible badges from live board + league + manager state. */
export function BadgeCabinet({ doc, leagueData, scope = 'public', manager, queueCount = 0 }) {
  const [selectedId, setSelectedId] = useState('')
  const badges = useMemo(() => {
    const s = totals(doc?.threads || [])
    const streak = doc?.player?.streak || 0
    const devices = (doc?.sources || []).length
    const r = leagueData ? race(leagueData, scope) : { me: null, rows: [] }
    const myRank = r.me?.rank || 99
    const myPrs = r.me?.pr || 0
    const highLev = Math.round(
      100 *
        (manager?.buckets || [])
          .filter((b) => b.highLeverage)
          .reduce((sum, b) => sum + Number(b.actualShare || 0), 0),
    )
    const improvements = (manager?.improvements || []).length

    return [
      {
        id: 'streak',
        name: 'Streak Igniter',
        glyph: `${streak}D`,
        accent: 'var(--badge-streak)',
        unlocked: streak >= 3,
        progress: Math.min(streak, 3),
        target: 3,
        unit: 'days',
        desc: 'Maintain at least a 3-day consecutive verified work streak.',
      },
      {
        id: 'podium',
        name: 'Podium Finisher',
        glyph: myRank <= 3 ? `#${myRank}` : 'TOP3',
        accent: 'var(--badge-podium)',
        unlocked: Boolean(r.me && myRank <= 3),
        progress: r.me && myRank <= 3 ? 1 : 0,
        target: 1,
        unit: 'rank',
        desc: 'Hold a top-3 position on the active competitive leaderboard.',
      },
      {
        id: 'closer',
        name: 'PR Closer',
        glyph: 'PR',
        accent: 'var(--badge-mint)',
        unlocked: myPrs >= 3,
        progress: Math.min(myPrs, 3),
        target: 3,
        unit: 'PRs',
        desc: 'Merge 3 or more verified pull requests inside the 7-day rolling window.',
      },
      {
        id: 'sniper',
        name: 'Leverage Sniper',
        glyph: `${highLev}%`,
        accent: 'var(--badge-cyan)',
        unlocked: highLev >= 70,
        progress: Math.min(highLev, 70),
        target: 70,
        unit: '% focus',
        desc: 'Keep 70%+ of your daily thread effort inside high-leverage buckets.',
      },
      {
        id: 'forger',
        name: 'Forge Shipper',
        glyph: 'IMP',
        accent: 'var(--badge-amber)',
        unlocked: improvements >= 2,
        progress: Math.min(improvements, 2),
        target: 2,
        unit: 'shipped',
        desc: 'Log 2 or more proof-anchored daily project improvements.',
      },
      {
        id: 'zero',
        name: 'Zero Queue',
        glyph: 'CLR',
        accent: 'var(--badge-mint)',
        unlocked: queueCount === 0,
        progress: queueCount === 0 ? 1 : 0,
        target: 1,
        unit: 'cleared',
        desc: 'Clear every stopped and completed item in your Review queue.',
      },
      {
        id: 'rig',
        name: 'Multi-Rig Sync',
        glyph: `${devices}X`,
        accent: 'var(--badge-cobalt)',
        unlocked: devices >= 2,
        progress: Math.min(devices, 2),
        target: 2,
        unit: 'rigs',
        desc: 'Publish verified telemetry from 2 or more paired workstations.',
      },
      {
        id: 'overdrive',
        name: 'XP Overdrive',
        glyph: 'XP',
        accent: 'var(--badge-fire)',
        unlocked: s.xp >= 100,
        progress: Math.min(s.xp, 100),
        target: 100,
        unit: 'daily XP',
        desc: 'Cross 100 daily work XP from real interactions and verified tasks.',
      },
    ]
  }, [doc, leagueData, scope, manager, queueCount])

  const unlockedCount = badges.filter((b) => b.unlocked).length
  const active = badges.find((b) => b.id === selectedId) || null

  return (
    <section className="box badgeCabinet" aria-label="Collectible builder badges">
      <div className="boxTitle">
        <div className="heading">
          <ShieldCheck size={20} weight="fill" className="accentIcon" />
          <h2>Builder Enamel Badges</h2>
          <span className="count">
            {unlockedCount}/{badges.length}
          </span>
        </div>
        <small>Derived live from your verified activity — tap any crest to inspect</small>
      </div>
      <div className="badgeTray">
        {badges.map((b) => (
          <button
            key={b.id}
            type="button"
            className={'badgeTile' + (b.unlocked ? ' earned' : ' locked') + (selectedId === b.id ? ' picked' : '')}
            aria-pressed={selectedId === b.id}
            onClick={() => setSelectedId(selectedId === b.id ? '' : b.id)}
          >
            <HexBadgeSvg id={b.id} accent={b.accent} unlocked={b.unlocked} glyph={b.glyph} />
            <b>{b.name}</b>
            <small>{b.unlocked ? 'UNLOCKED' : `${b.progress}/${b.target}`}</small>
          </button>
        ))}
      </div>
      {active && (
        <div className="badgeDetailBar">
          <div>
            <b>{active.name}</b>
            <span className={active.unlocked ? 'status active' : 'status done'}>
              <i />
              {active.unlocked ? 'Unlocked' : `In progress · ${active.progress}/${active.target} ${active.unit}`}
            </span>
          </div>
          <p>{active.desc}</p>
        </div>
      )}
    </section>
  )
}

/** Daily Quest Deck & Momentum Multiplier Strip on Overview. */
export function DailyQuestDeck({
  doc,
  rows,
  queue,
  manager,
  leagueData,
  goals,
  onNav,
  onOpenFirstReview,
}) {
  const safeQueue = Array.isArray(queue) ? queue : []
  const seenCount = Array.isArray(doc?.seen) ? doc.seen.length : 0
  const s = totals(Array.isArray(rows) ? rows : [])
  const streak = doc?.player?.streak || 0
  const hlGoal = Math.max(30, Number(goals?.highLeverageGoal || 70))
  const impGoal = Math.max(1, Number(goals?.improvementsGoal || 2))
  const xpGoal = Math.max(20, Number(goals?.dailyXpGoal || 100))
  const highLev = Math.round(
    100 *
      (manager?.buckets || [])
        .filter((b) => b.highLeverage)
        .reduce((sum, b) => sum + Number(b.actualShare || 0), 0),
  )
  const impCount = (manager?.improvements || []).length
  const r = leagueData ? race(leagueData, 'public') : { me: null, next: null }

  // Momentum Multiplier from real verified signals: 1.0x base + streak + done tasks + focus
  const multiplier = Math.min(
    2.5,
    1 + Math.min(0.5, streak * 0.08) + Math.min(0.6, s.done * 0.12) + (highLev >= hlGoal ? 0.4 : 0),
  )
  const throttleSegments = 10
  const litSegments = Math.max(1, Math.round(((multiplier - 1) / 1.5) * throttleSegments))

  const quests = [
    {
      id: 'xp',
      title: s.xp >= xpGoal ? `Daily ${xpGoal} XP target cleared` : `Hit ${xpGoal} XP daily target`,
      done: s.xp >= xpGoal,
      pct: Math.min(100, Math.round((s.xp / xpGoal) * 100)),
      meta: `${format(s.xp)} / ${format(xpGoal)} XP`,
      action: () => (safeQueue.length && onOpenFirstReview ? onOpenFirstReview(safeQueue[0]) : onNav?.('Workflows')),
    },
    {
      id: 'focus',
      title: `Lock ${hlGoal}%+ high-leverage focus`,
      done: highLev >= hlGoal,
      pct: Math.min(100, Math.round((highLev / hlGoal) * 100)),
      meta: `${highLev}% / ${hlGoal}%`,
      action: () => onNav?.('Focus'),
    },
    {
      id: 'improvements',
      title: `Ship ${impGoal} verified ${impGoal === 1 ? 'improvement' : 'improvements'}`,
      done: impCount >= impGoal,
      pct: Math.min(100, Math.round((impCount / impGoal) * 100)),
      meta: `${impCount} / ${impGoal} logged`,
      action: () => onNav?.('Focus'),
    },
    {
      id: 'league',
      title: r.next
        ? `Close gap on @${r.next.login}`
        : r.me
          ? 'Defend #1 League Crown'
          : 'Join Builder League standings',
      done: Boolean(r.me && !r.next),
      pct: r.me ? Math.min(100, Math.round(r.me.points)) : 0,
      meta: r.next
        ? `${(r.next.points - r.me.points).toFixed(1)} pts gap`
        : r.me
          ? `#1 · ${r.me.points.toFixed(1)} pts`
          : 'Open League',
      action: () => onNav?.('League'),
    },
  ]

  const cleared = quests.filter((q) => q.done).length

  return (
    <section className="questDeck" aria-label="Momentum multiplier and daily quests">
      <div className="momentumMeter">
        <div className="momentumTop">
          <span className="momentumLabel">
            <Flame size={16} weight="fill" /> MOMENTUM
          </span>
          <strong className="momentumVal">{multiplier.toFixed(1)}×</strong>
        </div>
        <div className="throttleLeds" aria-hidden="true">
          {Array.from({ length: throttleSegments }, (_, i) => (
            <span
              key={i}
              className={
                'led' + (i < litSegments ? (i >= 7 ? ' hot' : i >= 4 ? ' warm' : ' lit') : '')
              }
            />
          ))}
        </div>
        <small>
          {streak}d streak · {cleared}/{quests.length} quests cleared
        </small>
      </div>

      <div className="questGrid">
        {quests.map((q) => (
          <button key={q.id} type="button" className={'questCard' + (q.done ? ' cleared' : '')} onClick={q.action}>
            <div className="questCardTop">
              <span className="questDot">
                {q.done ? <Check size={12} weight="bold" /> : <Star size={12} weight="fill" />}
              </span>
              <b>{q.title}</b>
            </div>
            <div className="questProgress">
              <span style={{ width: q.pct + '%' }} />
            </div>
            <div className="questMeta">
              <small>{q.meta}</small>
              <span className="questGo">{q.done ? 'CLEARED' : 'GO'}</span>
            </div>
          </button>
        ))}
      </div>
    </section>
  )
}

/** Inline task-pip LEDs + XP Bounty Chip rendered inside Thread Quest rows. */
export function ThreadBounty({ t }) {
  const s = totals([t])
  const tasks = Array.isArray(t.tasks) ? t.tasks : []
  const shown = tasks.slice(0, 6)
  return (
    <span className="threadBounty">
      {shown.length > 0 && (
        <span className="taskPips" title={`${s.done}/${s.tasks} tasks complete`}>
          {shown.map((task, idx) => (
            <i key={idx} className={task.done ? 'pip done' : 'pip'} />
          ))}
          {tasks.length > 6 && <em className="pipMore">+{tasks.length - 6}</em>}
        </span>
      )}
      {s.xp > 0 && <span className="xpChip">+{format(s.xp)} XP</span>}
    </span>
  )
}

/** Custom SVG Radial Telemetry Gauge for Focus & Efficiency dials. */
export function RadialGauge({ value = 0, label, sub, tone = 'good', size = 112 }) {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(value) || 0)))
  const stroke = 8
  const r = (size - stroke * 2) / 2
  const circ = 2 * Math.PI * r
  const arcLen = circ * 0.78 // 280-degree motorsport gauge sweep
  const filled = (arcLen * clamped) / 100
  return (
    <div className={'radialGauge tone-' + tone}>
      <div className="radialDialWrap" style={{ width: size, height: size }}>
        <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} aria-hidden="true">
          <circle
            className="gaugeTrack"
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            strokeWidth={stroke}
            strokeDasharray={`${arcLen} ${circ}`}
            strokeLinecap="butt"
            transform={`rotate(129 ${size / 2} ${size / 2})`}
          />
          <circle
            className="gaugeFill"
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            strokeWidth={stroke}
            strokeDasharray={`${filled} ${circ}`}
            strokeLinecap="butt"
            transform={`rotate(129 ${size / 2} ${size / 2})`}
          />
        </svg>
        <div className="gaugeCenter">
          <strong>{clamped}</strong>
          <small>/100</small>
        </div>
      </div>
      <div className="gaugeMeta">
        <b>{label}</b>
        {sub && <small>{sub}</small>}
      </div>
    </div>
  )
}

/** Tactile CSS-only celebration spark burst + toast on thread review (with optional Undo action). */
export function CelebrateBurst({ event }) {
  if (!event) return null
  const sparks = Array.from({ length: 12 }, (_, i) => i)
  return (
    <div className="celebrateOverlay" key={event.id} role="status" aria-live="polite">
      <div className="celebrateToast">
        <div className="sparkRing" aria-hidden="true">
          {sparks.map((i) => (
            <i key={i} style={{ '--ang': i * 30 + 'deg' }} />
          ))}
        </div>
        <CheckCircle size={20} weight="fill" />
        <span>
          <b>{event.title}</b>
          <small>{event.detail}</small>
        </span>
        {event.actionLabel && typeof event.onAction === 'function' && (
          <button type="button" className="celebrateUndoBtn" onClick={event.onAction}>
            <ArrowCounterClockwise size={13} weight="bold" />
            {event.actionLabel}
          </button>
        )}
      </div>
    </div>
  )
}

/** Scaling-curve Level-Up banner with optional pentatonic chime. */
export function LevelUp({ doc, live, onLeague }) {
  const scaled = doc.player ? avatar(doc.player) : null
  const level = scaled?.level
  const [notice, set] = useState(null)
  useEffect(() => {
    if (!level || !live) return
    try {
      const last = Number(localStorage.getItem('tw.avatar.scaledLevel'))
      if (last && level > last) {
        set(level)
        ambientSynth.playSfx('clear')
      }
      if (level > last) localStorage.setItem('tw.avatar.scaledLevel', level)
    } catch {}
  }, [level, live])
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => set(null), 9000)
    return () => clearTimeout(t)
  }, [notice])
  return notice && live ? (
    <button
      className="levelUp"
      role="status"
      onClick={() => {
        set(null)
        onLeague()
      }}
    >
      <Portrait stage={avatar(doc.player).stage} player={doc.player} />
      <span>
        <b>Level {notice} reached</b>
        <small>
          {skins.find((s) => s[1] === notice)?.[0]
            ? avatar(doc.player).title + ' unlocked'
            : 'See your progress'}
        </small>
      </span>
      <ArrowRight />
    </button>
  ) : null
}

/** Lightweight Overview Focus Strip (keeps heavy FocusDashboard lazy-loaded). */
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
