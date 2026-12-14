import type { PresenterTimer } from './presenterTiming'
import { createPresenter, deleteVideo, downloadVideo, getVideo, type PresenterModel, type PresenterSettings } from '../api/videoPlaygroundClient'

function encodePcm(samples: Float32Array) {
  const pcm = Int16Array.from(samples, value => Math.round(Math.max(-1, Math.min(1, value)) * 32767))
  const bytes = new Uint8Array(pcm.buffer)
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  }
  return btoa(binary)
}

export async function generatePresenter(model: PresenterModel, profile: 'female' | 'male', samples: Float32Array, signal: AbortSignal,
  report: (percent: number) => void, settings: PresenterSettings, timer?: PresenterTimer) {
  timer?.submit(samples.length)
  let job = await createPresenter(model, profile, encodePcm(samples), signal, settings)
  try {
    while (job.status === 'queued' || job.status === 'running') {
      timer?.progress(job.status, job.progress)
      report(job.progress)
      await new Promise(resolve => setTimeout(resolve, 1500))
      signal.throwIfAborted()
      job = await getVideo(model, job.id, signal)
    }
    if (job.status !== 'completed') {
      throw new Error(job.error || 'Presenter generation stopped.')
    }
    timer?.startDownload()
    return await downloadVideo(model, job.id, signal)
  } finally {
    await deleteVideo(model, job.id).catch(() => undefined)
  }
}
