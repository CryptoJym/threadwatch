/**
 * Cinema-grade procedural Web Audio API soundstage & UI micro-SFX engine
 * inspired by Ghost in the Shell (Kenji Kawai, 1995) and Serial Experiments Lain (1998).
 *
 * Features:
 * - Procedural 3.4s stereo cathedral convolution reverb (early reflections + frequency-damped tail)
 * - Stereo ping-pong tape delay + warm mastering EQ + soft glue compressor
 * - Real-time AnalyserNode FFT readout for 60fps spectrum & canvas audio reactivity
 * - Lookahead precision Web Audio scheduling (ctx.currentTime, zero JS timer jitter)
 * - 4 compositions: Nightstalker (Cyborg Choir + O-Daiko + Koto), Layer 07 (Wired Hum + Rhodes),
 *   Section 9 (92 BPM Polyrhythmic Deep Flow), and Ghost Protocol (Pure Stereo Rain Sanctuary)
 * - Toggleable cybernetic UI micro-SFX (approve, clear, step, tab, stamp, open)
 *
 * Zero external audio files, 100% CSP 'self'-safe, SSR/Node-safe.
 */

export const AMBIENT_TRACKS = [
  {
    id: 'nightstalker',
    name: 'Nightstalker',
    short: 'Cyborg',
    subtitle: 'Phrased Kenji Kawai choir, O-Daiko taiko, Rin bowl & rain',
    bpm: 64,
    mood: 'D Phrygian · Ceremonial',
  },
  {
    id: 'wired',
    name: 'Layer 07 · Wired',
    short: 'Wired',
    subtitle: '3 AM power-line hum, warm Rhodes & Hirajoshi chimes',
    bpm: 58,
    mood: 'A Hirajoshi · Nocturnal',
  },
  {
    id: 'dive',
    name: 'Net Dive · Abyss',
    short: 'Dive',
    subtitle: 'Sub-aquatic glass cathedral chords & deep sonar pings',
    bpm: 52,
    mood: 'F# Lydian · Cyberspace',
  },
  {
    id: 'section9',
    name: 'Section 9 Flow',
    short: 'Flow',
    subtitle: '92 BPM deep-focus glass marimba, sub-pulse & wide pad',
    bpm: 92,
    mood: 'C Minor 9 · Kinetic',
  },
  {
    id: 'rain',
    name: 'Neo-Tokyo Rain',
    short: 'Rain',
    subtitle: 'Pure stereo night rain sanctuary & distant sub-warmth',
    bpm: 0,
    mood: 'Pure Focus · Zero Melody',
  },
]

const PREF_KEY = 'tw.ambientAudio.v2'
const LEGACY_PREF_KEY = 'tw.ambientAudio.v1'

export function clampVolume(v, fallback = 0.46) {
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(0.04, Math.min(1, n)) : fallback
}

export function clampRain(v, fallback = 0.55) {
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : fallback
}

export function normalizeAudioPrefs(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  return {
    track: AMBIENT_TRACKS.some((t) => t.id === src.track) ? src.track : 'nightstalker',
    volume: clampVolume(src.volume, 0.46),
    rain: clampRain(src.rain, 0.55),
    sfx: src.sfx !== false,
  }
}

function loadAudioPrefs() {
  try {
    const raw = localStorage.getItem(PREF_KEY) || localStorage.getItem(LEGACY_PREF_KEY)
    if (raw) return normalizeAudioPrefs(JSON.parse(raw))
  } catch {}
  return normalizeAudioPrefs(null)
}

function saveAudioPrefs(prefs) {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(normalizeAudioPrefs(prefs)))
  } catch {}
}

/** Synthesize a lush 3.4s stereo diffused cathedral hall impulse response (zero external files). */
function buildCathedralImpulse(ctx, seconds = 3.4, decay = 2.7) {
  const sr = ctx.sampleRate
  const len = Math.floor(sr * seconds)
  const buf = ctx.createBuffer(2, len, sr)
  const preDelay = Math.floor(sr * 0.018)

  // Early reflections (ms, gain, stereo bias)
  const earlies = [
    [0.022, 0.42, -0.45],
    [0.034, 0.36, 0.52],
    [0.049, 0.31, -0.62],
    [0.067, 0.25, 0.48],
    [0.088, 0.21, -0.3],
    [0.114, 0.17, 0.65],
  ]

  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch)
    let lp = 0
    for (let i = preDelay; i < len; i++) {
      const t = (i - preDelay) / (len - preDelay)
      const env = Math.pow(1 - t, decay)
      const white = Math.random() * 2 - 1
      // Progressive high-frequency air absorption as tail decays
      const coeff = 0.28 + 0.52 * (1 - t)
      lp += coeff * (white - lp)
      // Smooth attack over first 18ms of tail
      const onset = Math.min(1, (i - preDelay) / (sr * 0.018))
      data[i] = lp * env * onset * 0.65
    }
    for (const [ms, amp, pan] of earlies) {
      const idx = Math.floor(sr * ms)
      if (idx >= len) continue
      const chGain = ch === 0 ? 1 - Math.max(0, pan) * 0.65 : 1 - Math.max(0, -pan) * 0.65
      data[idx] += amp * chGain * (ch === 0 ? 1 : -0.92)
    }
  }
  return buf
}

/** Synthesize a seamless decorrelated stereo rain/ambience loop buffer (crossfaded loop seam). */
function buildStereoRainBuffer(ctx, seconds = 7) {
  const sr = ctx.sampleRate
  const len = Math.floor(sr * seconds)
  const xfade = Math.floor(sr * 0.45)
  const buf = ctx.createBuffer(2, len, sr)

  for (let ch = 0; ch < 2; ch++) {
    const raw = new Float32Array(len + xfade)
    // Paul Kellet pink-noise approximation for natural rain spectral slope
    let b0 = 0
    let b1 = 0
    let b2 = 0
    let b3 = 0
    let b4 = 0
    let b5 = 0
    let b6 = 0
    for (let i = 0; i < raw.length; i++) {
      const w = Math.random() * 2 - 1
      b0 = 0.99886 * b0 + w * 0.0555179
      b1 = 0.99332 * b1 + w * 0.0750759
      b2 = 0.969 * b2 + w * 0.153852
      b3 = 0.8665 * b3 + w * 0.3104856
      b4 = 0.55 * b4 + w * 0.5329522
      b5 = -0.7616 * b5 - w * 0.016898
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.06
      b6 = w * 0.115926
      raw[i] = pink
    }
    const out = buf.getChannelData(ch)
    for (let i = 0; i < len; i++) {
      if (i < xfade) {
        const a = i / xfade
        out[i] = raw[i] * a + raw[len + i] * (1 - a)
      } else {
        out[i] = raw[i]
      }
    }
  }
  return buf
}

