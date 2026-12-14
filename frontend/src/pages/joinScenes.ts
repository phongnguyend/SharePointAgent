import { leadSamples, screenFps, speechFrames, speechRate } from './screenTiming'
import { AudioBufferSource, BlobSource, BufferTarget, EncodedAudioPacketSource, EncodedPacketSink, EncodedVideoPacketSource,
  Input, MP4, Mp4OutputFormat, Output } from 'mediabunny'
import type { Scene } from './timelineJobs'

// All scenes come from the same model and use the same output frame rate.
// Copy packets in decode order, placing each track on the same presentation timeline.
export async function joinScenes(scenes: Scene[], fps: number, withAudio: boolean, signal: AbortSignal, voiceOver = false) {
  const speechTools = voiceOver ? await import('./renderScreens') : undefined
  await speechTools?.ensureAac()
  const narration = voiceOver ? new AudioBufferSource({ codec: 'aac', bitrate: 96000 }) : null
  const target = new BufferTarget()
  const output = new Output({ format: new Mp4OutputFormat(), target })
  const video = new EncodedVideoPacketSource('avc')
  const audio = withAudio && !voiceOver ? new EncodedAudioPacketSource('aac') : null
  output.addVideoTrack(video)
  if (narration) {
    output.addAudioTrack(narration)
  }
  if (audio) {
    output.addAudioTrack(audio)
  }
  await output.start()
  let offset = 0
  let audioPackets = 0
  try {
    for (const { clip, settings, speech } of scenes) {
      signal.throwIfAborted()
      if (!clip) {
        throw new Error('Generate all scenes before exporting.')
      }
      const input = new Input({ source: new BlobSource(clip), formats: [MP4] })
      try {
        const track = await input.getPrimaryVideoTrack()
        const config = await track?.getDecoderConfig()
        if (!track || !config || await track.getCodec() !== 'avc') {
          throw new Error('Expected an H.264 scene.')
        }
        const original = settings.frames / fps
        let duration = original
        if (narration && speechTools) {
          if (!speech) {
            throw new Error('Generate the voice for each scene before exporting.')
          }
          const frames = speechFrames(speech.samples)
          duration = frames / screenFps
          const buffer = new AudioBuffer({ length: frames * (speechRate / screenFps), sampleRate: speechRate, numberOfChannels: 1 })
          buffer.getChannelData(0).set((await speechTools.decode(speech.wav)).getChannelData(0), leadSamples)
          await narration.add(buffer)
        }
        // Retiming encoded footage keeps the original GPU clip reusable across voice changes.
        const scale = duration / original
        const start = await track.getFirstTimestamp()
        let count = 0
        for await (const packet of new EncodedPacketSink(track).packets()) {
          signal.throwIfAborted()
          await video.add(packet.clone({ timestamp: offset + (packet.timestamp - start) * scale, duration: packet.duration * scale }),
            count === 0 ? { decoderConfig: config } : undefined)
          count++
        }
        if (count !== settings.frames * (settings.outputFps === 32 ? 2 : 1)) {
          throw new Error('Incomplete scene. Regenerate it before exporting.')
        }
        if (audio) {
          const sound = await input.getPrimaryAudioTrack()
          const decoderConfig = await sound?.getDecoderConfig()
          if (!sound || !decoderConfig || await sound.getCodec() !== 'aac') {
            throw new Error('Expected an AAC soundtrack.')
          }
          // Round cumulative cuts to AAC-LC blocks rather than adding a padded block per clip.
          const block = 1024 / decoderConfig.sampleRate
          const boundary = (offset + duration) / block
          const end = clip === scenes[scenes.length - 1].clip ? Math.ceil(boundary) : Math.round(boundary)
          let first = true
          for await (const packet of new EncodedPacketSink(sound).packets()) {
            signal.throwIfAborted()
            // Drop AAC priming packets and keep padding from shifting later scenes.
            const time = packet.timestamp - start
            if (audioPackets >= end) {
              break
            }
            if (time < -0.00001) {
              continue
            }
            await audio.add(packet.clone({ timestamp: audioPackets * block, duration: block }),
              first ? { decoderConfig } : undefined)
            audioPackets++
            first = false
          }
          if (first) {
            throw new Error('The soundtrack is empty.')
          }
        }
        offset += duration
      } finally {
        input.dispose()
      }
    }
    narration?.close()
    await output.finalize()
    return new Blob([target.buffer!], { type: 'video/mp4' })
  } catch (error) {
    await output.cancel().catch(() => undefined)
    throw error
  }
}
