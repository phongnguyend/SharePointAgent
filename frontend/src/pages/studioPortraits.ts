import { drivingSamples, loadQuality } from './museTalkQuality'
import type { PresenterTimer } from './presenterTiming'
import { BlobSource, CanvasSink, Input, MP4 } from 'mediabunny'
import { presenterPrompt, type PresenterModel, type PresenterSettings } from '../api/videoPlaygroundClient'
import { generatePresenter } from './presenterJobs'
import { leadSamples, screenFps, speechFrames, speechRate } from './screenTiming'

const overlap = 4

// Keep cuts on the output clock to avoid accumulating per-clip rounding errors.
export function presenterWindows(samples: Float32Array, fps = screenFps) {
  const samplesPerFrame = speechRate / fps
  const limit = 10 * fps
  const total = Math.ceil(samples.length / samplesPerFrame)
  const windows = []
  let start = 0
  while (total - start > limit) {
    let end = start + limit
    let quietest = Infinity
    // Prefer later cuts on ties and leave enough speech for the final shot.
    const latest = Math.min(end, total - fps)
    for (let cut = latest; cut >= start + limit - 2 * fps; cut--) {
      let energy = 0
      for (let i = (cut - overlap) * samplesPerFrame; i < cut * samplesPerFrame; i++) {
        energy += samples[i] ** 2
      }
      if (energy < quietest) {
        quietest = energy
        end = cut
      }
    }
    windows.push({ start, end })
    start = end - overlap
  }
  windows.push({ start, end: total })
  return windows
}

export async function preparePortraits(model: PresenterModel, profile: 'female' | 'male', samples: Float32Array, narration: string,
  signal: AbortSignal, report: (percent: number) => void, timer?: PresenterTimer, seed = 42) {
  const prompt = model === 'longcat' ? presenterPrompt(samples.length <= 10 * speechRate ? narration : '') : ''
  const quality = model === 'musetalk' ? loadQuality() : undefined
  const shots = await generateShots(model, profile, samples, signal, report, { prompt, seed, quality }, screenFps, timer)
  return decodePortraits(shots, speechFrames(samples.length), leadSamples * screenFps / speechRate, signal)
}

export async function generateShots(model: PresenterModel, profile: 'female' | 'male', samples: Float32Array,
  signal: AbortSignal, report: (percent: number) => void, settings: PresenterSettings, fps: number, timer?: PresenterTimer) {
  const samplesPerFrame = speechRate / fps
  const offset = model === 'musetalk' ? settings.quality?.audioOffsetMs ?? 0 : 0
  const driving = drivingSamples(samples, offset)
  if (offset && settings.quality) {
    settings = { ...settings, quality: { ...settings.quality, audioOffsetMs: 0 } }
  }
  const windows = presenterWindows(driving, fps)
  timer?.plan(windows.map(({ start, end }) => Math.min(samples.length, end * samplesPerFrame) - start * samplesPerFrame))
  const clips: Blob[] = []
  for (const { start, end } of windows) {
    signal.throwIfAborted()
    const index = clips.length
    const pcm = driving.subarray(start * samplesPerFrame, end * samplesPerFrame)
    // Use the absolute audio position including the overlap, on the 25 fps reference clock.
    const shot = model === 'musetalk' && !settings.portrait && start > 0
      ? { ...settings, referenceFrame: Math.round(start * 25 / fps) } : settings
    clips.push(await generatePresenter(model, profile, pcm, signal,
      percent => report(Math.floor(0.9 * (index * 100 + percent) / windows.length)), shot, timer))
  }
  timer?.update('Composing')
  report(90)
  return { windows, clips, fps }
}

type Portrait = HTMLCanvasElement | OffscreenCanvas

export async function* decodePortraits({ windows, clips, fps }: Awaited<ReturnType<typeof generateShots>>,
  frames: number, lead: number, signal: AbortSignal) {
  const pending: Portrait[] = []
  for (const [index, { start, end }] of windows.entries()) {
    signal.throwIfAborted()
    const input = new Input({ source: new BlobSource(clips[index]), formats: [MP4] })
    try {
      const track = await input.getPrimaryVideoTrack()
      if (!track || !await track.canDecode()) {
        throw new Error('This browser cannot decode the presenter video.')
      }
      const first = index === 0 ? -lead : start
      const last = index === clips.length - 1 ? frames - lead : end
      const origin = await track.getFirstTimestamp()
      const times = Array.from({ length: last - first }, (_, i) =>
        origin + Math.max(0, Math.min(first + i, end - 1) - start) / fps)
      let frame = first
      for await (const result of new CanvasSink(track).canvasesAtTimestamps(times)) {
        signal.throwIfAborted()
        if (!result) {
          throw new Error('Missing presenter frame.')
        }
        const previous = frame < start + overlap ? pending.shift() : undefined
        if (previous) {
          const blend = document.createElement('canvas')
          blend.width = previous.width
          blend.height = previous.height
          const ctx = blend.getContext('2d')!
          ctx.drawImage(previous, 0, 0)
          ctx.globalAlpha = (frame - start + 1) / (overlap + 1)
          ctx.drawImage(result.canvas, 0, 0)
          yield blend
        } else if (index < clips.length - 1 && frame >= end - overlap) {
          pending.push(result.canvas)
        } else {
          yield result.canvas
        }
        frame++
      }
      if (frame !== last) {
        throw new Error('Incomplete presenter video.')
      }
    } finally {
      input.dispose()
    }
  }
}
