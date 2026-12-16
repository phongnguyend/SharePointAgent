import { presenterTimer, type Timing } from './presenterTiming'
import { getVideoOptions, presenterSeed } from '../api/videoPlaygroundClient'
import { preparePortraits } from './studioPortraits'
import { humanProfile, portraitPresenter, presenterNames, type Scene } from './timelineJobs'
import type { createHuman } from './humanPresenter'
import { animateSpeech, isAudio2FaceConfigured, type Motion } from '../api/aiAvatarPlaygroundClient'
import { drawPresenter } from './studioPresenter'
import type { StudioMetadata } from './studioPlan'
import { synthesizeSpeech } from '../api/speechPlaygroundClient'
import { AudioBufferSource, BufferTarget, CanvasSource, Mp4OutputFormat, Output, canEncodeAudio, canEncodeVideo } from 'mediabunny'
import { leadSamples, prepareScreens, screenFps as fps, speechRate as rate } from './screenTiming'

const width = 1920
const height = 1080
const ease = (n: number) => {
  const x = Math.max(0, Math.min(1, n))
  return x * x * (3 - 2 * x)
}

function draw(ctx: CanvasRenderingContext2D, screen: StudioMetadata, t: number, duration: number, caption: string,
  presenter?: Scene['presenter'], motion?: Motion, portrait?: HTMLCanvasElement | OffscreenCanvas) {
  function text(value: string, x: number, y: number, size: number, maxWidth: number, colour: string, weight = 600) {
    ctx.font = `${weight} ${size}px "Segoe UI", sans-serif`
    ctx.fillStyle = colour
    ctx.fillText(value, x, y, maxWidth)
  }
  function rect(x: number, y: number, w: number, h: number, color: string, radius = 24) {
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, radius)
    ctx.fill()
  }
  // Keep the background and project masthead stable through every cut.
  ctx.fillStyle = '#f0f3f8'
  ctx.fillRect(0, 0, width, height)
  rect(110, 83, 18, 46, '#009aca', 8)
  text(screen.project, 154, 119, 36, 1590, '#20394e')
  ctx.save()
  const fade = ease(t / 0.45) * ease((duration - t) / 0.45)
  ctx.globalAlpha = fade
  if (presenter && (motion || portrait)) {
    if (portrait) {
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(1270, 178, 540, 686, 36)
      ctx.clip()
      if (humanProfile(presenter)) {
        const background = ctx.createRadialGradient(1520, 440, 50, 1520, 440, 490)
        background.addColorStop(0, '#e9f4ff')
        background.addColorStop(1, '#90aecb')
        ctx.fillStyle = background
        ctx.fillRect(1270, 178, 540, 686)
      }
      const scaledWidth = portrait.width * 686 / portrait.height
      ctx.drawImage(portrait, 1540 - scaledWidth / 2, 178, scaledWidth, 686)
      ctx.restore()
    } else if (motion) {
      drawPresenter(ctx, presenter, motion, t - leadSamples / rate)
    }
    ctx.translate(39, 180)
    ctx.scale(0.65, 0.65)
  }
  ctx.translate(0, 26 * (1 - fade))
  text(screen.title, 108, 276, 86, 1700, '#20394e', 700)
  const values = screen.items.map(item => Number(item.value.replace(/^[£$€]|,|%$/g, '')))
  const bars = screen.layout === 'comparison' && values.every(v => Number.isFinite(v) && v >= 0) && Math.max(...values) > 0
  const wide = screen.layout === 'hero' || bars
  const count = screen.items.length
  screen.items.forEach((item, i) => {
    const interval = Math.min(1.1, duration / 6)
    const reveal = ease((t - Math.min(0.18, duration / 10) - i * interval) / Math.min(0.5, duration / 4))
    ctx.save()
    ctx.globalAlpha *= reveal
    ctx.translate(0, (1 - reveal) * 42)
    const w = wide ? 1700 : (1700 - 28 * (count - 1)) / count
    const h = wide ? (514 - 18 * (count - 1)) / count : 514
    const x = wide ? 110 : 110 + i * (w + 28)
    const y = wide ? 350 + i * (h + 18) : 350
    const tone = ['#20394e', '#0755df', '#006d90'][i]
    rect(x, y, w, h, bars ? '#ffffff' : tone)
    if (bars) {
      text(item.label, x + 42, y + h / 2 - 6, 39, 940, '#20394e')
      text(item.value, x + 1020, y + h / 2 - 6, 50, 630, tone, 700)
      rect(x + 42, y + h / 2 + 26, 1616, 17, '#e6edf6')
      rect(x + 42, y + h / 2 + 26, reveal * 1616 * values[i] / Math.max(...values), 17, tone)
    } else if (wide && count > 1) {
      text(item.label, x + 48, y + h / 2 + 14, 40, 615, '#c8f1ff')
      text(item.value, x + 700, y + h / 2 + 20, 56, 950, '#ffffff', 700)
    } else {
      rect(x + 48, y + 56, 80 * reveal, 9, '#80e5ff')
      text(item.label, x + 48, y + 201, 40, w - 96, '#d9f2ff')
      text(item.value, x + 48, y + 338, 92, w - 96, '#ffffff', 700)
    }
    ctx.restore()
  })
  ctx.restore()
  if (caption) {
    ctx.textAlign = 'center'
    text(caption, 960, 981, 44, 1700, '#162f49')
    ctx.textAlign = 'left'
  }
}

