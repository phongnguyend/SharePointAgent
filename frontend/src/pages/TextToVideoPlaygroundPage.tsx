import { useEffect, useRef, useState } from 'react'
import { Download, Film, Info, Play, RefreshCw, Video } from 'lucide-react'
import { PlaygroundRequestTabs, type PlaygroundRequestTab } from '../components/PlaygroundRequestTabs'
import { ErrorBanner } from '../components/ui'
import { createVideo, deleteVideo, downloadVideo, getVideo, getVideoOptions, streamVideo, type VideoJob, type VideoModel } from '../api/videoPlaygroundClient'
import { VideoTimeline } from './VideoTimeline'
import './TextToVideoPlaygroundPage.css'

type ModelProps = { model: 'wan21' | 'self-forcing' | 'ltx2'; label: string }

export default function TextToVideoPlaygroundPage({ active, model, label }: ModelProps & { active: boolean }) {
  return <PlaygroundRequestTabs label={label} active={active}>
    {tab => <VideoRequest model={model} label={label} tab={tab} />}
  </PlaygroundRequestTabs>
}

function VideoRequest({ tab, model, label }: ModelProps & { tab: PlaygroundRequestTab }) {
  const [models, setModels] = useState<VideoModel[]>([])
  const streaming = model === 'self-forcing'
  const withAudio = model === 'ltx2'
  const fps = withAudio ? 24 : 16
  const longDurations = streaming ? [15, 30, 60] : [10, 15, 30]
  const [prompt, setPrompt] = useState(withAudio
    ? 'A bronze bell swings in a hilltop tower. Each strike rings out over the valley as birds chirp in the distance.'
    : 'A small sailboat glides across a calm lake at sunrise. Gentle ripples reflect the warm sky as the camera slowly pans to follow the boat.')
  const [negativePrompt, setNegativePrompt] = useState('')
  const [frames, setFrames] = useState(withAudio ? 81 : 33)
  const [outputFps, setOutputFps] = useState<16 | 32>(16)
  const [resultFps, setResultFps] = useState(fps)
  const [steps, setSteps] = useState(30)
  const [seed, setSeed] = useState(42)
  const [job, setJob] = useState<VideoJob | null>(null)
  const [singleRunning, setRunning] = useState(false)
  const [timeline, setTimeline] = useState(false)
  const [timelineBusy, setTimelineBusy] = useState(false)
  const running = singleRunning || timelineBusy
  const settings = { prompt, negativePrompt: streaming ? '' : negativePrompt, frames, steps: streaming ? 4 : steps, seed,
    outputFps: streaming && outputFps === 32 ? outputFps : undefined }
  const valid = !!prompt.trim() && Number.isInteger(seed) && seed >= 0 && seed <= 2147483647 &&
    (streaming || (Number.isInteger(steps) && steps >= 10 && steps <= 50))
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [preview, setPreview] = useState('')
  const [blob, setBlob] = useState<Blob | null>(null)
  const [liveFrame, setLiveFrame] = useState('')
  const [previewInterrupted, setPreviewInterrupted] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const controller = useRef<AbortController | null>(null)
  const currentJob = useRef<{ model: string; id: string } | null>(null)
  const frameQueue = useRef<string[]>([])
  const previewDelay = useRef(1000 / fps)
  const video = useRef<HTMLVideoElement>(null)
  const selected = models.find(item => item.id === model)
  const { id, onSummary } = tab
  useEffect(() => onSummary(id, timeline ? 'Timeline' : elapsed ? `${elapsed.toFixed(1)}s` : '', running), [id, onSummary, elapsed, running, timeline])
  useEffect(() => () => {
    controller.current?.abort()
    const current = currentJob.current
    if (current) {
      void deleteVideo(current.model, current.id).catch(() => undefined)
    }
  }, [])
  useEffect(() => {
    if (!streaming || !singleRunning) {
      return
    }
    let timer: number
    const playNext = () => {
      const next = frameQueue.current.shift()
      if (next) {
        setLiveFrame(next)
      }
      const delay = next && frameQueue.current.length < fps ? previewDelay.current : 1000 / fps
      timer = window.setTimeout(playNext, delay)
    }
    playNext()
    return () => window.clearTimeout(timer)
  }, [streaming, singleRunning, fps])
  useEffect(() => {
    if (!tab.active) {
      video.current?.pause()
      return
    }
    const request = new AbortController()
    void getVideoOptions(request.signal).then(value => setModels(value.models)).catch(cause => {
      if (!request.signal.aborted) {
        setError(cause instanceof Error ? cause.message : 'Could not load video configuration.')
      }
    })
    return () => request.abort()
  }, [tab.active, reload])
  useEffect(() => {
    if (!blob) {
      setPreview('')
      return
    }
    const url = URL.createObjectURL(blob)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [blob])

  const remove = async () => {
    const current = currentJob.current
    if (current) {
      await deleteVideo(current.model, current.id)
      if (!running) {
        currentJob.current = null
        setJob(null)
      }
    }
  }
  const run = async () => {
    if (controller.current || !selected?.configured) {
      return
    }
    const request = new AbortController()
    controller.current = request
    setRunning(true)
    setError('')
    setBlob(null)
    setLiveFrame('')
    setPreviewInterrupted(false)
    frameQueue.current = []
    previewDelay.current = 1000 / fps
    const start = performance.now()
    try {
      await remove()
      setResultFps(streaming ? outputFps : fps)
      const created = await createVideo(model, settings, request.signal)
      currentJob.current = { model, id: created.id }
      setJob(created)
      if (streaming) {
        let sampleStart = 0
        let sampleCount = 0
        try {
          await streamVideo(model, created.id, request.signal, frame => {
            // Pace long previews to measured delivery across GPU bursts.
            const now = performance.now()
            if (!sampleStart) {
              sampleStart = now
            } else if (frames > 81 && now - sampleStart >= 1000) {
              previewDelay.current = Math.max(1000 / fps, Math.min(250, (now - sampleStart) / sampleCount))
              sampleStart = now
              sampleCount = 0
            }
            sampleCount += 1
            // Keep the preview within two seconds of the newest generated frame.
            if (frameQueue.current.length >= fps * 2) {
              frameQueue.current.shift()
            }
            frameQueue.current.push(frame)
          }, setJob)
        } catch {
          request.signal.throwIfAborted()
          // The worker keeps encoding even if the streaming connection drops.
          setPreviewInterrupted(true)
        }
      }
      let state = await getVideo(model, created.id, request.signal)
      if (streaming && (state.status === 'queued' || state.status === 'running')) {
        setPreviewInterrupted(true)
      }
      while (state.status === 'queued' || state.status === 'running') {
        setJob(state)
        await new Promise<void>(resolve => window.setTimeout(resolve, 1000))
        request.signal.throwIfAborted()
        state = await getVideo(model, created.id, request.signal)
      }
      setJob(state)
      if (state.status === 'completed') {
        setBlob(await downloadVideo(model, created.id, request.signal))
      } else if (state.status === 'failed') {
        throw new Error(state.error ?? 'Video generation failed.')
      }
    } catch (cause) {
      if (!request.signal.aborted) {
        setError(cause instanceof Error ? cause.message : 'Video generation failed.')
      }
    } finally {
      setElapsed((performance.now() - start) / 1000)
      frameQueue.current = []
      controller.current = null
      setRunning(false)
    }
  }

  const reloadButton = <button type="button" className="ghost icon-only" title="Reload configuration" aria-label="Reload configuration"
    disabled={running} onClick={() => setReload(value => value + 1)}><RefreshCw size={15} /></button>

  return <section className="card video-playground">
    <div className="card-head decision-toolbar">
      <h2><Video size={18} />{label} · Text to video</h2>
      <div className="row">
        {selected?.configured && reloadButton}
        {tab.headerActions}
      </div>
    </div>
    <div className="card-body">
      <div className="playground-request-boundary">{tab.tabBar}
        <div className="playground-request-content video-content" role="tabpanel" id={tab.panelId} aria-labelledby={tab.tabId}>
          {error && <ErrorBanner message={error} />}
          {!selected?.configured && <div className="video-notice">
            <Info size={16} aria-hidden="true" />
            <span role="status">{models.length ? `Configure the ${label} endpoint and API key on the server to begin.`
              : error ? 'Configuration unavailable.' : 'Loading configuration…'}</span>
            {reloadButton}
          </div>}
          <div className="timeline-mode" role="group" aria-label="Video mode">
            <button type="button" disabled={running} aria-pressed={!timeline} onClick={() => setTimeline(false)}>Single clip</button>
            <button type="button" disabled={running} aria-pressed={timeline} onClick={() => setTimeline(true)}>Timeline</button>
          </div>
          <div className="decision-playground-grid">
            <div className="decision-panel video-editor">
              <div className="decision-panel-heading">
                <h3>Prompt</h3>
                <span className="video-meta">{prompt.length.toLocaleString()} / 2,000</span>
              </div>
              <div className="video-fields">
                <textarea aria-label="Prompt" placeholder={withAudio ? 'Describe the scene, movement, sounds and dialogue…' : 'Describe the scene, movement and camera angle…'} rows={5} maxLength={2000}
                  disabled={running} value={prompt} onChange={event => setPrompt(event.target.value)} />
                {!streaming && <label>Negative prompt
                  <textarea rows={2} placeholder="Optional · e.g. blur, subtitles, camera shake" maxLength={2000}
                    disabled={running} value={negativePrompt} onChange={event => setNegativePrompt(event.target.value)} />
                </label>}
                <fieldset disabled={running} className="video-settings" aria-label="Generation settings">
                  <label>Duration<select value={frames} onChange={event => setFrames(Number(event.target.value))}>
                    {[17, 33, 49, 81].map(value => <option key={value} value={value}>{(value / fps).toFixed(1)} s · {value} frames</option>)}
                    <optgroup label="Long video">
                      {longDurations.map(seconds => <option key={seconds} value={seconds * fps}>{seconds} s · {seconds * fps} frames</option>)}
                    </optgroup>
                  </select></label>
                  {streaming && <label>MP4 frame rate
                    <select value={outputFps} onChange={event => setOutputFps(event.target.value === '32' ? 32 : 16)}>
                      <option value={16}>16 fps · Native</option>
                      <option value={32}>32 fps · RIFE</option>
                    </select>
                  </label>}
                  {!streaming && <label>Inference steps<input type="number" min={10} max={50} value={steps} onChange={event => setSteps(Number(event.target.value))} /></label>}
                  <label>Seed<input type="number" min={0} max={2147483647} value={seed} onChange={event => setSeed(Number(event.target.value))} /></label>
                </fieldset>
                {streaming && outputFps === 32 && <span className="video-meta">
                  RIFE adds motion between frames in the MP4. The live preview uses the original frames.
                </span>}
                {model === 'wan21' && frames > 81 && <span className="video-meta">
                  Wan21 uses the last nine frames of each segment to continue the shot. Keep the subject and camera movement consistent. Playback starts when the MP4 is ready.
                </span>}
                {withAudio && frames > 81 && <span className="video-meta">
                  Video and stereo audio generate together. Longer clips take more GPU time. Playback starts when the MP4 is ready.
                </span>}
                {streaming && frames > 81 && <span className="video-meta">
                  One continuous shot. Longer clips can lose detail or drift from the prompt.
                </span>}
              </div>
              {!timeline && <div className="video-actions">
                <button type="button" className="primary" disabled={running || !selected?.configured || !valid}
                  onClick={() => void run()}><Play size={15} />{streaming ? 'Start streaming' : 'Generate video'}</button>
                {job && <button type="button" onClick={() => void remove().catch(cause => setError(cause instanceof Error ? cause.message : 'Could not cancel job.'))}>{running ? 'Cancel generation' : 'Delete server job'}</button>}
              </div>}
            </div>
            {timeline ? <VideoTimeline model={model} active={tab.active} configured={!!selected?.configured}
              settings={settings} valid={valid} onBusy={setTimelineBusy} load={scene => {
                setPrompt(scene.prompt)
                setNegativePrompt(scene.negativePrompt)
                setFrames(scene.frames)
                setSteps(scene.steps)
                setSeed(scene.seed)
                setOutputFps(scene.outputFps ?? 16)
              }} /> : <div className="decision-panel video-output">
              <div className="decision-panel-heading">
                <h3>{streaming ? 'Live preview' : 'Preview'}</h3>
                <span className="video-status" role="status" data-running={running}>
                  {job ? job.status : running ? 'Starting' : selected?.configured ? 'Ready' : 'Idle'}
                  {running && job && ` · ${job.progress}%`}
                </span>
              </div>
              <div className="video-stage" aria-busy={running}>
                {preview ? <video ref={video} controls src={preview} />
                  : liveFrame ? <img src={liveFrame} alt="Live generated video frame" />
                  : <div className="video-empty">
                    <Film size={32} strokeWidth={1.5} aria-hidden="true" />
                    {running ? (streaming ? 'Waiting for frames…' : 'Generating video…')
                      : streaming ? 'Start streaming to see frames as they arrive.' : 'Generate a video to preview it here.'}
                  </div>}
                {running && <progress value={job?.progress ?? 0} max={100} aria-label="Video generation progress" />}
                {running && previewInterrupted && <span className="video-meta" role="status">
                  Live preview interrupted. Checking for the finished MP4…
                </span>}
              </div>
              <div className="video-actions">
                <span className="video-meta">480p · {job || preview ? resultFps : streaming ? outputFps : fps} fps · {withAudio ? 'MP4 with stereo audio' : 'Silent MP4'}{job && ` · Seed ${job.seed}`}{elapsed > 0 && !running && ` · ${elapsed.toFixed(1)}s elapsed`}</span>
                {preview && <a className="button" href={preview} download="video.mp4"><Download size={15} />Download MP4</a>}
              </div>
            </div>}
          </div>
          <p className="decision-description">Server jobs expire after one hour or when the service restarts.</p>
        </div>
      </div>
    </div>
  </section>
}
