import { useEffect, useRef, type RefObject } from 'react'
import { describeQuality, type MuseTalkQuality } from './museTalkQuality'

export function MuseTalkPreview({ master, url, otherUrl, quality, otherQuality }: {
  master: RefObject<HTMLVideoElement | null>
  url?: string
  otherUrl?: string
  quality: MuseTalkQuality
  otherQuality?: MuseTalkQuality
}) {
  const follower = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const a = master.current
    const b = follower.current
    if (!a || !b || !otherUrl) {
      return
    }
    let frame = 0
    const align = () => {
      if (b.readyState && Math.abs(a.currentTime - b.currentTime) > .035) {
        b.currentTime = a.currentTime
      }
    }
    function tick() {
      align()
      frame = requestAnimationFrame(tick)
    }
    const pause = () => {
      cancelAnimationFrame(frame)
      b.pause()
      align()
    }
    const play = () => {
      cancelAnimationFrame(frame)
      align()
      b.playbackRate = a.playbackRate
      void b.play().catch(() => {
        if (!a.paused && b.paused) {
          a.pause()
        }
      })
      frame = requestAnimationFrame(tick)
    }
    const rate = () => {
      b.playbackRate = a.playbackRate
    }
    a.addEventListener('playing', play)
    a.addEventListener('pause', pause)
    a.addEventListener('waiting', pause)
    a.addEventListener('seeked', align)
    a.addEventListener('ratechange', rate)
    b.addEventListener('loadedmetadata', align)
    if (!a.paused) {
      play()
    } else {
      align()
    }
    return () => {
      a.removeEventListener('playing', play)
      a.removeEventListener('pause', pause)
      a.removeEventListener('waiting', pause)
      a.removeEventListener('seeked', align)
      a.removeEventListener('ratechange', rate)
      b.removeEventListener('loadedmetadata', align)
      cancelAnimationFrame(frame)
      b.pause()
    }
  }, [master, url, otherUrl])
  return <div className="muse-preview">
    <div>
      <video ref={master} aria-label="Render A" src={url} controls playsInline loop />
      <span className="video-meta"><strong>A</strong> · {describeQuality(quality)}</span>
    </div>
    {otherQuality && <div>
      <video ref={follower} aria-label="Render B" src={otherUrl} muted playsInline loop />
      <span className="video-meta"><strong>B</strong> · {describeQuality(otherQuality)}</span>
    </div>}
  </div>
}