class AmbientEngine {
  constructor() {
    const prefs = loadAudioPrefs()
    this.ctx = null
    this.musicMaster = null
    this.sfxMaster = null
    this.compressor = null
    this.analyser = null
    this.fftData = null
    this.reverbSend = null
    this.delaySend = null
    this.rainBus = null
    this.rainBuffer = null
    this.impulseBuffer = null

    this.playing = false
    this.track = prefs.track
    this.volume = prefs.volume
    this.rain = prefs.rain
    this.sfx = prefs.sfx

    this.nodes = []
    this.timers = []
    this.listeners = new Set()
    this._stopCleanupTimer = null
  }

  getState() {
    return {
      playing: this.playing,
      track: this.track,
      volume: this.volume,
      rain: this.rain,
      sfx: this.sfx,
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

  /** Fill caller-provided float/number array with 0..1 FFT energies (zero-alloc hot loop). */
  getSpectrum(out) {
    if (!out || !out.length) return false
    if (!this.playing || !this.analyser || !this.fftData) {
      for (let i = 0; i < out.length; i++) out[i] = 0
      return false
    }
    this.analyser.getByteFrequencyData(this.fftData)
    const bins = this.fftData.length
    const n = out.length
    for (let i = 0; i < n; i++) {
      // Focus on musically active low-to-upper-mid bins (1 .. bins*0.72)
      const start = Math.floor(1 + (i / n) * (bins * 0.68))
      const end = Math.max(start + 1, Math.floor(1 + ((i + 1) / n) * (bins * 0.68)))
      let sum = 0
      for (let b = start; b < Math.min(bins, end); b++) sum += this.fftData[b]
      const avg = sum / Math.max(1, end - start)
      out[i] = Math.min(1, Math.pow(avg / 210, 1.15))
    }
    return true
  }

  /** Return smoothed 0..1 overall energy for subtle atmospheric backdrop breathing. */
  getEnergy() {
    if (!this.playing || !this.analyser || !this.fftData) return 0
    this.analyser.getByteFrequencyData(this.fftData)
    let sum = 0
    const count = Math.min(18, this.fftData.length)
    for (let i = 1; i < count; i++) sum += this.fftData[i]
    return Math.min(1, sum / (count * 185))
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
    this.rainBus = null
  }

  _ensureContext() {
    if (typeof window === 'undefined') return null
    const AC = window.AudioContext || window.webkitAudioContext
    if (!AC) return null
    if (!this.ctx) {
      const ctx = new AC()
      this.ctx = ctx

      // Master mastering chain: musicMaster -> warm EQ -> glue compressor -> analyser -> speakers
      const lowShelf = ctx.createBiquadFilter()
      lowShelf.type = 'lowshelf'
      lowShelf.frequency.value = 115
      lowShelf.gain.value = 2.6

      const airShelf = ctx.createBiquadFilter()
      airShelf.type = 'highshelf'
      airShelf.frequency.value = 7200
      airShelf.gain.value = 1.6

      const comp = ctx.createDynamicsCompressor()
      comp.threshold.value = -15
      comp.knee.value = 18
      comp.ratio.value = 3.2
      comp.attack.value = 0.012
      comp.release.value = 0.22

      const analyser = ctx.createAnalyser()
      analyser.fftSize = 64
      analyser.smoothingTimeConstant = 0.82
      this.fftData = new Uint8Array(analyser.frequencyBinCount)

      const musicMaster = ctx.createGain()
      musicMaster.gain.value = 0.0001

      const sfxMaster = ctx.createGain()
      sfxMaster.gain.value = 0.55

      // Global cathedral convolution reverb bus
      this.impulseBuffer = buildCathedralImpulse(ctx, 3.4, 2.75)
      const reverbSend = ctx.createGain()
      reverbSend.gain.value = 1
      const convolver = ctx.createConvolver()
      convolver.buffer = this.impulseBuffer
      const revHp = ctx.createBiquadFilter()
      revHp.type = 'highpass'
      revHp.frequency.value = 150
      const revLp = ctx.createBiquadFilter()
      revLp.type = 'lowpass'
      revLp.frequency.value = 4600
      const revReturn = ctx.createGain()
      revReturn.gain.value = 0.62

      reverbSend.connect(convolver)
      convolver.connect(revHp)
      revHp.connect(revLp)
      revLp.connect(revReturn)
      revReturn.connect(musicMaster)

      // Global stereo ping-pong tape delay bus
      const delaySend = ctx.createGain()
      delaySend.gain.value = 1
      const delayL = ctx.createDelay(2.0)
      const delayR = ctx.createDelay(2.0)
      delayL.delayTime.value = 0.48
      delayR.delayTime.value = 0.72
      const dlpL = ctx.createBiquadFilter()
      const dlpR = ctx.createBiquadFilter()
      dlpL.type = 'lowpass'
      dlpR.type = 'lowpass'
      dlpL.frequency.value = 1900
      dlpR.frequency.value = 1650
      const fbL = ctx.createGain()
      const fbR = ctx.createGain()
      fbL.gain.value = 0.36
      fbR.gain.value = 0.36
      const panL = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain()
      const panR = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain()
      if (panL.pan) panL.pan.value = -0.58
      if (panR.pan) panR.pan.value = 0.58
      const dReturn = ctx.createGain()
      dReturn.gain.value = 0.42

      delaySend.connect(delayL)
      delayL.connect(dlpL)
      dlpL.connect(panL)
      panL.connect(dReturn)
      dlpL.connect(fbL)
      fbL.connect(delayR)
      delayR.connect(dlpR)
      dlpR.connect(panR)
      panR.connect(dReturn)
      dlpR.connect(fbR)
      fbR.connect(delayL)
      dReturn.connect(musicMaster)
      dReturn.connect(reverbSend)

      musicMaster.connect(lowShelf)
      lowShelf.connect(airShelf)
      airShelf.connect(comp)
      sfxMaster.connect(comp)
      comp.connect(analyser)
      analyser.connect(ctx.destination)

      this.musicMaster = musicMaster
      this.sfxMaster = sfxMaster
      this.compressor = comp
      this.analyser = analyser
      this.reverbSend = reverbSend
      this.delaySend = delaySend
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {})
    }
    return this.ctx
  }

  _panNode(ctx, pan = 0) {
    if (typeof ctx.createStereoPanner === 'function') {
      const p = ctx.createStereoPanner()
      p.pan.value = Math.max(-1, Math.min(1, pan))
      return p
    }
    return ctx.createGain()
  }

  /** Multi-layer stereo rain bed with adjustable user rain level. */
  _attachStereoRain(ctx, baseLevel = 0.32, brightFreq = 2200) {
    if (!this.rainBuffer) this.rainBuffer = buildStereoRainBuffer(ctx, 7)
    const src = ctx.createBufferSource()
    src.buffer = this.rainBuffer
    src.loop = true

    // Warm city rain rumble layer
    const warmLp = ctx.createBiquadFilter()
    warmLp.type = 'lowpass'
    warmLp.frequency.value = 540
    const warmGain = ctx.createGain()
    warmGain.gain.value = 0.65

    // High mist / raindrop sheen layer with slow stereo wind swell
    const mistBp = ctx.createBiquadFilter()
    mistBp.type = 'bandpass'
    mistBp.frequency.value = brightFreq
    mistBp.Q.value = 0.75
    const mistGain = ctx.createGain()
    mistGain.gain.value = 0.38

    const swell = ctx.createOscillator()
    swell.frequency.value = 0.055
    const swellDepth = ctx.createGain()
    swellDepth.gain.value = 480
    swell.connect(swellDepth)
    swellDepth.connect(mistBp.frequency)
    swell.start()

    const rainBus = ctx.createGain()
    rainBus.gain.value = Math.max(0.0001, baseLevel * this.rain)
    this.rainBus = { node: rainBus, baseLevel }

    src.connect(warmLp)
    warmLp.connect(warmGain)
    warmGain.connect(rainBus)

    src.connect(mistBp)
    mistBp.connect(mistGain)
    mistGain.connect(rainBus)

    rainBus.connect(this.musicMaster)
    const rainRev = ctx.createGain()
    rainRev.gain.value = 0.22
    rainBus.connect(rainRev)
    rainRev.connect(this.reverbSend)

    src.start()
    this.nodes.push(src, warmLp, warmGain, mistBp, mistGain, swell, swellDepth, rainBus, rainRev)
  }

  /** Ceremonial Japanese O-Daiko taiko drum hit (pitched membrane sweep + woody click + cathedral bloom). */
  _scheduleTaiko(ctx, at, accent = 1.0) {
    const body = ctx.createOscillator()
    body.type = 'sine'
    body.frequency.setValueAtTime(106 * (0.97 + Math.random() * 0.06), at)
    body.frequency.exponentialRampToValueAtTime(45.5, at + 0.24)
    body.frequency.exponentialRampToValueAtTime(38, at + 1.15)

    const bodyGain = ctx.createGain()
    bodyGain.gain.setValueAtTime(0.0001, at)
    bodyGain.gain.linearRampToValueAtTime(0.32 * accent, at + 0.012)
    bodyGain.gain.exponentialRampToValueAtTime(0.0001, at + 1.4)

    // Warm overtone punch
    const punch = ctx.createOscillator()
    punch.type = 'triangle'
    punch.frequency.setValueAtTime(195, at)
    punch.frequency.exponentialRampToValueAtTime(72, at + 0.11)
    const punchGain = ctx.createGain()
    punchGain.gain.setValueAtTime(0.0001, at)
    punchGain.gain.linearRampToValueAtTime(0.11 * accent, at + 0.006)
    punchGain.gain.exponentialRampToValueAtTime(0.0001, at + 0.22)

    const revTap = ctx.createGain()
    revTap.gain.value = 0.65

    body.connect(bodyGain)
    punch.connect(punchGain)
    bodyGain.connect(this.musicMaster)
    bodyGain.connect(revTap)
    punchGain.connect(this.musicMaster)
    punchGain.connect(revTap)
    revTap.connect(this.reverbSend)

    body.start(at)
    punch.start(at)
    body.stop(at + 1.5)
    punch.stop(at + 0.3)
  }

  /** Metallic In-sen temple bell / plucked koto harmonic voice with stereo pan & reverb/delay sends. */
  _scheduleBellKoto(ctx, at, freq, { dur = 4.2, gain = 0.065, pan = 0, bright = 2.756, delayAmt = 0.45 } = {}) {
    const carrier = ctx.createOscillator()
    const mod = ctx.createOscillator()
    const modGain = ctx.createGain()
    const overtone = ctx.createOscillator()
    const overtoneGain = ctx.createGain()
    const env = ctx.createGain()
    const panner = this._panNode(ctx, pan)

    carrier.type = 'sine'
    carrier.frequency.setValueAtTime(freq, at)

    // Metallic FM shimmer that decays rapidly after initial pluck/strike
    mod.type = 'sine'
    mod.frequency.setValueAtTime(freq * bright, at)
    modGain.gain.setValueAtTime(freq * 1.15, at)
    modGain.gain.exponentialRampToValueAtTime(0.5, at + Math.min(0.9, dur * 0.35))
    mod.connect(modGain)
    modGain.connect(carrier.frequency)

    // Pure octave harmonic tail
    overtone.type = 'triangle'
    overtone.frequency.setValueAtTime(freq * 2.002, at)
    overtoneGain.gain.setValueAtTime(0.0001, at)
    overtoneGain.gain.linearRampToValueAtTime(gain * 0.24, at + 0.014)
    overtoneGain.gain.exponentialRampToValueAtTime(0.0001, at + dur * 0.55)

    env.gain.setValueAtTime(0.0001, at)
    env.gain.linearRampToValueAtTime(gain, at + 0.012)
    env.gain.exponentialRampToValueAtTime(0.0001, at + dur)

    const revTap = ctx.createGain()
    revTap.gain.value = 0.72
    const delTap = ctx.createGain()
    delTap.gain.value = delayAmt

    carrier.connect(env)
    overtone.connect(overtoneGain)
    overtoneGain.connect(panner)
    env.connect(panner)
    panner.connect(this.musicMaster)
    panner.connect(revTap)
    panner.connect(delTap)
    revTap.connect(this.reverbSend)
    delTap.connect(this.delaySend)

    carrier.start(at)
    mod.start(at)
    overtone.start(at)
    carrier.stop(at + dur + 0.15)
    mod.stop(at + dur + 0.15)
    overtone.stop(at + dur + 0.15)
  }

  /** Warm FM Rhodes / electric piano chord voice for Layer 07 · Wired. */
  _scheduleRhodesChord(ctx, at, freqs, dur = 6.2, gain = 0.042) {
    freqs.forEach((freq, idx) => {
      const pan = freqs.length > 1 ? -0.45 + (idx / (freqs.length - 1)) * 0.9 : 0
      const start = at + idx * 0.045 // subtle human arpeggiated roll
      const carrier = ctx.createOscillator()
      const tine = ctx.createOscillator()
      const tineGain = ctx.createGain()
      const env = ctx.createGain()
      const panner = this._panNode(ctx, pan)

      carrier.type = 'sine'
      carrier.frequency.setValueAtTime(freq, start)

      tine.type = 'sine'
      tine.frequency.setValueAtTime(freq * 4.0, start)
      tineGain.gain.setValueAtTime(freq * 0.85, start)
      tineGain.gain.exponentialRampToValueAtTime(0.1, start + 0.42)
      tine.connect(tineGain)
      tineGain.connect(carrier.frequency)

      env.gain.setValueAtTime(0.0001, start)
      env.gain.linearRampToValueAtTime(gain, start + 0.035)
      env.gain.exponentialRampToValueAtTime(gain * 0.42, start + dur * 0.45)
      env.gain.exponentialRampToValueAtTime(0.0001, start + dur)

      const revTap = ctx.createGain()
      revTap.gain.value = 0.62
      const delTap = ctx.createGain()
      delTap.gain.value = 0.34

      carrier.connect(env)
      env.connect(panner)
      panner.connect(this.musicMaster)
      panner.connect(revTap)
      panner.connect(delTap)
      revTap.connect(this.reverbSend)
      delTap.connect(this.delaySend)

      carrier.start(start)
      tine.start(start)
      carrier.stop(start + dur + 0.12)
      tine.stop(start + dur + 0.12)
    })
  }

  /** Crystalline glass marimba strike for Section 9 · Deep Flow. */
  _scheduleGlassMarimba(ctx, at, freq, { dur = 1.65, gain = 0.055, pan = 0 } = {}) {
    const o1 = ctx.createOscillator()
    const o2 = ctx.createOscillator()
    const g1 = ctx.createGain()
    const g2 = ctx.createGain()
    const panner = this._panNode(ctx, pan)

    o1.type = 'sine'
    o1.frequency.setValueAtTime(freq, at)
    o2.type = 'sine'
    o2.frequency.setValueAtTime(freq * 3.98, at)

    g1.gain.setValueAtTime(0.0001, at)
    g1.gain.linearRampToValueAtTime(gain, at + 0.008)
    g1.gain.exponentialRampToValueAtTime(0.0001, at + dur)

    g2.gain.setValueAtTime(0.0001, at)
    g2.gain.linearRampToValueAtTime(gain * 0.22, at + 0.005)
    g2.gain.exponentialRampToValueAtTime(0.0001, at + 0.19)

    const delTap = ctx.createGain()
    delTap.gain.value = 0.52
    const revTap = ctx.createGain()
    revTap.gain.value = 0.42

    o1.connect(g1)
    o2.connect(g2)
    g1.connect(panner)
    g2.connect(panner)
    panner.connect(this.musicMaster)
    panner.connect(delTap)
    panner.connect(revTap)
    delTap.connect(this.delaySend)
    revTap.connect(this.reverbSend)

    o1.start(at)
    o2.start(at)
    o1.stop(at + dur + 0.1)
    o2.stop(at + 0.25)
  }

  /** Warm filtered sub-bass pulse for Section 9 · Deep Flow. */
  _scheduleSubPulse(ctx, at, freq, dur = 0.85, gain = 0.14) {
    const osc = ctx.createOscillator()
    const osc2 = ctx.createOscillator()
    const lp = ctx.createBiquadFilter()
    const env = ctx.createGain()

    osc.type = 'sine'
    osc.frequency.setValueAtTime(freq, at)
    osc2.type = 'triangle'
    osc2.frequency.setValueAtTime(freq * 2, at)

    lp.type = 'lowpass'
    lp.frequency.setValueAtTime(240, at)
    lp.frequency.exponentialRampToValueAtTime(110, at + dur)

    env.gain.setValueAtTime(0.0001, at)
    env.gain.linearRampToValueAtTime(gain, at + 0.028)
    env.gain.exponentialRampToValueAtTime(0.0001, at + dur)

    osc.connect(lp)
    osc2.connect(lp)
    lp.connect(env)
    env.connect(this.musicMaster)

    osc.start(at)
    osc2.start(at)
    osc.stop(at + dur + 0.08)
    osc2.stop(at + dur + 0.08)
  }

  /** Authentic Japanese Rin bronze temple singing bowl (true inharmonic partials + gentle beating). */
  _scheduleRinBowl(ctx, at, freq, { dur = 7.5, gain = 0.052, pan = 0 } = {}) {
    const partials = [
      [1.0, 1.0, dur],
      [1.0035, 0.55, dur * 0.92], // slow metallic shimmer beating
      [2.756, 0.36, dur * 0.58],
      [5.404, 0.14, dur * 0.32],
    ]
    const panner = this._panNode(ctx, pan)
    const revTap = ctx.createGain()
    revTap.gain.value = 0.85
    panner.connect(this.musicMaster)
    panner.connect(revTap)
    revTap.connect(this.reverbSend)

    for (const [ratio, amp, pDur] of partials) {
      const osc = ctx.createOscillator()
      const env = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq * ratio, at)
      env.gain.setValueAtTime(0.0001, at)
      env.gain.linearRampToValueAtTime(gain * amp, at + 0.015)
      env.gain.exponentialRampToValueAtTime(0.0001, at + pDur)
      osc.connect(env)
      env.connect(panner)
      osc.start(at)
      osc.stop(at + pDur + 0.12)
    }
  }

