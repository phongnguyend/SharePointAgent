import { request } from './http'

const base = '/api/admin/ai-avatar-playground'
export type Motion = { fps: number; names: string[]; frames: number[][] }

export async function isAudio2FaceConfigured(signal: AbortSignal) {
  const options = await request<{ audio2face: boolean }>(base + '/options', { signal })
  return options.audio2face
}

export async function animateSpeech(blob: Blob, signal: AbortSignal) {
  const audio = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(await blob.arrayBuffer())
  if (audio.duration > 60 || !audio.length) {
    throw new Error('Use an audio clip up to 60 seconds long.')
  }
  const context = new OfflineAudioContext(1, audio.length, 16000)
  const source = context.createBufferSource()
  source.buffer = audio
  source.connect(context.destination)
  source.start()
  const mono = (await context.startRendering()).getChannelData(0)
  const pcm = Int16Array.from(mono, sample => Math.round(Math.max(-1, Math.min(1, sample)) * 32767))
  const result = await request<Motion>(base + '/audio2face', {
    method: 'POST', body: pcm, signal, headers: { 'Content-Type': 'application/octet-stream' },
  })
  if (result.fps !== 30 || !result.frames?.length || !result.names?.includes('jawOpen')
    || result.frames.some(frame => frame.length !== result.names.length || !frame.every(Number.isFinite))) {
    throw new Error('The avatar returned invalid animation data.')
  }
  return result
}
