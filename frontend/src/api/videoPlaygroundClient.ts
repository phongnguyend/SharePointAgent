import type { MuseTalkQuality } from '../pages/museTalkQuality'
import { API_BASE, authorizedFetch } from '../auth'
import { downloadBlob, request, toError } from './http'

export type VideoModel = { id: string; name: string; streaming: boolean; audio: boolean; configured: boolean }
export type VideoJob = { id: string; status: 'queued' | 'running' | 'completed' | 'cancelled' | 'failed'; progress: number; seed: number; error: string | null }
export type VideoSettings = { prompt: string; negativePrompt: string; frames: number; steps: number; seed: number; outputFps?: 16 | 32 }
const base = '/api/admin/video-playground'
const jobPath = (model: string, id: string) => `${base}/${encodeURIComponent(model)}/jobs/${encodeURIComponent(id)}`
export const getVideoOptions = (signal: AbortSignal) => request<{ models: VideoModel[] }>(`${base}/options`, { signal })
export const createVideo = (model: string, settings: VideoSettings, signal: AbortSignal) => request<VideoJob>(`${base}/${encodeURIComponent(model)}/jobs`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings), signal,
})
export const getVideo = (model: string, id: string, signal: AbortSignal) => request<VideoJob>(jobPath(model, id), { signal })
export const deleteVideo = (model: string, id: string) => request<void>(jobPath(model, id), { method: 'DELETE' })
export const downloadVideo = (model: string, id: string, signal: AbortSignal) => downloadBlob(`${jobPath(model, id)}/content`, signal)

export type PresenterModel = 'longcat' | 'musetalk'
export type PresenterSettings = { portrait?: string; seed: number; prompt: string; referenceFrame?: number; quality?: MuseTalkQuality }

export function presenterSeed() {
  return crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff
}

export function presenterPrompt(dialogue: string) {
  return 'A close-up of a professional presenter speaking directly to camera. ' +
    (dialogue ? 'The presenter says aloud, "' + dialogue.slice(0, 1500) + '". ' : '') +
    'The lips part immediately, opening, rounding and closing with each syllable. ' +
    'The jaw moves visibly with speech and the teeth are briefly visible. Natural blinking. One continuous studio shot.'
}

export function createPresenter(model: PresenterModel, profile: 'female' | 'male', pcm: string, signal: AbortSignal, settings: PresenterSettings) {
  const { prompt, seed, portrait } = settings
  return request<VideoJob>(base + '/' + model + '/jobs/presenter', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      profile, pcm, seed, portrait,
      prompt: model === 'longcat' ? prompt : undefined,
      quality: model === 'musetalk' ? settings.quality : undefined,
      referenceFrame: model === 'musetalk' && !portrait ? settings.referenceFrame : undefined,
    }), signal,
  })
}

export async function streamVideo(model: string, id: string, signal: AbortSignal, frame: (data: string) => void, status: (job: VideoJob) => void) {
  const response = await authorizedFetch(`${API_BASE}${jobPath(model, id)}/stream`, { signal })
  if (!response.ok) {
    throw await toError(response)
  }
  if (!response.body) {
    throw new Error('Streaming is unavailable in this browser.')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) {
        break
      }
      buffer += decoder.decode(value, { stream: true })
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const event = JSON.parse(buffer.slice(0, newline))
        buffer = buffer.slice(newline + 1)
        if (event.type === 'frame') {
          frame(`data:image/jpeg;base64,${event.data}`)
        } else if (event.type === 'status') {
          status(event as VideoJob)
        }
        newline = buffer.indexOf('\n')
      }
      if (buffer.length > 2 * 1024 * 1024) {
        throw new Error('Invalid video stream.')
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}
