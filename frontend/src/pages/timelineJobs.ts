import { matchesSpeech, speechFrames } from './screenTiming'
import { ApiError } from '../api/http'
import { createVideo, deleteVideo, downloadVideo, getVideo, type PresenterModel, type VideoSettings } from '../api/videoPlaygroundClient'
import type { SpeechTrack } from './screenTiming'
import type { StudioMetadata } from './studioPlan'

export type Presenter = 'female' | 'male' | '3d-female' | '3d-male' | 'makehuman-female' | 'makehuman-male' | `${PresenterModel}-${'female' | 'male'}`

export const presenterNames = { longcat: 'LongCat', musetalk: 'MuseTalk' } as const

export function portraitPresenter(presenter?: Presenter) {
  if (presenter === 'longcat-female' || presenter === 'longcat-male') {
    return { model: 'longcat', profile: presenter === 'longcat-female' ? 'female' : 'male' } as const
  }
  if (presenter === 'musetalk-female' || presenter === 'musetalk-male') {
    return { model: 'musetalk', profile: presenter === 'musetalk-female' ? 'female' : 'male' } as const
  }
}

export function humanProfile(presenter?: Presenter) {
  if (presenter === 'makehuman-female' || presenter === 'makehuman-male') {
    return presenter
  }
  return presenter === '3d-female' ? 'female' : presenter === '3d-male' ? 'male' : undefined
}

export function presenterLabel(presenter: Presenter) {
  const portrait = portraitPresenter(presenter)
  const style = portrait ? presenterNames[portrait.model]
    : presenter.startsWith('makehuman-') ? 'MakeHuman'
    : humanProfile(presenter) ? 'Rocketbox' : 'Illustrated'
  return (presenter.endsWith('female') ? 'Female' : 'Male') + ' presenter · ' + style
}

export type Scene = {
  id: string
  studio?: StudioMetadata
  speech?: SpeechTrack
  settings: VideoSettings
  job?: string
  jobStartedAt?: number
  clip?: Blob
  presenter?: Presenter
  renderTime?: { screenMs: number; presenterMs?: number }
}

// Preserve the actual placement of older projects before applying the current profile.
export function assignPresenters(scenes: Scene[], choice?: Presenter) {
  return scenes.map(scene => {
    const studio = scene.studio?.showPresenter === undefined && scene.studio
      ? { ...scene.studio, showPresenter: !!scene.presenter } : scene.studio
    const presenter = studio?.showPresenter ? choice : undefined
    if (scene.presenter !== presenter) {
      return { ...scene, studio, presenter, clip: undefined }
    }
    return studio === scene.studio ? scene : { ...scene, studio }
  })
}

export function canRenderPresenter(scene: Scene, voice: string) {
  return !!scene.presenter && !!voice && matchesSpeech(scene, voice)
}

// Start with the saved project. Changing the presenter selector can invalidate
// other clips in the editor, but a targeted refresh must not discard them.
export function presenterPass(saved: Scene[], selected: Scene[], voice: string) {
  if (!selected.length || selected.some(scene => !canRenderPresenter(scene, voice))) {
    throw new Error('Generate matching narration for the selected presenter screens first.')
  }
  const targets = new Map(selected.map(scene => [scene.id, scene]))
  const source = saved.map(original => {
    const scene = targets.get(original.id)
    if (!scene) {
      return original
    }
    return {
      ...scene, clip: undefined, studio: { ...scene.studio!, voice },
      settings: { ...scene.settings, frames: speechFrames(scene.speech!.samples) },
    }
  })
  // Until an individual encode succeeds, keep both its old clip and metadata.
  const checkpoint = (rendered: Scene[]) => rendered.map((scene, index) =>
    targets.has(scene.id) && scene.clip ? scene : saved[index])
  return { source, ids: new Set(targets.keys()), checkpoint }
}

export async function openTimeline() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('video-timelines', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('projects')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
}

export function timelineData(db: IDBDatabase, key: string, scenes?: Scene[]) {
  return new Promise<{ scenes: Scene[]; revision: string }>((resolve, reject) => {
    const tx = db.transaction('projects', scenes ? 'readwrite' : 'readonly')
    const store = tx.objectStore('projects')
    const read = scenes ? null : store.get(key)
    const versionKey = ['revision', key]
    const version = scenes ? null : store.get(versionKey)
    const revision = scenes ? crypto.randomUUID() : ''
    if (scenes) {
      store.put(revision, versionKey)
    }
    if (scenes?.length) {
      store.put(scenes, key)
    } else if (scenes) {
      store.delete(key)
    }
    tx.oncomplete = () => resolve({ scenes: scenes ?? read?.result ?? [], revision: version?.result ?? revision })
    tx.onabort = () => reject(tx.error ?? new Error('Could not save the timeline. Check browser storage.'))
  })
}

// Save the remote ID before polling and the downloaded MP4 before releasing its server slot.
export async function renderTimeline(model: string, scenes: Scene[], signal: AbortSignal,
  save: (value: Scene[]) => Promise<void>, report: (index: number, progress: number) => void) {
  let current = scenes
  for (const [index, scene] of scenes.entries()) {
    if (scene.clip) {
      continue
    }
    const checkpoint = async (data: Pick<Scene, 'clip' | 'job' | 'jobStartedAt' | 'renderTime'>) => {
      const next = current.slice()
      next[index] = { id: scene.id, settings: scene.settings, studio: scene.studio, speech: scene.speech, ...data }
      await save(next)
      current = next
    }
    report(index, 0)
    let job = scene.job
    let started = scene.jobStartedAt
    while (true) {
      signal.throwIfAborted()
      const reconnecting = !!job
      if (!job) {
        // A paused POST could still start inference. Wait for its ID before honoring Pause.
        started = Date.now()
        job = (await createVideo(model, scene.settings, AbortSignal.timeout(120000))).id
        try {
          await checkpoint(scene.studio ? { job, jobStartedAt: started } : { job })
        } catch (error) {
          await deleteVideo(model, job).catch(() => undefined)
          throw error
        }
      }
      try {
        signal.throwIfAborted()
        let state = await getVideo(model, job, signal)
        while (state.status === 'queued' || state.status === 'running') {
          report(index, state.progress)
          await new Promise(resolve => setTimeout(resolve, 1000))
          signal.throwIfAborted()
          state = await getVideo(model, job, signal)
        }
        if (state.status !== 'completed') {
          await checkpoint({})
          await deleteVideo(model, job).catch(() => undefined)
          throw new Error(state.error || 'Scene generation stopped. Resume to retry.')
        }
        const clip = await downloadVideo(model, job, signal)
        if (!clip.size) {
          throw new Error('The video service returned an empty clip.')
        }
        await checkpoint(scene.studio && started !== undefined
          ? { clip, renderTime: { screenMs: Math.max(0, Date.now() - started) } }
          : { clip })
        await deleteVideo(model, job).catch(() => undefined)
        break
      } catch (error) {
        if (reconnecting && error instanceof ApiError && error.status === 404) {
          await checkpoint({})
          job = undefined
          continue
        }
        throw error
      }
    }
  }
  return current
}
