/**
 * Procedural Web Audio API ambient soundtrack inspired by Ghost in the Shell (1995)
 * and Serial Experiments Lain (1998). Zero external audio files, 100% CSP 'self'-safe.
 */

export const AMBIENT_TRACKS = [
  {
    id: 'nightstalker',
    name: 'Nightstalker',
    subtitle: 'Ghost cyber-choir & Neo-Tokyo rain',
  },
  {
    id: 'wired',
    name: 'Layer 07 · Wired',
    subtitle: '3 AM power-line hum & Hirajoshi bells',
  },
  {
    id: 'section9',
    name: 'Section 9 Flow',
    subtitle: 'Tactical sub-drone & glass arpeggio',
  },
]

const PREF_KEY = 'tw.ambientAudio.v1'

function loadAudioPrefs() {
  try {
    const raw = localStorage.getItem(PREF_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      return {
        track: AMBIENT_TRACKS.some((t) => t.id === parsed?.track) ? parsed.track : 'nightstalker',
        volume: typeof parsed?.volume === 'number' ? Math.max(0.05, Math.min(1, parsed.volume)) : 0.42,
      }
    }
  } catch {}
  return { track: 'nightstalker', volume: 0.42 }
}

function saveAudioPrefs(prefs) {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(prefs))
  } catch {}
}

class AmbientEngine {
  constructor() {
    const prefs = loadAudioPrefs()
    this.ctx = null
    this.master = null
    this.playing = false
    this.track = prefs.track
    this.volume = prefs.volume
    this.nodes = []
    this.timers = []
    this.listeners = new Set()
  }

  getState() {
    return {
      playing: this.playing,
      track: this.track,
      volume: this.volume,
      supported: typeof window !== 'undefined' && Boolean(window.AudioContext || window.webkitAudioContext),
    }
  }

  subscribe(fn) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  emit() {
    const snap = this.getState()
    for (const fn of this.listeners) fn(snap)
  }

  _clearTimers() {
    for (const t of this.timers) clearInterval(t)
    this.timers = []
  }

  _clearNodes() {
    this._clearTimers()
    for (const n of this.nodes) {
      try {
        if (typeof n.stop === 'function') n.stop()
      } catch {}
      try {
        if (typeof n.disconnect === 'function') n.disconnect()
      } catch {}
    }
    this.nodes = []
  }