export async function decode(wav: Blob) {
  return new OfflineAudioContext(1, 1, rate).decodeAudioData(await wav.arrayBuffer())
}

export async function prepareNarration(scenes: Scene[], voice: string, signal: AbortSignal,
  save: (next: Scene[]) => Promise<void>, progress: (message: string) => void,
  options: Parameters<typeof prepareScreens>[5]) {
  return prepareScreens(scenes, voice, signal, async (text, name, index) => {
    progress('Generating voice ' + (index + 1) + ' of ' + scenes.length)
    const wav = await synthesizeSpeech(text, name, 'wav', signal)
    const audio = await decode(wav)
    if (!audio.getChannelData(0).some(sample => Math.abs(sample) > 0.001)) {
      throw new Error('The speech service returned silent audio for scene ' + (index + 1) + '. Select another voice and retry.')
    }
    return { wav, samples: audio.length }
  }, save, options)
}

export async function renderScreens(scenes: Scene[], signal: AbortSignal, save: (next: Scene[]) => Promise<void>,
  report: (index: number, progress: number) => void, voice: string, onTiming?: (value: Timing) => void,
  refreshIds?: ReadonlySet<string>) {
  const pending = scenes.filter(scene => refreshIds ? refreshIds.has(scene.id) : !scene.clip || scene.studio?.voice !== voice)
  if (!pending.length) {
    return scenes
  }
  if (!await canEncodeVideo('avc', { width, height, frameRate: fps, bitrate: 5000000 })) {
    throw new Error('This browser cannot encode H.264 at 1080p. Try a desktop browser with WebCodecs.')
  }
  if (voice) {
    await ensureAac()
    const profiles = pending.filter(scene => scene.presenter).map(scene => portraitPresenter(scene.presenter))
    const models = new Set(profiles.flatMap(profile => profile ? [profile.model] : []))
    if (models.size) {
      const options = await getVideoOptions(signal)
      for (const id of models) {
        if (!options.models.some(model => model.id === id && model.configured)) {
          throw new Error('Configure the ' + presenterNames[id] + ' endpoint and API key on the server or choose another presenter.')
        }
      }
    }
    if (profiles.includes(undefined) && !await isAudio2FaceConfigured(signal)) {
      throw new Error('Configure Audio2Face in AI Avatar or choose None for Presenter, then resume rendering.')
    }
  }
  // The timeline has one selected profile. Share its rig across all presenter screens.
  const profile = humanProfile(pending.find(scene => humanProfile(scene.presenter))?.presenter)
  let human: Awaited<ReturnType<typeof createHuman>> | undefined
  if (profile && voice) {
    const { createHuman } = await import('./humanPresenter')
    const surface = document.createElement('canvas')
    surface.width = 540
    surface.height = 686
    try {
      human = await createHuman(surface, profile, signal)
    } catch {
      signal.throwIfAborted()
      throw new Error('Cannot load the 3D presenter. Check WebGL 2 and presenter assets or choose an illustrated presenter.')
    }
  }
  try {
    return await renderClips(scenes, new Set(pending), refreshIds ? presenterSeed() : 42, signal, save, report, voice, onTiming, human)
  } finally {
    human?.dispose(true)
  }
}

