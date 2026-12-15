import {
  Sliders,
  ArrowUp,
  ArrowDown,
  Eye,
  EyeSlash,
  ArrowCounterClockwise,
  PaintBrushBroad,
} from '@phosphor-icons/react'
import { PERIOD_OPTIONS } from './windows.mjs'
import {
  STUDIO_THEMES,
  ACCENT_PRESETS,
  FRAME_STYLES,
  DENSITY_MODES,
  MODULE_CATALOG,
} from './atelier.jsx'

/** Lazy-loaded Live Board Atelier Customizer Modal (Themes, Accent, Frame, Density, Modules & Goals). */
export default function StudioCustomizer({ prefs, onUpdate, onReset, onEditMetrics }) {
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
              min="200"
              max="5000"
              step="50"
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