  _ensureContext() {
    if (typeof window === 'undefined') return null
    const AC = window.AudioContext || window.webkitAudioContext
    if (!AC) return null
    if (!this.ctx) {
      this.ctx = new AC()
      this.master = this.ctx.createGain()
      this.master.gain.value = 0.0001
      this.master.connect(this.ctx.destination)
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {})
    }
    return this.ctx
  }

  _createRainNoise(ctx, dest, gainAmt, freq, q = 0.9) {
    const seconds = 4
    const buf = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate)
    const data = buf.getChannelData(0)
    let last = 0
    for (let i = 0; i < data.length; i++) {
      const white = Math.random() * 2 - 1
      last = (last + 0.03 * white) / 1.03
      data[i] = last * 2.4
    }
    const src = ctx.createBufferSource()
    src.buffer = buf
    src.loop = true
    const filter = ctx.createBiquadFilter()
    filter.type = 'bandpass'
    filter.frequency.value = freq
    filter.Q.value = q
    const g = ctx.createGain()
    g.gain.value = gainAmt
    src.connect(filter)
    filter.connect(g)
    g.connect(dest)
    src.start()
    this.nodes.push(src, filter, g)
  }

  _createEchoBus(ctx, dest, delaySec = 0.58, feedbackAmt = 0.42, wetAmt = 0.38) {
    const input = ctx.createGain()
    const delay = ctx.createDelay(2.0)
    delay.delayTime.value = delaySec
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 1900
    const fb = ctx.createGain()
    fb.gain.value = feedbackAmt
    const wet = ctx.createGain()
    wet.gain.value = wetAmt
    input.connect(dest)
    input.connect(delay)
    delay.connect(lp)
    lp.connect(fb)
    fb.connect(delay)
    lp.connect(wet)
    wet.connect(dest)
    this.nodes.push(input, delay, lp, fb, wet)
    return input
  }

  _triggerChime(ctx, dest, freq, duration = 4.6, peak = 0.055, wave = 'sine') {
    const now = ctx.currentTime
    const osc = ctx.createOscillator()
    const overtone = ctx.createOscillator()
    const g = ctx.createGain()
    osc.type = wave
    osc.frequency.setValueAtTime(freq, now)
    overtone.type = 'sine'
    overtone.frequency.setValueAtTime(freq * 2.004, now)
    const og = ctx.createGain()
    og.gain.value = 0.24
    g.gain.setValueAtTime(0.0001, now)
    g.gain.exponentialRampToValueAtTime(peak, now + 0.06)
    g.gain.exponentialRampToValueAtTime(0.0001, now + duration)
    osc.connect(g)
    overtone.connect(og)
    og.connect(g)
    g.connect(dest)
    osc.start(now)
    overtone.start(now)
    osc.stop(now + duration + 0.1)
    overtone.stop(now + duration + 0.1)
  }

  _startNightstalker(ctx) {
    // Kenji Kawai-inspired D Phrygian/Dorian synth vocal-formant pad + rainy Neo-Tokyo air + In-sen bells
    const bus = this._createEchoBus(ctx, this.master, 0.62, 0.48, 0.42)
    this._createRainNoise(ctx, this.master, 0.038, 720, 0.7)

    // Dual parallel vocal-formant bandpass filters ("oo" -> "ah" breathing)
    const f1 = ctx.createBiquadFilter()
    f1.type = 'bandpass'
    f1.frequency.value = 410
    f1.Q.value = 3.6
    const f2 = ctx.createBiquadFilter()
    f2.type = 'bandpass'
    f2.frequency.value = 980
    f2.Q.value = 4.4

    const lfo = ctx.createOscillator()
    lfo.frequency.value = 0.065
    const lfoG1 = ctx.createGain()
    lfoG1.gain.value = 110
    const lfoG2 = ctx.createGain()
    lfoG2.gain.value = 210
    lfo.connect(lfoG1)
    lfo.connect(lfoG2)
    lfoG1.connect(f1.frequency)
    lfoG2.connect(f2.frequency)
    lfo.start()

    const choirGain = ctx.createGain()
    choirGain.gain.value = 0.14
    f1.connect(choirGain)
    f2.connect(choirGain)
    choirGain.connect(bus)
    this.nodes.push(f1, f2, lfo, lfoG1, lfoG2, choirGain)

    // Sub-bass drone (D2 = 73.42 Hz)
    const sub = ctx.createOscillator()
    sub.type = 'sine'
    sub.frequency.value = 73.42
    const subGain = ctx.createGain()
    subGain.gain.value = 0.12
    sub.connect(subGain)
    subGain.connect(this.master)
    sub.start()
    this.nodes.push(sub, subGain)

    // 3 evolving choral voices
    const chords = [
      [146.83, 220.0, 293.66], // D3, A3, D4
      [146.83, 233.08, 311.13], // D3, Bb3, Eb4 (Phrygian mystique)
      [130.81, 196.0, 293.66], // C3, G3, D4
      [146.83, 220.0, 261.63], // D3, A3, C4
    ]
    const voices = chords[0].map((freq, idx) => {
      const osc = ctx.createOscillator()
      osc.type = idx === 1 ? 'sawtooth' : 'triangle'
      osc.frequency.value = freq
      osc.detune.value = (idx - 1) * 7
      const vg = ctx.createGain()
      vg.gain.value = idx === 1 ? 0.34 : 0.45
      osc.connect(vg)
      vg.connect(f1)
      vg.connect(f2)
      osc.start()
      this.nodes.push(osc, vg)
      return osc
    })

    let chordIdx = 0
    const chordTimer = setInterval(() => {
      if (!this.playing || !this.ctx) return
      chordIdx = (chordIdx + 1) % chords.length
      const now = ctx.currentTime
      chords[chordIdx].forEach((freq, idx) => {
        voices[idx].frequency.setTargetAtTime(freq, now, 1.8)
      })
    }, 9500)

    // Sparse Japanese In-sen scale metallic chimes (D4, Eb4, G4, A4, C5, D5)
    const scale = [293.66, 311.13, 392.0, 440.0, 523.25, 587.33]
    let step = 0
    const bellTimer = setInterval(() => {
      if (!this.playing || !this.ctx) return
      const note = scale[(step * 2 + (step % 3)) % scale.length]
      step += 1
      this._triggerChime(ctx, bus, note, 5.2, 0.048, 'sine')
    }, 4400)
    this.timers.push(chordTimer, bellTimer)
  }

  _startWired(ctx) {
    // Serial Experiments Lain: warm 60Hz/120Hz power-line transformer hum + rain + Hirajoshi bells
    const bus = this._createEchoBus(ctx, this.master, 0.72, 0.52, 0.46)
    this._createRainNoise(ctx, this.master, 0.048, 520, 0.55)

    // Power-line hum (60 Hz + 120 Hz + soft 180 Hz)
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 260
    const humGain = ctx.createGain()
    humGain.gain.value = 0.09
    lp.connect(humGain)
    humGain.connect(this.master)
    this.nodes.push(lp, humGain)

    ;[
      [60, 0.7, 'sine'],
      [120.2, 0.35, 'triangle'],
      [179.7, 0.14, 'sine'],
    ].forEach(([freq, gAmt, type]) => {
      const osc = ctx.createOscillator()
      osc.type = type
      osc.frequency.value = freq
      const g = ctx.createGain()
      g.gain.value = gAmt
      osc.connect(g)
      g.connect(lp)
      osc.start()
      this.nodes.push(osc, g)
    })

    // Lonely ambient pad (A2 + E3)
    const padFilter = ctx.createBiquadFilter()
    padFilter.type = 'lowpass'
    padFilter.frequency.value = 620
    const padGain = ctx.createGain()
    padGain.gain.value = 0.065
    padFilter.connect(padGain)
    padGain.connect(bus)
    this.nodes.push(padFilter, padGain)
    ;[110.0, 164.81, 246.94].forEach((f, i) => {
      const o = ctx.createOscillator()
      o.type = 'triangle'
      o.frequency.value = f
      o.detune.value = (i - 1) * 5
      o.connect(padFilter)
      o.start()
      this.nodes.push(o)
    })

    // Hirajoshi pentatonic chimes (A3, B3, C4, E4, F4, A4, C5)
    const notes = [220.0, 246.94, 261.63, 329.63, 349.23, 440.0, 523.25]
    let k = 0
    const timer = setInterval(() => {
      if (!this.playing || !this.ctx) return
      const n = notes[(k * 3 + 1) % notes.length]
      k += 1
      this._triggerChime(ctx, bus, n, 5.8, 0.044, 'triangle')
    }, 5200)
    this.timers.push(timer)
  }

  _startSection9(ctx) {
    // Deep flow dark-ambient sub + crystalline minimal arpeggio
    const bus = this._createEchoBus(ctx, this.master, 0.46, 0.44, 0.36)
    this._createRainNoise(ctx, this.master, 0.025, 950, 0.85)

    const padLp = ctx.createBiquadFilter()
    padLp.type = 'lowpass'
    padLp.frequency.value = 540
    const padGain = ctx.createGain()
    padGain.gain.value = 0.1
    padLp.connect(padGain)
    padGain.connect(this.master)
    this.nodes.push(padLp, padGain)
    ;[65.41, 98.0, 155.56, 196.0].forEach((f, i) => {
      const o = ctx.createOscillator()
      o.type = i === 0 ? 'sine' : 'triangle'
      o.frequency.value = f
      o.detune.value = (i - 1.5) * 4
      o.connect(padLp)
      o.start()
      this.nodes.push(o)
    })

    // Hypnotic minor-9th arpeggio
    const arp = [261.63, 311.13, 392.0, 466.16, 587.33, 466.16, 392.0, 311.13]
    let idx = 0
    const timer = setInterval(() => {
      if (!this.playing || !this.ctx) return
      this._triggerChime(ctx, bus, arp[idx % arp.length], 2.4, 0.036, 'sine')
      idx += 1
    }, 1350)
    this.timers.push(timer)
  }

  play(trackId) {
    if (trackId && AMBIENT_TRACKS.some((t) => t.id === trackId)) {
      this.track = trackId
    }
    const ctx = this._ensureContext()
    if (!ctx) return
    this._clearNodes()
    this.playing = true
    saveAudioPrefs({ track: this.track, volume: this.volume })

    if (this.track === 'wired') this._startWired(ctx)
    else if (this.track === 'section9') this._startSection9(ctx)
    else this._startNightstalker(ctx)

    const now = ctx.currentTime
    this.master.gain.cancelScheduledValues(now)
    this.master.gain.setValueAtTime(Math.max(0.0001, this.master.gain.value), now)
    this.master.gain.linearRampToValueAtTime(this.volume * 0.75, now + 1.1)
    this.emit()
  }

  stop() {
    this.playing = false
    if (this.ctx && this.master) {
      const now = this.ctx.currentTime
      this.master.gain.cancelScheduledValues(now)
      this.master.gain.setValueAtTime(this.master.gain.value, now)
      this.master.gain.linearRampToValueAtTime(0.0001, now + 0.45)
      setTimeout(() => {
        if (!this.playing) this._clearNodes()
      }, 500)
    } else {
      this._clearNodes()
    }
    this.emit()
  }

  toggle() {
    if (this.playing) this.stop()
    else this.play(this.track)
  }

  setTrack(trackId) {
    if (!AMBIENT_TRACKS.some((t) => t.id === trackId)) return
    this.track = trackId
    saveAudioPrefs({ track: this.track, volume: this.volume })
    if (this.playing) {
      this.play(trackId)
    } else {
      this.emit()
    }
  }

  setVolume(v) {
    this.volume = Math.max(0.05, Math.min(1, Number(v) || 0.4))
    saveAudioPrefs({ track: this.track, volume: this.volume })
    if (this.ctx && this.master && this.playing) {
      this.master.gain.setTargetAtTime(this.volume * 0.75, this.ctx.currentTime, 0.12)
    }
    this.emit()
  }
}

export const ambientSynth = new AmbientEngine()