  /** Haunting Bulgarian/Japanese syllabic vocal chant phrase through resonant formant filters. */
  _scheduleChoirPhrase(ctx, at, freqs, { dur = 3.2, gain = 0.048, pan = 0, vowel = [640, 1220] } = {}) {
    const f1 = ctx.createBiquadFilter()
    f1.type = 'bandpass'
    f1.frequency.setValueAtTime(vowel[0], at)
    f1.frequency.linearRampToValueAtTime(vowel[0] * 0.86, at + dur)
    f1.Q.value = 5.2

    const f2 = ctx.createBiquadFilter()
    f2.type = 'bandpass'
    f2.frequency.setValueAtTime(vowel[1], at)
    f2.frequency.linearRampToValueAtTime(vowel[1] * 0.82, at + dur)
    f2.Q.value = 6.0

    const env = ctx.createGain()
    env.gain.setValueAtTime(0.0001, at)
    env.gain.linearRampToValueAtTime(gain, at + 0.24)
    env.gain.setValueAtTime(gain * 0.92, at + dur * 0.62)
    env.gain.exponentialRampToValueAtTime(0.0001, at + dur)

    const panner = this._panNode(ctx, pan)
    const revTap = ctx.createGain()
    revTap.gain.value = 0.92
    f1.connect(env)
    f2.connect(env)
    env.connect(panner)
    panner.connect(this.musicMaster)
    panner.connect(revTap)
    revTap.connect(this.reverbSend)

    freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator()
      osc.type = 'sawtooth'
      // Subtle pitch scoop into note like real Eastern/Japanese choral singing
      osc.frequency.setValueAtTime(freq * 0.988, at)
      osc.frequency.exponentialRampToValueAtTime(freq, at + 0.14)
      osc.detune.value = (idx - 0.5) * 8

      const vib = ctx.createOscillator()
      vib.frequency.value = 5.4 + idx * 0.25
      const vibG = ctx.createGain()
      vibG.gain.setValueAtTime(0.5, at)
      vibG.gain.linearRampToValueAtTime(7.5, at + dur * 0.45)
      vib.connect(vibG)
      vibG.connect(osc.detune)

      const og = ctx.createGain()
      og.gain.value = 0.55
      osc.connect(og)
      og.connect(f1)
      og.connect(f2)
      osc.start(at)
      vib.start(at)
      osc.stop(at + dur + 0.15)
      vib.stop(at + dur + 0.15)
    })
  }

  /** Lookahead precision scheduler helper (runs 100ms tick, schedules 0.32s ahead). */
  _startScheduler(ctx, stepSec, onStep) {
    let nextTime = ctx.currentTime + 0.08
    let step = 0
    const lookahead = 0.32
    const tick = () => {
      if (!this.playing || !this.ctx) return
      while (nextTime < ctx.currentTime + lookahead) {
        onStep(step, nextTime)
        step += 1
        nextTime += stepSec
      }
    }
    tick()
    const id = setInterval(tick, 95)
    this.timers.push(id)
  }

  /** Track 1: Nightstalker — Ghost in the Shell (Kenji Kawai Cyborg Choir + O-Daiko + In-sen Koto). */
  _startNightstalker(ctx) {
    this._attachStereoRain(ctx, 0.28, 2100)

    // 3-formant vocal filter bank morphing slowly between haunting choir vowels ("ah", "oo", "oh", "eh")
    const vowels = [
      [620, 1180, 2520], // open "ah"
      [340, 820, 2240], // deep "oo"
      [480, 960, 2400], // resonant "oh"
      [530, 1720, 2550], // ethereal "eh"
    ]
    const formants = vowels[0].map((freq, idx) => {
      const f = ctx.createBiquadFilter()
      f.type = 'bandpass'
      f.frequency.value = freq
      f.Q.value = idx === 0 ? 4.4 : idx === 1 ? 5.2 : 6.0
      return f
    })

    const choirBus = ctx.createGain()
    choirBus.gain.value = 0.165
    const choirRev = ctx.createGain()
    choirRev.gain.value = 0.88
    formants.forEach((f, idx) => {
      const fg = ctx.createGain()
      fg.gain.value = idx === 0 ? 1.0 : idx === 1 ? 0.68 : 0.28
      f.connect(fg)
      fg.connect(choirBus)
      this.nodes.push(f, fg)
    })
    choirBus.connect(this.musicMaster)
    choirBus.connect(choirRev)
    choirRev.connect(this.reverbSend)
    this.nodes.push(choirBus, choirRev)

    // Deep resonant sub-drone (D2 = 73.42 Hz) with slow organic breath
    const sub = ctx.createOscillator()
    sub.type = 'sine'
    sub.frequency.value = 73.42
    const subGain = ctx.createGain()
    subGain.gain.value = 0.115
    sub.connect(subGain)
    subGain.connect(this.musicMaster)
    sub.start()
    this.nodes.push(sub, subGain)

    // 4-part Bulgarian/Japanese modal choral voices (dual detuned oscillators + natural vibrato)
    const chords = [
      [146.83, 220.0, 293.66, 349.23], // Dm (D3, A3, D4, F4)
      [146.83, 233.08, 311.13, 440.0], // EbMaj7/D (Phrygian mystique)
      [130.81, 196.0, 293.66, 392.0], // Csus2
      [146.83, 220.0, 261.63, 329.63], // Dm9
      [116.54, 174.61, 261.63, 349.23], // BbMaj9
      [110.0, 164.81, 220.0, 293.66], // A7sus4
      [130.81, 196.0, 233.08, 349.23], // Cm11
      [146.83, 220.0, 293.66, 440.0], // D5 open cathedral fifth
    ]
    const pans = [-0.55, -0.18, 0.22, 0.55]
    const voices = chords[0].map((freq, idx) => {
      const o1 = ctx.createOscillator()
      const o2 = ctx.createOscillator()
      o1.type = 'sawtooth'
      o2.type = 'triangle'
      o1.frequency.value = freq
      o2.frequency.value = freq
      o1.detune.value = -5.5 + idx * 1.4
      o2.detune.value = 6.2 - idx * 1.1

      // Natural vocal vibrato
      const vib = ctx.createOscillator()
      vib.frequency.value = 4.9 + idx * 0.22
      const vibGain = ctx.createGain()
      vibGain.gain.value = 3.2
      vib.connect(vibGain)
      vibGain.connect(o1.detune)
      vibGain.connect(o2.detune)
      vib.start()

      const vg = ctx.createGain()
      vg.gain.value = idx === 0 ? 0.34 : idx === 3 ? 0.24 : 0.3
      const panner = this._panNode(ctx, pans[idx])
      o1.connect(vg)
      o2.connect(vg)
      vg.connect(panner)
      formants.forEach((f) => panner.connect(f))
      o1.start()
      o2.start()
      this.nodes.push(o1, o2, vib, vibGain, vg, panner)
      return { o1, o2 }
    })

    // Japanese In-sen / Miyako-bushi melody bank (D4, Eb4, G4, A4, C5, D5, Eb5, G5)
    const motif = [293.66, 311.13, 392.0, 440.0, 523.25, 587.33, 440.0, 311.13, 392.0, 293.66, 622.25, 587.33]
    const beatSec = 60 / 64 // 64 BPM ceremonial pulse (~0.9375s/beat)

    this._startScheduler(ctx, beatSec, (step, at) => {
      // Morph chord + choir vowel every 8 beats (~7.5s)
      if (step % 8 === 0) {
        const ci = Math.floor(step / 8) % chords.length
        const chord = chords[ci]
        const vowel = vowels[ci % vowels.length]
        chord.forEach((freq, i) => {
          voices[i].o1.frequency.setTargetAtTime(freq, at, 1.35)
          voices[i].o2.frequency.setTargetAtTime(freq, at, 1.35)
        })
        vowel.forEach((vf, i) => {
          formants[i].frequency.setTargetAtTime(vf, at, 1.6)
        })
        sub.frequency.setTargetAtTime(chord[0] * 0.5, at, 1.4)
      }

      // Ceremonial O-Daiko Taiko pulse + Rin temple singing bowl on bar 1
      const barBeat = step % 16
      if (barBeat === 0) {
        this._scheduleTaiko(ctx, at, 1.0)
        if (step % 32 === 0) {
          this._scheduleRinBowl(ctx, at + 0.04, 587.33, { dur: 7.8, gain: 0.042, pan: -0.25 })
        }
      } else if (barBeat === 6) this._scheduleTaiko(ctx, at, 0.52)
      else if (barBeat === 8) this._scheduleTaiko(ctx, at, 0.85)
      else if (barBeat === 14) this._scheduleTaiko(ctx, at, 0.44)
      else if (barBeat === 15) this._scheduleTaiko(ctx, at + beatSec * 0.5, 0.36)

      // Haunting phrased 2-part Bulgarian/Japanese vocal chant melody (Making of Cyborg spirit)
      const chantPhrases = [
        [293.66, 440.0], // D4 + A4
        [311.13, 440.0], // Eb4 + A4 (Phrygian tension)
        [392.0, 523.25], // G4 + C5
        [293.66, 392.0], // D4 + G4
      ]
      if (barBeat === 1 || barBeat === 9) {
        const phrase = chantPhrases[(Math.floor(step / 8) + (barBeat === 9 ? 1 : 0)) % chantPhrases.length]
        this._scheduleChoirPhrase(ctx, at, phrase, {
          dur: beatSec * 3.4,
          gain: 0.056,
          pan: barBeat === 1 ? -0.22 : 0.24,
          vowel: barBeat === 1 ? [660, 1240] : [420, 920],
        })
      }

      // Sparse shimmering In-sen koto / temple bell notes
      if (barBeat === 2 || barBeat === 5 || barBeat === 10 || barBeat === 13) {
        const note = motif[(Math.floor(step / 3) + barBeat) % motif.length]
        const pan = ((step % 5) - 2) * 0.28
        this._scheduleBellKoto(ctx, at, note, {
          dur: 4.8,
          gain: barBeat === 2 ? 0.058 : 0.044,
          pan,
          bright: barBeat === 10 ? 3.0 : 2.756,
        })
      }
    })
  }

  /** Track 2: Layer 07 · Wired — Serial Experiments Lain 3 AM Power-Line Hum + Rhodes + Hirajoshi Chimes. */
  _startWired(ctx) {
    this._attachStereoRain(ctx, 0.36, 1650)

    // Authentic 3 AM suburban power-line hum (60Hz + 120.1Hz + 180Hz) with subtle EM drift
    const humLp = ctx.createBiquadFilter()
    humLp.type = 'lowpass'
    humLp.frequency.value = 240
    const humGain = ctx.createGain()
    humGain.gain.value = 0.072

    const humLfo = ctx.createOscillator()
    humLfo.frequency.value = 0.16
    const humLfoGain = ctx.createGain()
    humLfoGain.gain.value = 0.014
    humLfo.connect(humLfoGain)
    humLfoGain.connect(humGain.gain)
    humLfo.start()

    humLp.connect(humGain)
    humGain.connect(this.musicMaster)
    this.nodes.push(humLp, humGain, humLfo, humLfoGain)

    ;[
      [60.0, 0.72, 'sine'],
      [120.14, 0.34, 'triangle'],
      [179.85, 0.11, 'sine'],
    ].forEach(([freq, amp, type]) => {
      const o = ctx.createOscillator()
      o.type = type
      o.frequency.value = freq
      const g = ctx.createGain()
      g.gain.value = amp
      o.connect(g)
      g.connect(humLp)
      o.start()
      this.nodes.push(o, g)
    })

    // Soft nostalgic ambient pad underneath
    const padLp = ctx.createBiquadFilter()
    padLp.type = 'lowpass'
    padLp.frequency.value = 580
    const padGain = ctx.createGain()
    padGain.gain.value = 0.058
    const padRev = ctx.createGain()
    padRev.gain.value = 0.75
    padLp.connect(padGain)
    padGain.connect(this.musicMaster)
    padGain.connect(padRev)
    padRev.connect(this.reverbSend)
    this.nodes.push(padLp, padGain, padRev)

    const padVoices = [110.0, 164.81, 246.94].map((f, i) => {
      const o = ctx.createOscillator()
      o.type = 'triangle'
      o.frequency.value = f
      o.detune.value = (i - 1) * 5.5
      o.connect(padLp)
      o.start()
      this.nodes.push(o)
      return o
    })

    // Melancholic Lain Rhodes chord progression (Am9 -> Fmaj7#11 -> Dm9 -> Em11)
    const progressions = [
      [220.0, 261.63, 329.63, 392.0, 493.88], // Am9
      [174.61, 220.0, 261.63, 329.63, 493.88], // Fmaj7#11
      [146.83, 220.0, 261.63, 329.63, 349.23], // Dm9
      [164.81, 246.94, 293.66, 392.0, 440.0], // Em11
    ]
    const padRoots = [
      [110.0, 164.81, 246.94],
      [87.31, 130.81, 220.0],
      [73.42, 146.83, 220.0],
      [82.41, 123.47, 196.0],
    ]
    // Hirajoshi scale chimes (A4, B4, C5, E5, F5, A5, C6)
    const chimes = [440.0, 493.88, 523.25, 659.25, 698.46, 880.0, 1046.5]
    const beatSec = 60 / 58 // slow 58 BPM late-night drift

    this._startScheduler(ctx, beatSec, (step, at) => {
      const bar = step % 8
      if (bar === 0) {
        const ci = Math.floor(step / 8) % progressions.length
        this._scheduleRhodesChord(ctx, at, progressions[ci], 7.4, 0.038)
        padRoots[ci].forEach((f, idx) => padVoices[idx].frequency.setTargetAtTime(f, at, 1.8))
      }
      if (bar === 3 || bar === 6) {
        const n = chimes[(step * 3 + bar) % chimes.length]
        this._scheduleBellKoto(ctx, at, n, {
          dur: 5.4,
          gain: 0.032,
          pan: bar === 3 ? -0.52 : 0.54,
          bright: 2.0,
          delayAmt: 0.62,
        })
      }
    })
  }

  /** Track 3: Section 9 · Deep Flow — 92 BPM Polyrhythmic Glass Marimba + Sub Pulse + Silky Pad. */
  _startSection9(ctx) {
    this._attachStereoRain(ctx, 0.18, 2800)

    // Wide analog stereo pad with breathing lowpass filter
    const padLp = ctx.createBiquadFilter()
    padLp.type = 'lowpass'
    padLp.frequency.value = 620
    padLp.Q.value = 1.1

    const sweep = ctx.createOscillator()
    sweep.frequency.value = 0.045
    const sweepGain = ctx.createGain()
    sweepGain.gain.value = 340
    sweep.connect(sweepGain)
    sweepGain.connect(padLp.frequency)
    sweep.start()

    const padGain = ctx.createGain()
    padGain.gain.value = 0.088
    const padRev = ctx.createGain()
    padRev.gain.value = 0.58
    padLp.connect(padGain)
    padGain.connect(this.musicMaster)
    padGain.connect(padRev)
    padRev.connect(this.reverbSend)
    this.nodes.push(padLp, sweep, sweepGain, padGain, padRev)

    const padChords = [
      [130.81, 155.56, 196.0, 233.08], // Cm7
      [103.83, 155.56, 196.0, 261.63], // AbMaj7
      [116.54, 174.61, 233.08, 293.66], // Bb6/9
      [98.0, 146.83, 196.0, 233.08], // Gm7
    ]
    const padOscs = padChords[0].map((f, i) => {
      const o = ctx.createOscillator()
      o.type = i === 0 ? 'sine' : 'triangle'
      o.frequency.value = f
      o.detune.value = (i - 1.5) * 6.5
      const pan = this._panNode(ctx, (i - 1.5) * 0.35)
      o.connect(pan)
      pan.connect(padLp)
      o.start()
      this.nodes.push(o, pan)
      return o
    })

    // 92 BPM eighth-note step (~0.326s)
    const stepSec = 60 / 92 / 2
    const bassRoots = [65.41, 51.91, 58.27, 49.0] // C2, Ab1, Bb1, G1
    const arpScale = [261.63, 293.66, 311.13, 392.0, 466.16, 523.25, 587.33, 622.25]
    // 12-step polyrhythmic motif over 16-step bar (creates hypnotic evolving Steve Reich / Ghost flow)
    const pattern = [0, 3, 4, 2, 5, 3, 6, 4, 1, 5, 7, 3]

    this._startScheduler(ctx, stepSec, (step, at) => {
      const chordIdx = Math.floor(step / 32) % padChords.length
      if (step % 32 === 0) {
        padChords[chordIdx].forEach((f, i) => padOscs[i].frequency.setTargetAtTime(f, at, 1.1))
      }

      // Warm sub-bass pulse on steps 0, 6, 8, 14 of each 16-step bar
      const barStep = step % 16
      if (barStep === 0 || barStep === 6 || barStep === 8 || barStep === 14) {
        this._scheduleSubPulse(ctx, at, bassRoots[chordIdx], barStep === 0 ? 0.92 : 0.56, barStep === 0 ? 0.16 : 0.11)
      }

      // Polyrhythmic crystalline glass marimba
      if (step % 2 === 0) {
        const idx = pattern[Math.floor(step / 2) % pattern.length]
        const freq = arpScale[idx]
        const accent = step % 6 === 0 ? 0.056 : 0.036
        const pan = Math.sin(step * 0.45) * 0.55
        this._scheduleGlassMarimba(ctx, at, freq, { dur: 1.5, gain: accent, pan })
      }
    })
  }

  /** Track 4: Neo-Tokyo Rain — Pure stereo night rain sanctuary + soft droplets + whisper sub. */
  _startRainSanctuary(ctx) {
    this._attachStereoRain(ctx, Math.max(0.42, 0.58 * Math.max(0.5, this.rain)), 2500)

    const warmSub = ctx.createOscillator()
    warmSub.type = 'sine'
    warmSub.frequency.value = 73.42
    const subGain = ctx.createGain()
    subGain.gain.value = 0.042
    warmSub.connect(subGain)
    subGain.connect(this.musicMaster)
    warmSub.start()
    this.nodes.push(warmSub, subGain)

    // Delicate occasional rain-droplet glass harmonic sparkles
    const drops = [587.33, 659.25, 783.99, 880.0, 1046.5]
    this._startScheduler(ctx, 2.4, (step, at) => {
      if ((step + 1) % 3 === 0 || Math.random() < 0.35) {
        const f = drops[Math.floor(Math.random() * drops.length)]
        this._scheduleGlassMarimba(ctx, at + Math.random() * 0.8, f, {
          dur: 1.9,
          gain: 0.018,
          pan: Math.random() * 1.4 - 0.7,
        })
      }
    })
  }

  /** Track 5: Net Dive · Abyss — Sub-aquatic cyberspace cathedral chords & sonar harmonics. */
  _startNetDive(ctx) {
    this._attachStereoRain(ctx, 0.22, 1250)

    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 460
    lp.Q.value = 2.4

    const tide = ctx.createOscillator()
    tide.frequency.value = 0.038
    const tideG = ctx.createGain()
    tideG.gain.value = 210
    tide.connect(tideG)
    tideG.connect(lp.frequency)
    tide.start()

    const padGain = ctx.createGain()
    padGain.gain.value = 0.115
    const padRev = ctx.createGain()
    padRev.gain.value = 0.88
    lp.connect(padGain)
    padGain.connect(this.musicMaster)
    padGain.connect(padRev)
    padRev.connect(this.reverbSend)
    this.nodes.push(lp, tide, tideG, padGain, padRev)

    // F# minor / Lydian oceanic monolith chords
    const chords = [
      [92.5, 138.59, 185.0, 277.18], // F#m open fifths
      [82.41, 123.47, 185.0, 246.94], // E6/9
      [73.42, 110.0, 164.81, 220.0], // Dmaj9
      [69.3, 138.59, 185.0, 220.0], // C#m11
    ]
    const oscs = chords[0].map((f, i) => {
      const o = ctx.createOscillator()
      o.type = i === 0 ? 'sine' : 'triangle'
      o.frequency.value = f
      o.detune.value = (i - 1.5) * 6
      const pan = this._panNode(ctx, (i - 1.5) * 0.42)
      o.connect(pan)
      pan.connect(lp)
      o.start()
      this.nodes.push(o, pan)
      return o
    })

    const sonar = [369.99, 440.0, 554.37, 659.25, 739.99, 880.0]
    const beatSec = 60 / 52

    this._startScheduler(ctx, beatSec, (step, at) => {
      if (step % 8 === 0) {
        const ci = Math.floor(step / 8) % chords.length
        chords[ci].forEach((f, i) => oscs[i].frequency.setTargetAtTime(f, at, 2.0))
        this._scheduleRinBowl(ctx, at, chords[ci][2] * 2, { dur: 8.5, gain: 0.036, pan: (ci % 2 ? 1 : -1) * 0.35 })
      }
      if (step % 4 === 2) {
        const note = sonar[(step * 2 + 1) % sonar.length]
        this._scheduleBellKoto(ctx, at, note, {
          dur: 6.2,
          gain: 0.03,
          pan: Math.sin(step) * 0.65,
          bright: 1.5,
          delayAmt: 0.72,
        })
      }
    })
  }

  /** Play crisp, ultra-refined cybernetic UI micro-SFX (respects sfx toggle). */
  playSfx(kind = 'tab') {
    if (!this.sfx) return
    if (typeof window === 'undefined') return
    const ctx = this._ensureContext()
    if (!ctx || ctx.state === 'suspended') return
    const now = ctx.currentTime + 0.005

    const tone = (freq, start, dur, peak, type = 'sine', slideTo = null, reverbAmt = 0.25) => {
      const osc = ctx.createOscillator()
      const g = ctx.createGain()
      osc.type = type
      osc.frequency.setValueAtTime(freq, start)
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, start + dur)
      g.gain.setValueAtTime(0.0001, start)
      g.gain.linearRampToValueAtTime(peak, start + 0.006)
      g.gain.exponentialRampToValueAtTime(0.0001, start + dur)
      osc.connect(g)
      g.connect(this.sfxMaster)
      if (reverbAmt > 0 && this.reverbSend) {
        const rt = ctx.createGain()
        rt.gain.value = reverbAmt
        g.connect(rt)
        rt.connect(this.reverbSend)
      }
      osc.start(start)
      osc.stop(start + dur + 0.04)
    }

    if (kind === 'approve') {
      // Luminous ascending fifth optic confirmation chime
      tone(587.33, now, 0.28, 0.085, 'sine', null, 0.42)
      tone(880.0, now + 0.055, 0.42, 0.075, 'triangle', null, 0.5)
    } else if (kind === 'clear') {
      // Celebratory In-sen pentatonic chord bloom (review queue clear / level up)
      ;[587.33, 783.99, 880.0, 1174.66].forEach((f, i) => {
        tone(f, now + i * 0.065, 0.85, 0.07, 'sine', null, 0.65)
      })
    } else if (kind === 'stamp') {
      // Crisp mechanical stamp click + glass confirm
      tone(220, now, 0.065, 0.08, 'triangle', 110, 0.1)
      tone(783.99, now + 0.02, 0.18, 0.055, 'sine', null, 0.3)
    } else if (kind === 'step') {
      // Horological micro-tick for Prev/Next stepping
      tone(980, now, 0.042, 0.045, 'sine', 1240, 0.12)
    } else if (kind === 'open') {
      // Command palette / modal optic chime
      tone(523.25, now, 0.09, 0.05, 'sine', 783.99, 0.25)
    } else {
      // Whisper-soft tab / filter click
      tone(740, now, 0.036, 0.038, 'sine', 920, 0.08)
    }
  }

  play(trackId) {
    if (trackId && AMBIENT_TRACKS.some((t) => t.id === trackId)) {
      this.track = trackId
    }
    if (this._stopCleanupTimer) {
      clearTimeout(this._stopCleanupTimer)
      this._stopCleanupTimer = null
    }
    const ctx = this._ensureContext()
    if (!ctx) return
    this._clearNodes()
    this.playing = true
    saveAudioPrefs(this.getState())

    if (this.track === 'wired') this._startWired(ctx)
    else if (this.track === 'dive') this._startNetDive(ctx)
    else if (this.track === 'section9') this._startSection9(ctx)
    else if (this.track === 'rain') this._startRainSanctuary(ctx)
    else this._startNightstalker(ctx)

    const now = ctx.currentTime
    this.musicMaster.gain.cancelScheduledValues(now)
    this.musicMaster.gain.setValueAtTime(Math.max(0.0001, this.musicMaster.gain.value), now)
    this.musicMaster.gain.linearRampToValueAtTime(this.volume * 0.85, now + 1.2)
    this.emit()
  }

  stop() {
    this.playing = false
    if (this.ctx && this.musicMaster) {
      const now = this.ctx.currentTime
      this.musicMaster.gain.cancelScheduledValues(now)
      this.musicMaster.gain.setValueAtTime(Math.max(0.0001, this.musicMaster.gain.value), now)
      this.musicMaster.gain.linearRampToValueAtTime(0.0001, now + 0.45)
      if (this._stopCleanupTimer) clearTimeout(this._stopCleanupTimer)
      this._stopCleanupTimer = setTimeout(() => {
        if (!this.playing) this._clearNodes()
      }, 520)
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
    saveAudioPrefs(this.getState())
    if (this.playing) this.play(trackId)
    else this.emit()
  }

  setVolume(v) {
    this.volume = clampVolume(v, this.volume)
    saveAudioPrefs(this.getState())
    if (this.ctx && this.musicMaster && this.playing) {
      this.musicMaster.gain.setTargetAtTime(this.volume * 0.85, this.ctx.currentTime, 0.1)
    }
    this.emit()
  }

  setRain(v) {
    this.rain = clampRain(v, this.rain)
    saveAudioPrefs(this.getState())
    if (this.ctx && this.rainBus?.node && this.playing) {
      const target = Math.max(0.0001, this.rainBus.baseLevel * (this.track === 'rain' ? Math.max(0.35, this.rain) : this.rain))
      this.rainBus.node.gain.setTargetAtTime(target, this.ctx.currentTime, 0.15)
    }
    this.emit()
  }

  setSfx(enabled) {
    this.sfx = Boolean(enabled)
    saveAudioPrefs(this.getState())
    if (this.sfx) this.playSfx('step')
    this.emit()
  }
}

export const ambientSynth = new AmbientEngine()
