import { useState, useEffect, useMemo, useRef } from 'react'
import {
  MagnifyingGlass,
  BellRinging,
  Brain,
  SpeakerHigh,
  PaintBrushBroad,
  WarningCircle,
  GitBranch,
  ArrowRight,
  Compass,
  ClockCountdown,
  X,
} from '@phosphor-icons/react'
import { AMBIENT_TRACKS, ambientSynth } from './synth.mjs'
import { STUDIO_THEMES } from './atelier.jsx'
import { HUD_SCENES } from './hud.jsx'
import { PERIOD_OPTIONS } from './windows.mjs'
import { analyzeThreadFriction } from './quality.mjs'

const PAGES = [
  { id: 'Overview', hint: 'Command deck & live pulse' },
  { id: 'Workflows', hint: 'Autonomy, quality & Friction X-Ray' },
  { id: 'Focus', hint: 'Neon Extra High console & Hindsight memory' },
  { id: 'Projects', hint: 'Active projects & task progress' },
  { id: 'Review', hint: 'Review queue & approval sprint' },
  { id: 'League', hint: 'Verified GitHub builder podium' },
  { id: 'History', hint: 'Multi-day archive & streaks' },
]

/** Instant Cmd+K / '/' Cybernetic Command Palette. */
export default function CommandPalette({
  open,
  onClose,
  threads = [],
  queue = [],
  windowId,
  skin,
  sceneId,
  onNav,
  onOpenThread,
  onStartReviewSprint,
  onSetWindow,
  onSetSkin,
  onSetScene,
  onOpenStudio,
  onAskNeon,
}) {
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const inputRef = useRef(null)

  useEffect(() => {
    if (open) {
      setQuery('')
      setActiveIdx(0)
      ambientSynth.playSfx('open')
      setTimeout(() => inputRef.current?.focus(), 10)
    }
  }, [open])

  const frictionThreads = useMemo(() => {
    return threads
      .map((t) => ({ t, diag: analyzeThreadFriction(t) }))
      .filter((x) => x.diag.hasFriction)
      .sort((a, b) => b.diag.reasons.length - a.diag.reasons.length || b.diag.asks - a.diag.asks)
      .slice(0, 6)
  }, [threads])

  const items = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = []

    const push = (item) => {
      if (!q) {
        list.push(item)
        return
      }
      const hay = `${item.label} ${item.sub || ''} ${item.group} ${item.keywords || ''}`.toLowerCase()
      if (hay.includes(q)) list.push(item)
    }

    // Direct Ask Neon action whenever user types a question or command
    if (q.length >= 3) {
      list.push({
        id: 'ask-neon-query',
        group: 'Neon · Extra High',
        label: `Ask Neon: "${query.trim()}"`,
        sub: 'Send directly to standing Gemini 4 Neon with Hindsight memory',
        Icon: Brain,
        accent: true,
        run: () => {
          onClose()
          onAskNeon(query.trim())
        },
      })
    }

    if (queue.length > 0) {
      push({
        id: 'review-sprint',
        group: 'Quick Actions',
        label: `Start Review Sprint (${queue.length} pending)`,
        sub: 'Keyboard triage: A Approve & Next · 1/2/3 Craft/Solid/Rework · Arrows Step',
        Icon: BellRinging,
        accent: true,
        keywords: 'approve triage queue banner',
        run: () => {
          onClose()
          onStartReviewSprint()
        },
      })
    }

    push({
      id: 'audio-toggle',
      group: 'Wired Soundstage',
      label: ambientSynth.getState().playing ? 'Pause Ambient Soundtrack' : 'Play Ghost // Lain Soundtrack',
      sub: 'Procedural Kenji Kawai choir, O-Daiko & Neo-Tokyo rain',
      Icon: SpeakerHigh,
      keywords: 'music sound audio synth play pause mute',
      run: () => {
        ambientSynth.toggle()
        onClose()
      },
    })

    for (const tr of AMBIENT_TRACKS) {
      push({
        id: 'track-' + tr.id,
        group: 'Wired Soundstage',
        label: `Play: ${tr.name}`,
        sub: `${tr.mood} · ${tr.subtitle}`,
        Icon: SpeakerHigh,
        keywords: 'music track synth song rain wired nightstalker',
        run: () => {
          ambientSynth.play(tr.id)
          onClose()
        },
      })
    }

    push({
      id: 'open-atelier',
      group: 'Quick Actions',
      label: 'Open Personal Board Atelier',
      sub: 'Customize theme, accent, frame geometry, density & modules',
      Icon: PaintBrushBroad,
      keywords: 'settings theme customize layout',
      run: () => {
        onClose()
        onOpenStudio()
      },
    })

    for (const p of PAGES) {
      push({
        id: 'nav-' + p.id,
        group: 'Navigate',
        label: p.id,
        sub: p.hint,
        Icon: Compass,
        run: () => {
          onClose()
          onNav(p.id)
        },
      })
    }

    for (const w of PERIOD_OPTIONS) {
      push({
        id: 'win-' + w.id,
        group: 'Time Window',
        label: `Switch window: ${w.label}`,
        sub: windowId === w.id ? 'Currently active' : `Compare rolling ${w.label.toLowerCase()}`,
        Icon: ClockCountdown,
        keywords: 'period rolling range',
        run: () => {
          onSetWindow(w.id)
          onClose()
        },
      })
    }

    for (const sc of HUD_SCENES) {
      push({
        id: 'scene-' + sc.id,
        group: 'HUD Backdrop Artwork',
        label: `HUD Scene: ${sc.label}`,
        sub: sceneId === sc.id ? `Active backdrop · ${sc.hint}` : sc.hint,
        Icon: PaintBrushBroad,
        keywords: 'background image wallpaper artwork neotokyo lain wired stealth',
        run: () => {
          onSetScene?.(sc.id)
          onClose()
        },
      })
    }

    for (const th of STUDIO_THEMES) {
      push({
        id: 'theme-' + th.id,
        group: 'Themes',
        label: `Theme: ${th.name}`,
        sub: skin === th.id ? 'Active theme · ' + th.tagline : th.tagline,
        Icon: PaintBrushBroad,
        keywords: 'skin color dark light',
        run: () => {
          onSetSkin(th.id)
          onClose()
        },
      })
    }

    for (const { t, diag } of frictionThreads) {
      push({
        id: 'fric-' + t.id,
        group: 'Friction Hotspots',
        label: t.title,
        sub: `${t.agent} · ${t.project} · ${diag.reasons.map((r) => r.label).join(' + ')}`,
        Icon: WarningCircle,
        warn: true,
        keywords: `${t.agent} ${t.project} ${t.company} friction error stalled`,
        run: () => {
          onClose()
          onOpenThread(t)
        },
      })
    }

    const threadLimit = q ? 12 : 6
    let addedThreads = 0
    for (const t of threads) {
      if (addedThreads >= threadLimit) break
      const hay = `${t.title} ${t.project} ${t.company} ${t.agent}`.toLowerCase()
      if (!q || hay.includes(q)) {
        list.push({
          id: 'thr-' + t.id + (t.day || ''),
          group: 'Threads',
          label: t.title,
          sub: `${t.agent} · ${t.project} · ${t.asks?.length || 0} asks`,
          Icon: GitBranch,
          run: () => {
            onClose()
            onOpenThread(t)
          },
        })
        addedThreads += 1
      }
    }

    return list.slice(0, 26)
  }, [query, threads, queue, frictionThreads, windowId, skin, sceneId, onClose, onNav, onOpenThread, onStartReviewSprint, onSetWindow, onSetSkin, onSetScene, onOpenStudio, onAskNeon])

  useEffect(() => {
    setActiveIdx(0)
  }, [query])

  useEffect(() => {
    if (!open) return
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveIdx((i) => (items.length ? (i + 1) % items.length : 0))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0))
      } else if (e.key === 'Enter' && items[activeIdx]) {
        e.preventDefault()
        ambientSynth.playSfx('step')
        items[activeIdx].run()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, items, activeIdx, onClose])

  if (!open) return null

  return (
    <div
      className="cmdOverlay"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="cmdBox">
        <div className="cmdInputRow">
          <MagnifyingGlass size={18} weight="bold" className="cmdSearchIcon" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to thread, friction hotspot, track, theme — or ask Neon anything…"
            aria-label="Search commands and threads"
          />
          <button type="button" className="cmdCloseBtn" onClick={onClose} aria-label="Close command palette">
            <X size={15} weight="bold" />
          </button>
        </div>

        <div className="cmdResults" role="listbox">
          {items.length === 0 ? (
            <div className="cmdEmpty">No matches found. Press Enter with 3+ chars to ask Neon directly.</div>
          ) : (
            items.map((item, idx) => {
              const prevGroup = idx > 0 ? items[idx - 1].group : null
              const Ico = item.Icon
              return (
                <div key={item.id}>
                  {item.group !== prevGroup && <div className="cmdGroupLabel">{item.group}</div>}
                  <button
                    type="button"
                    role="option"
                    aria-selected={idx === activeIdx}
                    className={
                      'cmdItem' +
                      (idx === activeIdx ? ' active' : '') +
                      (item.accent ? ' accent' : '') +
                      (item.warn ? ' warn' : '')
                    }
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => {
                      ambientSynth.playSfx('step')
                      item.run()
                    }}
                  >
                    <Ico size={16} weight="duotone" className="cmdItemIcon" />
                    <span className="cmdItemText">
                      <b>{item.label}</b>
                      {item.sub && <small>{item.sub}</small>}
                    </span>
                    <ArrowRight size={13} weight="bold" className="cmdItemArrow" />
                  </button>
                </div>
              )
            })
          )}
        </div>

        <div className="cmdFooter">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> Navigate
          </span>
          <span>
            <kbd>↵</kbd> Execute
          </span>
          <span>
            <kbd>ESC</kbd> Close
          </span>
        </div>
      </div>
    </div>
  )
}
