import { AudioBufferSource, BufferTarget, CanvasSource, Mp4OutputFormat, Output, canEncodeVideo } from 'mediabunny'
import type { PresenterModel, PresenterSettings } from '../api/videoPlaygroundClient'
import type { PresenterTimer } from './presenterTiming'
import { speechRate } from './screenTiming'
import { ensureAac } from './renderScreens'
import { decodePortraits, generateShots } from './studioPortraits'

const fps = 25
const width = 832
const height = 480
const bitrate = 4000000

export async function renderPresenter(model: PresenterModel, profile: 'female' | 'male', samples: Float32Array,
  signal: AbortSignal, report: (percent: number) => void, settings: PresenterSettings, timer: PresenterTimer) {
  if (!await canEncodeVideo('avc', { width, height, frameRate: fps, bitrate }) || typeof VideoDecoder === 'undefined') {
    throw new Error('Long narration needs H.264 video support. Try a desktop browser with WebCodecs.')
  }
  await ensureAac()
  const shots = await generateShots(model, profile, samples, signal, report, settings, fps, timer)
  signal.throwIfAborted()
  const frames = Math.ceil(samples.length * fps / speechRate)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  const target = new BufferTarget()
  const output = new Output({ target, format: new Mp4OutputFormat() })
  const video = new CanvasSource(canvas, { codec: 'avc', bitrate })
  const audio = new AudioBufferSource({ codec: 'aac', bitrate: 128000 })
  output.addVideoTrack(video, { frameRate: fps })
  output.addAudioTrack(audio)
  await output.start()
  try {
    // Use the uninterrupted recording once, without duplicating audio at the overlapping cuts.
    const track = new AudioBuffer({ length: samples.length, sampleRate: speechRate, numberOfChannels: 1 })
    track.getChannelData(0).set(samples)
    await audio.add(track)
    audio.close()
    let frame = 0
    for await (const portrait of decodePortraits(shots, frames, 0, signal)) {
      ctx.drawImage(portrait, 0, 0, width, height)
      await video.add(frame / fps, 1 / fps)
      frame++
      if (frame % fps === 0) {
        report(90 + Math.floor(10 * frame / frames))
      }
    }
    signal.throwIfAborted()
    if (frame !== frames) {
      throw new Error('Incomplete presenter video.')
    }
    await output.finalize()
    return new Blob([target.buffer!], { type: 'video/mp4' })
  } catch (error) {
    await output.cancel().catch(() => undefined)
    throw error
  }
}
