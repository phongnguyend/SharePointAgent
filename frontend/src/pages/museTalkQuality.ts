import { speechRate } from './screenTiming'

export type MuseTalkQuality = {
  audioOffsetMs: number
  cropOffsetPx: number
  blendStrength: number
  stabilization: number
  skinMatching: boolean
  jawBlending: boolean
}

const natural: MuseTalkQuality = {
  audioOffsetMs: 0, cropOffsetPx: 0, blendStrength: 100, stabilization: 45, skinMatching: true, jawBlending: true,
}

export const presets = {
  Natural: natural,
  Expressive: { ...natural, cropOffsetPx: 5, stabilization: 20 },
  Smooth: { ...natural, stabilization: 75 },
}

export function presetName(value: MuseTalkQuality) {
  return Object.entries(presets).find(([, preset]) =>
    (Object.keys(natural) as (keyof MuseTalkQuality)[]).every(key => preset[key] === value[key]))?.[0] ?? 'Custom'
}

export function describeQuality(value: MuseTalkQuality) {
  return [presetName(value), value.audioOffsetMs + ' ms', value.cropOffsetPx + ' px crop',
    value.blendStrength + '% blend', value.stabilization + '% stabilization',
    value.skinMatching ? 'Skin matching on' : 'Skin matching off', value.jawBlending ? 'Jaw blending on' : 'Jaw blending off'].join(' · ')
}

const key = 'musetalk.quality.v1'

export function saveQuality(value: MuseTalkQuality) {
  localStorage.setItem(key, JSON.stringify(value))
}

export function loadQuality(): MuseTalkQuality {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    const valid = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max
    if (value && valid(value.audioOffsetMs, -300, 300) && valid(value.cropOffsetPx, -20, 20) &&
      valid(value.blendStrength, 0, 100) && valid(value.stabilization, 0, 100) &&
      typeof value.skinMatching === 'boolean' && typeof value.jawBlending === 'boolean') {
      const { audioOffsetMs, cropOffsetPx, blendStrength, stabilization, skinMatching, jawBlending } = value
      return { audioOffsetMs, cropOffsetPx, blendStrength, stabilization, skinMatching, jawBlending }
    }
  } catch {
    // Storage may be blocked or contain data from an older version.
  }
  return natural
}

// Shift once before windowing. Both compositors mux the untouched original recording.
export function drivingSamples(samples: Float32Array, milliseconds: number) {
  const shift = Math.round(milliseconds * speechRate / 1000)
  if (!shift) {
    return samples
  }
  const shifted = new Float32Array(samples.length)
  if (Math.abs(shift) < samples.length) {
    shifted.set(samples.subarray(Math.max(0, -shift), samples.length - Math.max(0, shift)), Math.max(0, shift))
  }
  return shifted
}
