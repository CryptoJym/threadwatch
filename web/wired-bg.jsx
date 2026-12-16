import { useEffect, useRef } from 'react'
import { ambientSynth } from './synth.mjs'
import { HUD_SCENES } from './hud.jsx'

/**
 * Full-bleed Ghost in the Shell × Serial Experiments Lain living backdrop:
 * - Bespoke custom artwork (Neo-Tokyo Bridge, Layer 07 Power Lines, Net Dive Cathedral)
 * - Silky GPU-composited 3D mouse optical parallax (disabled on touch / reduced-motion)
 * - Lightweight 30fps diagonal rain & neural filament canvas gently synced to Web Audio energy
 */
export function WiredBackdrop({ active = true, sceneId = 'neotokyo' }) {
  const canvasRef = useRef(null)
  const artRef = useRef(null)
  const scene = HUD_SCENES.find((s) => s.id === sceneId) || HUD_SCENES[0]

  // Subtle 3D optical visor parallax on pointer move (pure GPU transform, zero reflow)
  useEffect(() => {
    if (!active || !scene.src || typeof window === 'undefined') return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    if (window.matchMedia?.('(pointer: coarse)').matches) return
    const el = artRef.current
    if (!el) return

    let tx = 0
    let ty = 0
    let cx = 0
    let cy = 0
    let raf = 0

    const onMove = (e) => {
      tx = ((e.clientX / Math.max(1, window.innerWidth)) - 0.5) * -16
      ty = ((e.clientY / Math.max(1, window.innerHeight)) - 0.5) * -10
      if (!raf) raf = requestAnimationFrame(step)
    }

    const step = () => {
      raf = 0
      cx += (tx - cx) * 0.08
      cy += (ty - cy) * 0.08
      el.style.setProperty('--px', cx.toFixed(2) + 'px')
      el.style.setProperty('--py', cy.toFixed(2) + 'px')
      if (Math.abs(tx - cx) > 0.1 || Math.abs(ty - cy) > 0.1) {
        raf = requestAnimationFrame(step)
      }
    }

    window.addEventListener('pointermove', onMove, { passive: true })
    return () => {
      window.removeEventListener('pointermove', onMove)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [active, scene.src])

  useEffect(() => {
    if (!active || typeof window === 'undefined') return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d', { alpha: true })
    if (!ctx) return

    let width = 0
    let height = 0
    let dpr = 1
    let rafId = 0
    let lastTs = 0

    const drops = Array.from({ length: 44 }, (_, i) => ({
      x: Math.random(),
      y: Math.random(),
      len: 42 + (i % 7) * 18,
      speed: 0.00023 + (i % 5) * 0.00009,
      alpha: 0.05 + (i % 4) * 0.022,
      violet: i % 5 === 0,
    }))
    const nodes = Array.from({ length: 12 }, (_, i) => ({
      x: (i + 0.5) / 12 + (Math.random() - 0.5) * 0.05,
      y: 0.08 + Math.random() * 0.62,
      vx: (Math.random() - 0.5) * 0.00003,
      vy: (Math.random() - 0.5) * 0.00002,
    }))

    const resize = () => {
      dpr = Math.min(1.5, window.devicePixelRatio || 1)
      width = window.innerWidth
      height = window.innerHeight
      canvas.width = Math.floor(width * dpr)
      canvas.height = Math.floor(height * dpr)
      canvas.style.width = width + 'px'
      canvas.style.height = height + 'px'
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()

    const draw = (ts) => {
      rafId = requestAnimationFrame(draw)
      if (document.hidden) return
      const dt = ts - lastTs
      if (dt < 33) return
      const step = Math.min(64, dt || 33)
      lastTs = ts

      const energy = ambientSynth.getEnergy()
      ctx.clearRect(0, 0, width, height)

      if (energy > 0.01) {
        const grad = ctx.createRadialGradient(width * 0.5, 0, 10, width * 0.5, 0, Math.max(width * 0.55, 420))
        grad.addColorStop(0, `rgba(54, 245, 214, ${(0.04 + energy * 0.1).toFixed(3)})`)
        grad.addColorStop(0.55, `rgba(184, 140, 255, ${(0.02 + energy * 0.06).toFixed(3)})`)
        grad.addColorStop(1, 'rgba(5, 10, 16, 0)')
        ctx.fillStyle = grad
        ctx.fillRect(0, 0, width, height * 0.5)
      }

      if (sceneId === 'stealth' || energy > 0.02) {
        ctx.lineWidth = 0.8
        for (let i = 0; i < nodes.length; i++) {
          const a = nodes[i]
          a.x = (a.x + a.vx * step + 1) % 1
          a.y = Math.max(0.05, Math.min(0.75, a.y + a.vy * step))
          const ax = a.x * width
          const ay = a.y * height
          for (let j = i + 1; j < nodes.length; j++) {
            const b = nodes[j]
            const bx = b.x * width
            const by = b.y * height
            const dist = Math.hypot(ax - bx, ay - by)
            if (dist < 220) {
              const lineAlpha = (1 - dist / 220) * (sceneId === 'stealth' ? 0.075 : 0.04 + energy * 0.08)
              ctx.strokeStyle = i % 3 === 0 ? `rgba(184,140,255,${lineAlpha.toFixed(3)})` : `rgba(54,245,214,${lineAlpha.toFixed(3)})`
              ctx.beginPath()
              ctx.moveTo(ax, ay)
              ctx.lineTo(bx, by)
              ctx.stroke()
            }
          }
        }
      }

      // Diagonal rain filaments (gentle rising data particles in Net Dive mode)
      ctx.lineWidth = 1
      const isDive = sceneId === 'dive'
      const windX = isDive ? 0 : -0.14
      for (let i = 0; i < drops.length; i++) {
        const d = drops[i]
        d.y += (isDive ? -1 : 1) * d.speed * step * (1 + energy * 0.85)
        d.x += d.speed * step * windX
        if (!isDive && d.y > 1.08) {
          d.y = -0.08
          d.x = Math.random() * 1.15
        } else if (isDive && d.y < -0.08) {
          d.y = 1.08
          d.x = Math.random()
        }
        if (d.x < -0.05) d.x += 1.1
        const x1 = d.x * width
        const y1 = d.y * height
        const x2 = x1 + d.len * windX
        const y2 = y1 + (isDive ? d.len * 0.55 : d.len)
        const a = d.alpha + energy * 0.06
        ctx.strokeStyle = d.violet ? `rgba(184,140,255,${a.toFixed(3)})` : `rgba(54,245,214,${a.toFixed(3)})`
        ctx.beginPath()
        ctx.moveTo(x1, y1)
        ctx.lineTo(x2, y2)
        ctx.stroke()
      }
    }

    rafId = requestAnimationFrame(draw)
    window.addEventListener('resize', resize, { passive: true })
    return () => {
      cancelAnimationFrame(rafId)
      window.removeEventListener('resize', resize)
    }
  }, [active, sceneId])

  if (!active) return null
  return (
    <div className="wiredSceneRoot" aria-hidden="true">
      {scene.src && (
        <div
          ref={artRef}
          className={'wiredSceneArt scene-' + scene.id}
          style={{ backgroundImage: `url(${scene.src})` }}
        />
      )}
      <div className="wiredSceneVignette" />
      <canvas ref={canvasRef} className="wiredBackdrop" />
    </div>
  )
}
