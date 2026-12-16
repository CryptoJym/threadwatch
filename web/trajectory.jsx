import { useState, useMemo, memo } from 'react'
import { TrendUp, TrendDown, Minus, Brain, WarningCircle } from '@phosphor-icons/react'
import { format } from './model.mjs'
import { ambientSynth } from './synth.mjs'
import {
  TRAJECTORY_METRICS,
  TRAJECTORY_SPANS,
  buildTrajectorySeries,
} from './trajectory-model.mjs'

export { TRAJECTORY_METRICS, TRAJECTORY_SPANS, buildTrajectorySeries }

function fmtShortDay(iso) {
  try {
    return new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  } catch {
    return iso.slice(5)
  }
}

function fmtVal(val, meta) {
  if (meta.decimals > 0) return Number(val || 0).toFixed(meta.decimals) + meta.unit
  return format(Math.round(Number(val || 0))) + meta.unit
}

/**
 * Compounding Performance Trajectory Deck — multi-week/multi-month curve + 7d rolling vector + drift alerts.
 */
export const TrajectoryDeck = memo(function TrajectoryDeck({ doc, onAskNeon }) {
  const [metric, setMetric] = useState('autonomy')
  const [span, setSpan] = useState(14)
  const [hoverIdx, setHoverIdx] = useState(null)

  const data = useMemo(() => buildTrajectorySeries(doc, { metric, span }), [doc, metric, span])
  const { points, meta, latest, priorAvg, peak, dips, deltaPct, verdict } = data
  if (points.length < 2) return null

  const w = 1000
  const h = 118
  const padY = 14
  const maxV = Math.max(0.5, ...points.map((p) => Math.max(p.val, p.ma7))) * 1.12
  const x = (i) => (points.length <= 1 ? 0 : (w * i) / (points.length - 1))
  const y = (v) => h - padY - (Math.max(0, v) * (h - padY * 2)) / maxV

  const smoothPath = (vals) => {
    let d = `M${x(0)} ${y(vals[0])}`
    for (let i = 1; i < vals.length; i++) {
      const midX = (x(i - 1) + x(i)) / 2
      d += ` C${midX} ${y(vals[i - 1])} ${midX} ${y(vals[i])} ${x(i)} ${y(vals[i])}`
    }
    return d
  }

  const dailyPath = smoothPath(points.map((p) => p.val))
  const trendPath = smoothPath(points.map((p) => p.ma7))
  const activeIdx = hoverIdx !== null && points[hoverIdx] ? hoverIdx : points.length - 1
  const activePt = points[activeIdx]
  const latestDip = dips.length ? dips[dips.length - 1] : null
  const dipSet = new Set(dips.map((d) => d.day))

  const VerdictIcon = verdict === 'compounding' ? TrendUp : verdict === 'drift' ? TrendDown : Minus
  const verdictLabel =
    verdict === 'compounding'
      ? `${deltaPct > 0 ? '+' : ''}${deltaPct}% Compounding`
      : verdict === 'drift'
        ? `${deltaPct > 0 ? '+' : ''}${deltaPct}% Drift`
        : `${deltaPct > 0 ? '+' : ''}${deltaPct}% Steady`

  return (
    <section className="trajDeck" aria-label="Performance trajectory over time">
      <div className="trajHead">
        <div className="trajLeft">
          <h2>Trajectory</h2>
          <span className={'trajVerdict ' + verdict}>
            <VerdictIcon size={12} weight="bold" />
            {verdictLabel}
          </span>
          <div className="trajPills" role="tablist" aria-label="Trajectory metric">
            {TRAJECTORY_METRICS.map((m) => (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={metric === m.id}
                className={'trajPill' + (metric === m.id ? ' active' : '')}
                title={m.hint}
                onClick={() => {
                  ambientSynth.playSfx('step')
                  setMetric(m.id)
                }}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div className="trajRight">
          <div className="trajNums">
            <span>
              <small>NOW</small>
              <b>{fmtVal(latest, meta)}</b>
            </span>
            <span>
              <small>PRIOR</small>
              <b>{fmtVal(priorAvg, meta)}</b>
            </span>
            {peak && (
              <span>
                <small>PEAK</small>
                <b>{fmtVal(peak.val, meta)}</b>
              </span>
            )}
          </div>
          <div className="trajSpans" role="group" aria-label="Time span">
            {TRAJECTORY_SPANS.map((s) => (
              <button
                key={s.id}
                type="button"
                className={'trajSpanBtn' + (span === s.id ? ' active' : '')}
                onClick={() => setSpan(s.id)}
              >
                {s.label}
              </button>
            ))}
          </div>
          {(verdict === 'drift' || latestDip) && onAskNeon && (
            <button
              type="button"
              className="trajDiagBtn"
              title="Ask Neon xhigh what caused the dip and how to stay compounding"
              onClick={() =>
                onAskNeon(
                  `My ${meta.label} trajectory over the last ${span} days shows ${verdictLabel} (latest ${fmtVal(latest, meta)} vs prior avg ${fmtVal(priorAvg, meta)}${
                    latestDip ? `; notable dip on ${latestDip.day} at ${fmtVal(latestDip.val, meta)} with ${latestDip.asks} asks and ${latestDip.tasks} tasks` : ''
                  }). Catch the root cause and tell me the exact workflow change or automation to keep compounding upward.`,
                  { metric: meta.label, span, latest, priorAvg, dipDay: latestDip?.day || null },
                )
              }
            >
              <Brain size={13} weight="duotone" />
              Catch Dip
            </button>
          )}
        </div>
      </div>

      <div
        className="trajPlot"
        role="img"
        aria-label={`${meta.label} trend over ${points.length} days`}
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          const r = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)))
          setHoverIdx(Math.round(r * (points.length - 1)))
        }}
        onPointerLeave={() => setHoverIdx(null)}
      >
        <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="trajFill" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" style={{ stopColor: 'var(--accent)', stopOpacity: 0.34 }} />
              <stop offset="100%" style={{ stopColor: 'var(--accent)', stopOpacity: 0.01 }} />
            </linearGradient>
          </defs>
          {[0.25, 0.5, 0.75].map((f) => (
            <line
              key={f}
              x1="0"
              x2={w}
              y1={y(maxV * f)}
              y2={y(maxV * f)}
              stroke="var(--chart-grid)"
              strokeDasharray="3 7"
              opacity="0.22"
            />
          ))}
          <path d={`${dailyPath} V${h} H0 Z`} fill="url(#trajFill)" />
          <path
            d={trendPath}
            fill="none"
            stroke="var(--cobalt)"
            strokeWidth="1.9"
            strokeDasharray="6 5"
            vectorEffect="non-scaling-stroke"
            opacity="0.88"
          />
          <path
            d={dailyPath}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>

        {/* Peak & Dip Overlay Beacons (crisp non-distorted dots) */}
        {points.map((p, i) => {
          const isPeak = peak && p.day === peak.day
          const isDip = dipSet.has(p.day)
          const isActive = i === activeIdx
          if (!isPeak && !isDip && !isActive) return null
          return (
            <span
              key={p.day}
              className={'trajDot' + (isPeak ? ' peak' : '') + (isDip ? ' dip' : '') + (isActive ? ' active' : '')}
              style={{ left: `${(x(i) / w) * 100}%`, top: `${(y(p.val) / h) * 100}%` }}
            />
          )
        })}

        {hoverIdx !== null && activePt && (
          <div
            className="trajTooltip"
            style={{ left: `clamp(96px, ${(x(activeIdx) / w) * 100}%, calc(100% - 96px))` }}
          >
            <b>{fmtShortDay(activePt.day)}</b> · {fmtVal(activePt.val, meta)}
            <span>
              {activePt.tasks} tasks · {activePt.asks} asks · 7d {fmtVal(activePt.ma7, meta)}
            </span>
          </div>
        )}
      </div>

      <div className="trajFoot">
        <div className="trajLegend">
          <span>
            <i className="legDaily" /> Daily
          </span>
          <span>
            <i className="legMa" /> 7d trend
          </span>
          {dips.length > 0 && (
            <span className="legDipTxt">
              <WarningCircle size={11} weight="fill" /> {dips.length} dip{dips.length === 1 ? '' : 's'} flagged
            </span>
          )}
        </div>
        <div className="trajDates">
          <span>{fmtShortDay(points[0].day)}</span>
          <span>{fmtShortDay(points[Math.floor(points.length / 2)].day)}</span>
          <span>{fmtShortDay(points[points.length - 1].day)}</span>
        </div>
      </div>
    </section>
  )
})
