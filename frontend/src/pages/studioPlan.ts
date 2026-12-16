import type { ScreenComposition } from './dynamicScreens'
import { request } from '../api/http'
import { getSpeechOptions, type SpeechOptions } from '../api/speechPlaygroundClient'
import { speechFrames, screenFps } from './screenTiming'
import type { Scene } from './timelineJobs'

export type StudioScreen = {
  title: string
  showPresenter?: boolean
  seconds: number
  composition: ScreenComposition
  narration: string
  visualPrompt: string
}
export type StudioMetadata = StudioScreen & { project: string; planMs?: number; voice: string; autoVoice?: string; customDuration?: boolean; locale?: string }
type Plan = { title: string; locale: string; scenes: StudioScreen[] }

export function studioFrames(model: string) {
  switch (model) {
    case 'ltx2':
      return [17, 33, 49, 81, 240, 360, 720]
    case 'self-forcing':
      return [17, 33, 49, 81, 240, 480, 960]
    default:
      return [17, 33, 49, 81, 160, 240, 480]
  }
}

export function studioFps(model: string) {
  return model === 'screens' ? 30 : model === 'ltx2' ? 24 : 16
}

export function adaptOutput(scenes: Scene[], model: string): Scene[] {
  return scenes.map(({ id, studio, speech, settings }) => {
    const seconds = speech && studio!.voice ? speechFrames(speech.samples) / screenFps : studio!.seconds
    return { id, studio: { ...studio!, customDuration: undefined }, speech, settings: {
      ...settings, frames: outputFrames(model, seconds), steps: model === 'self-forcing' ? 4 : 30,
    } }
  })
}

export function outputFrames(model: string, seconds: number) {
  const target = studioFps(model) * seconds
  return model === 'screens' ? Math.round(target) : studioFrames(model).reduce((best, value) =>
    Math.abs(value - target) < Math.abs(best - target) ? value : best)
}

export function storyboard(plan: Plan, model: string, voice: string): Scene[] {
  return plan.scenes.map((screen, index) => {
    const frames = outputFrames(model, screen.seconds)
    return {
      id: crypto.randomUUID(),
      studio: { ...screen, project: plan.title, locale: plan.locale, voice },
      settings: { frames, prompt: screen.visualPrompt, negativePrompt: '', steps: model === 'self-forcing' ? 4 : 30, seed: 42 + index },
    }
  })
}

function requireSpeech(speech: SpeechOptions) {
  if (!speech.configured) {
    throw new Error('Azure Speech is not configured. Check the Speech endpoint and credentials on the API server, or select Captions only.')
  }
}

export function selectVoice(speech: SpeechOptions, locale: string, selection: string) {
  requireSpeech(speech)
  const voices = speech.voices.filter(v => v.shortName && v.locale)
  if (selection !== 'auto') {
    const choice = voices.find(v => v.shortName === selection)
    if (!choice) {
      throw new Error('The selected Azure Speech voice is unavailable. Select another voice.')
    }
    return choice.shortName
  }
  const normalize = (value: string) => value.trim().toLowerCase().replaceAll('_', '-')
  const target = normalize(locale)
  const language = target.split('-')[0]
  const exact = voices.filter(v => normalize(v.locale) === target)
  const candidates = exact.length ? exact : voices.filter(v => normalize(v.locale).split('-')[0] === language)
  const choice = candidates.find(v => v.gender?.toLowerCase() === 'female') ?? candidates[0]
  if (!choice) {
    throw new Error('No Azure Speech voice matches ' + locale + '. Select a voice in Narration or choose Captions only.')
  }
  return choice.shortName
}

export function automaticVoice(scenes: Scene[]) {
  const screen = scenes[0]?.studio
  return screen?.autoVoice ?? screen?.voice
}

export async function timelineVoice(scenes: Scene[], selection: string, signal: AbortSignal) {
  if (selection === 'off') {
    return ''
  }
  const saved = selection === 'auto' ? automaticVoice(scenes) : selection
  if (saved && scenes.every(s => s.studio?.voice === saved)) {
    return saved
  }
  if (selection.includes(':')) {
    // Local voice IDs contain their provider. The API validates both before synthesis.
    return selection
  }
  // Older timelines did not store a locale. Default to UK English unless a voice was selected.
  const locale = scenes[0].studio?.locale || 'en-GB'
  return selectVoice(await getSpeechOptions(signal), locale, selection)
}

export async function planVideo(prompt: string, engine: string, signal: AbortSignal, director = 'azure') {
  const started = performance.now()
  const plan = await request<Plan>('/api/admin/video-playground/studio/plan', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, engine, director }),
  })
  if (plan.scenes.some(scene => !scene.composition?.blocks?.length)) {
    throw new Error('The director returned an outdated storyboard. Update the API and plan scenes again.')
  }
  const scenes = storyboard(plan, engine, '')
  const planMs = performance.now() - started
  for (const scene of scenes) {
    scene.studio!.planMs = planMs
  }
  return scenes
}
