import type { PresenterModel } from '../api/videoPlaygroundClient'
import { speechRate } from './screenTiming'

// Match LongCatModel.timing: 93 frames initially, then 80 new frames at 25 fps.
export function inferenceWindows(samples: number) {
  const frames = Math.ceil(samples * 25 / speechRate)
  return 1 + Math.max(0, Math.ceil((frames - 93) / 80))
}

export type Phase = 'Audio' | 'Submitting' | 'Queued' | 'Loading model' | 'Preparing speech' | 'Generating' | 'Encoding' | 'Downloading' | 'Composing' | 'Complete'
export type Timing = {
  model: PresenterModel
  phase: Phase
  started: number
  since: number
  durations: Partial<Record<Phase, number>>
  completed: number
  total: number
  clip: number
  clips: number
  screen?: number
}

export function estimateSeconds(timing: Timing, now: number) {
  const { completed, total, phase, since, durations } = timing
  if (!total || completed >= total || phase === 'Complete') {
    return
  }
  // Initial observed A100 window time, replaced by this run's measured throughput.
  const measured = (durations.Generating ?? 0) / 1000
  if (timing.model === 'musetalk' && (!completed || !measured)) {
    return
  }
  const seconds = completed && measured ? measured / completed : 125
  const elapsed = phase === 'Generating' ? (now - since) / 1000 : 0
  return (total - completed) * seconds - elapsed
}

export function presenterTimer(publish: (value: Timing) => void, model: PresenterModel, screen?: number, clock = Date.now) {
  const started = clock()
  let state: Timing = { model, phase: 'Audio', started, since: started, durations: {}, completed: 0, total: 0, clip: 0, clips: 0, screen }
  publish(state)
  let offset = 0
  let frames = 0
  let units = 0
  // MuseTalk reports progress at the start of each eight-frame batch.
  const count = (samples: number) => model === 'musetalk'
    ? Math.ceil(samples * 25 / speechRate / 8) : inferenceWindows(samples)
  function update(phase: Phase, completed = state.completed) {
    if (phase === state.phase && completed === state.completed) {
      return
    }
    const now = clock()
    const elapsed = (state.durations[state.phase] ?? 0) + now - state.since
    state = { ...state, phase, completed, since: now, durations: { ...state.durations, [state.phase]: elapsed } }
    publish(state)
  }
  return {
    plan(lengths: number[]) {
      state = { ...state, clips: lengths.length, total: lengths.reduce((sum, n) => sum + count(n), 0) }
      publish(state)
    },
    submit(samples: number) {
      offset += units
      frames = Math.ceil(samples * 25 / speechRate)
      units = count(samples)
      state = { ...state, clip: state.clip + 1 }
      update('Submitting', offset)
    },
    progress(status: string, percent: number) {
      if (status === 'queued') {
        update('Queued')
      } else if (percent < 5) {
        update('Loading model')
      } else if (percent < 10) {
        update('Preparing speech')
      } else if (percent < 95) {
        const fraction = (percent - 10) / 85
        const completed = Math.round(fraction * (model === 'musetalk' ? frames / 8 : units))
        update('Generating', offset + completed)
      } else {
        update('Encoding', offset + units)
      }
    },
    startDownload() {
      update('Downloading', offset + units)
    },
    update,
    finish() {
      update('Complete', state.total)
      return state
    },
  }
}

export type PresenterTimer = ReturnType<typeof presenterTimer>