async function renderClips(scenes: Scene[], pending: Set<Scene>, seed: number,
  signal: AbortSignal, save: (next: Scene[]) => Promise<void>,
  report: (index: number, progress: number) => void, voice: string, onTiming?: (value: Timing) => void,
  human?: Awaited<ReturnType<typeof createHuman>>) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  const current = scenes.slice()
  for (const [index, scene] of scenes.entries()) {
    signal.throwIfAborted()
    if (!pending.has(scene)) {
      continue
    }
    report(index, 0)
    const screen = scene.studio!
    const speech = voice ? await decode(scene.speech!.wav) : undefined
    const portraitSpec = portraitPresenter(scene.presenter)
    const useAudio2Face = scene.presenter && !portraitSpec
    if (useAudio2Face && speech && speech.duration > 60) {
      throw new Error('Shorten the narration on screen ' + (index + 1) + ' to 60 seconds or less for Audio2Face.')
    }
    const timer = portraitSpec && speech && onTiming ? presenterTimer(onTiming, portraitSpec.model, index + 1) : undefined
    const portraits = portraitSpec && speech
      ? await preparePortraits(portraitSpec.model, portraitSpec.profile, speech.getChannelData(0), screen.narration,
        signal, percent => report(index, percent), timer, seed)
      : undefined
    const motion = useAudio2Face && speech ? await animateSpeech(scene.speech!.wav, signal) : undefined
    signal.throwIfAborted()
    const frames = scene.settings.frames
    const duration = frames / fps
    const target = new BufferTarget()
    const output = new Output({ target, format: new Mp4OutputFormat() })
    const video = new CanvasSource(canvas, { codec: 'avc', bitrate: 5000000 })
    output.addVideoTrack(video, { frameRate: fps })
    const audio = speech ? new AudioBufferSource({ codec: 'aac', bitrate: 96000 }) : null
    if (audio) {
      output.addAudioTrack(audio)
    }
    await output.start()
    try {
      if (speech && audio) {
        const padded = new AudioBuffer({ length: frames * (rate / fps), sampleRate: rate, numberOfChannels: 1 })
        padded.getChannelData(0).set(speech.getChannelData(0), leadSamples)
        await audio.add(padded)
        audio.close()
      }
      const words = screen.narration.trim().split(/\s+/)
      for (let frame = 0; frame < frames; frame++) {
        signal.throwIfAborted()
        const time = frame / fps
        const fraction = (time - leadSamples / rate) / (speech?.duration ?? (duration - 0.4))
        const start = Math.floor(fraction * words.length / 9) * 9
        const portrait = await portraits?.next()
        if (portrait?.done) {
          throw new Error('Presenter ended before the narration.')
        }
        draw(ctx, screen, time, duration, fraction >= 0 && fraction < 1 ? words.slice(start, start + 9).join(' ') : '',
          scene.presenter, motion, motion ? human?.render(motion, time - leadSamples / rate) : portrait?.value)
        await video.add(time, 1 / fps)
        if (frame % 12 === 0) {
          report(index, portraits ? 90 + Math.floor(frame * 10 / frames) : Math.floor(frame * 100 / frames))
          await new Promise(resolve => setTimeout(resolve, 0))
        }
      }
      await output.finalize()
    } catch (error) {
      await output.cancel().catch(() => undefined)
      throw error
    } finally {
      await portraits?.return()
    }
    signal.throwIfAborted()
    current[index] = { ...scene, studio: screen, settings: { ...scene.settings, frames }, clip: new Blob([target.buffer!], { type: 'video/mp4' }) }
    await save(current.slice())
    timer?.finish()
  }
  return current
}

export async function ensureAac() {
  if (!await canEncodeAudio('aac', { numberOfChannels: 1, sampleRate: rate, bitrate: 96000 })) {
    const { registerAacEncoder } = await import('@mediabunny/aac-encoder')
    registerAacEncoder()
  }
}
