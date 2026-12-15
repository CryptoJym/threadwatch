import { useEffect, useRef } from 'react'
import { ambientSynth } from './synth.mjs'

/**
 * Ultra-lightweight Ghost in the Shell × Serial Experiments Lain atmospheric canvas backdrop.
 * - Renders subtle diagonal Neo-Tokyo optic rain filaments + distant Wired power-line telemetry nodes.
 * - Gently reacts to real audio energy from ambientSynth.getEnergy() when the soundtrack is playing.
 * - Throttled to 30fps, pauses automatically when document.hidden or prefers-reduced-motion.
 */
export function WiredBackdrop({ active = true }) {
  const canvasRef = useRef(null)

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

    // Seed deterministic-feeling filaments & neural nodes
    const drops = Array.from({ length: 42 }, (_, i) => ({
      x: Math.random(),
      y: Math.random(),
      len: 48 + (i % 7) * 18,
      speed: 0.00022 + (i % 5) * 0.00009,
      alpha: 0.045 + (i % 4) * 0.022,
      violet: i % 5 === 0,
    }))
    const nodes = Array.from({ length: 14 }, (_, i) => ({
      x: (i + 0.5) / 14 + (Math.random() - 0.5) * 0.05,
      y: 0.08 + Math.random() * 0.62,
      vx: (Math.random() - 0.5) * 0.000035,
      vy: (Math.random() - 0.5) * 0.000025,
      phase: Math.random() * Math.PI * 2,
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
      if (dt < 33) return // ~30fps cap for near-zero CPU/GPU draw
      const step = Math.min(64, dt || 33)
      lastTs = ts

      const energy = ambientSynth.getEnergy()
      ctx.clearRect(0, 0, width, height)

      // Subtle audio-reactive aurora glow at top horizon
      if (energy > 0.01) {
        const grad = ctx.createRadialGradient(width * 0.72, 0, 10, width * 0.72, 0, Math.max(width * 0.55, 420))
        grad.addColorStop(0, `rgba(54, 245, 214, ${(0.04 + energy * 0.09).toFixed(3)})`)
        grad.addColorStop(0.55, `rgba(184, 140, 255, ${(0.02 + energy * 0.06).toFixed(3)})`)
        grad.addColorStop(1, 'rgba(5, 10, 16, 0)')
        ctx.fillStyle = grad
        ctx.fillRect(0, 0, width, height * 0.55)
      }

      // Faint Wired neural constellation lines (subtle depth behind hero)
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
          if (dist < 210) {
            const lineAlpha = (1 - dist / 210) * (0.055 + energy * 0.07)
            ctx.strokeStyle = i % 3 === 0 ? `rgba(184,140,255,${lineAlpha.toFixed(3)})` : `rgba(54,245,214,${lineAlpha.toFixed(3)})`
            ctx.beginPath()
            ctx.moveTo(ax, ay)
            ctx.lineTo(bx, by)
            ctx.stroke()
          }
        }
        const pulse = 0.5 + 0.5 * Math.sin(ts * 0.0014 + a.phase)
        ctx.fillStyle = `rgba(54,245,214,${(0.1 + pulse * 0.14 + energy * 0.18).toFixed(3)})`
        ctx.beginPath()
        ctx.arc(ax, ay, 1.35 + energy * 0.9, 0, Math.PI * 2)
        ctx.fill()
      }

      // Diagonal Neo-Tokyo optic rain filaments
      ctx.lineWidth = 1
      const windX = -0.14
      for (let i = 0; i < drops.length; i++) {
        const d = drops[i]
        d.y += d.speed * step * (1 + energy * 0.85)
        d.x += d.speed * step * windX
        if (d.y > 1.08) {
          d.y = -0.08
          d.x = Math.random() * 1.15
        }
        if (d.x < -0.05) d.x += 1.1
        const x1 = d.x * width
        const y1 = d.y * height
        const x2 = x1 + d.len * windX
        const y2 = y1 + d.len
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
  }, [active])

  if (!active) return null
  return <canvas ref={canvasRef} className="wiredBackdrop" aria-hidden="true" />
}
