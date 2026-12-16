import type { Scene } from './timelineJobs'

export function elapsedLabel(ms?: number) {
  if (ms === undefined) {
    return '\u2014'
  }
  if (ms < 1000) {
    return Math.round(ms) + ' ms'
  }
  if (ms < 59950) {
    return (ms / 1000).toFixed(1) + ' s'
  }
  const seconds = Math.round(ms / 1000)
  return Math.floor(seconds / 60) + 'm ' + String(seconds % 60).padStart(2, '0') + 's'
}

// Count each saved asset once. An edit can invalidate the clip but retain its speech.
export function generationTimes(scenes: Scene[], hasVoice: (scene: Scene) => boolean, changeAudio: boolean) {
  let voice: number | undefined
  let presenter: number | undefined
  let screen: number | undefined
  for (const scene of scenes) {
    if (scene.speech?.generationMs !== undefined && hasVoice(scene)) {
      voice = (voice ?? 0) + scene.speech.generationMs
    }
    if (scene.clip && !changeAudio && scene.renderTime) {
      screen = (screen ?? 0) + scene.renderTime.screenMs
      if (scene.renderTime.presenterMs !== undefined) {
        presenter = (presenter ?? 0) + scene.renderTime.presenterMs
      }
    }
  }
  return { plan: scenes[0]?.studio?.planMs, voice, presenter, screen }
}
