import test from 'node:test'
import assert from 'node:assert/strict'
import { AMBIENT_TRACKS, clampVolume, clampRain, normalizeAudioPrefs, ambientSynth } from '../web/synth.mjs'

test('AMBIENT_TRACKS includes all 5 curated Ghost/Lain soundstages', () => {
  const ids = AMBIENT_TRACKS.map((t) => t.id)
  assert.deepEqual(ids, ['nightstalker', 'wired', 'dive', 'section9', 'rain'])
  for (const t of AMBIENT_TRACKS) {
    assert.ok(t.name && t.subtitle && t.mood)
  }
})

test('audio preference normalization clamps volume, rain, and defaults safely', () => {
  assert.equal(clampVolume(99), 1)
  assert.equal(clampVolume(-2), 0.04)
  assert.equal(clampRain(5), 1)
  assert.equal(clampRain(-1), 0)

  const norm = normalizeAudioPrefs({ track: 'unknown', volume: 2, rain: -3, sfx: false })
  assert.deepEqual(norm, { track: 'nightstalker', volume: 1, rain: 0, sfx: false })

  const defaults = normalizeAudioPrefs(null)
  assert.equal(defaults.track, 'nightstalker')
  assert.equal(defaults.sfx, true)
})

test('ambientSynth is safe in Node/SSR environments and exposes spectrum reader', () => {
  const state = ambientSynth.getState()
  assert.equal(state.supported, false)
  assert.equal(state.playing, false)
  const bars = new Float32Array(8)
  assert.equal(ambientSynth.getSpectrum(bars), false)
  assert.equal(ambientSynth.getEnergy(), 0)
  // Should not throw in Node
  ambientSynth.playSfx('approve')
  ambientSynth.setTrack('wired')
  assert.equal(ambientSynth.getState().track, 'wired')
  ambientSynth.setTrack('nightstalker')
})
