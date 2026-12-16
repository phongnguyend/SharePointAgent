import type { Scene } from './timelineJobs'

export const screenFps = 30
export const speechRate = 24000
export const leadSamples = speechRate / 5
const tailSamples = speechRate * 2 / 5

export type SpeechTrack = { revision?: string; generationMs?: number; wav: Blob; samples: number; voice: string; text: string }

export function speechFrames(samples: number) {
  return Math.ceil((leadSamples + samples + tailSamples) / (speechRate / screenFps))
}

export function matchesSpeech(scene: Scene, voice: string) {
  return !!scene.speech && scene.speech.voice === voice && scene.speech.text === scene.studio?.narration
}

// Checkpoint every measurement before starting the video pass. Derive downstream
// offsets from frame counts so a scene can shrink as well as grow.
export async function prepareScreens(scenes: Scene[], voice: string, signal: AbortSignal,
  generate: (text: string, voice: string, index: number) => Promise<{ wav: Blob; samples: number }>,
  save: (value: Scene[]) => Promise<void>, options: { force?: boolean; footage?: boolean; automatic?: boolean } = {}) {
  const current = scenes.slice()
  for (const [index, scene] of scenes.entries()) {
    signal.throwIfAborted()
    const screen = scene.studio!
    let speech = scene.speech
    if (voice && (options.force || !matchesSpeech(scene, voice))) {
      const text = screen.narration
      const started = performance.now()
      const track = await generate(text, voice, index)
      speech = { ...track, generationMs: performance.now() - started, voice, text, revision: crypto.randomUUID() }
    }
    const autoVoice = options.automatic ? voice : screen.autoVoice ?? ''
    const frames = options.footage ? scene.settings.frames : voice ? speechFrames(speech!.samples) : screen.seconds * screenFps
    const unchanged = scene.speech === speech && screen.voice === voice && frames === scene.settings.frames
    if (screen.autoVoice === autoVoice && unchanged) {
      continue
    }
    current[index] = {
      ...scene, speech, clip: options.footage || unchanged ? scene.clip : undefined,
      studio: { ...screen, voice, autoVoice }, settings: { ...scene.settings, frames },
    }
    await save(current.slice())
  }
  return current
}
