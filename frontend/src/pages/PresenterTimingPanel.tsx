import { useEffect, useState } from 'react'
import { Clock3 } from 'lucide-react'
import { presenterNames } from './timelineJobs'
import { estimateSeconds, type Timing } from './presenterTiming'

function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return Math.floor(seconds / 60) + 'm ' + String(seconds % 60).padStart(2, '0') + 's'
}

export function PresenterTimingPanel({ timing }: { timing: Timing }) {
  const [now, setNow] = useState(Date.now)
  const done = timing.phase === 'Complete'
  useEffect(() => {
    if (done) {
      return
    }
    const tick = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(tick)
  }, [done])
  const time = done ? timing.since : Math.max(now, timing.since)
  const remaining = estimateSeconds(timing, time)
  const durations = { ...timing.durations }
  if (!done) {
    durations[timing.phase] = (durations[timing.phase] ?? 0) + time - timing.since
  }
  const finish = remaining && remaining > 0
    ? new Date(time + remaining * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''
  return <section className="presenter-timing" aria-label={presenterNames[timing.model] + ' generation timing'}>
    <div><Clock3 size={14} />
      <strong>{timing.screen ? 'Screen ' + timing.screen + ' · ' : ''}{timing.phase}</strong>
      <span>{duration(time - timing.started)} elapsed</span>
      {timing.clips > 1 && <span>Clip {timing.clip} of {timing.clips}</span>}
      {timing.total > 0 && <span>{timing.completed}/{timing.total} {timing.model === 'musetalk' ? 'batches' : 'windows'} complete</span>}
    </div>
    {remaining !== undefined && <div>{finish
      ? 'Estimated generation finish ' + finish + ' · about ' + duration(remaining * 1000) + ' left'
      : 'Taking longer than estimated. Waiting for the next progress update.'}</div>}
    {!done && remaining !== undefined && <small>Based on GPU time for this {timing.screen ? 'screen' : 'shot'}. Queue, loading and export time are extra.</small>}
    <details>
      <summary>Stage timings</summary>
      <dl>{Object.entries(durations).map(([phase, ms]) =>
        <div key={phase}><dt>{phase}</dt><dd>{ms < 1000 ? '<1s' : duration(ms)}</dd></div>)}</dl>
    </details>
  </section>
}
