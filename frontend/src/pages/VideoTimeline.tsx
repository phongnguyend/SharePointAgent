import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Download, RefreshCw, Film, Mic, Pause, Pencil, Play, Plus, Trash2, UserRound } from 'lucide-react'
import { API_BASE, signedInAccount } from '../auth'
import { ApiError } from '../api/http'
import { deleteVideo, type VideoSettings } from '../api/videoPlaygroundClient'
import { Modal } from '../components/Modal'
import { ErrorBanner } from '../components/ui'
import { assignPresenters, canRenderPresenter, openTimeline, presenterLabel, presenterPass, renderTimeline, timelineData, type Scene } from './timelineJobs'
import { matchesSpeech, screenFps, speechFrames, speechRate } from './screenTiming'
import { automaticVoice, outputFrames, planVideo, studioFps, timelineVoice } from './studioPlan'
import { elapsedLabel, generationTimes } from './studioGeneration'
import { PresenterTimingPanel } from './PresenterTimingPanel'
import type { Timing } from './presenterTiming'
import type { StudioProps } from './VideoStudioPage'

type Props = {
  studio?: StudioProps
  model: string
  configured: boolean
  settings: VideoSettings
  valid: boolean
  active: boolean
  load: (settings: VideoSettings) => void
  onBusy: (busy: boolean) => void
}

export function VideoTimeline({ model, configured, settings, valid, active, load, onBusy, studio }: Props) {
  const account = signedInAccount()
  const key = JSON.stringify([API_BASE, account?.homeAccountId, account?.tenantId, studio ? 'studio-' + model : model])
  const fps = studioFps(model)
  const [draft, setDraft] = useState<Scene>()
  const [replace, setReplace] = useState<boolean | 'transfer'>()
  const [incoming, setIncoming] = useState(studio?.incoming ?? [])
  const [{ scenes: saved, revision }, setProject] = useState({ scenes: [] as Scene[], revision: '' })
  const channel = useRef<BroadcastChannel | null>(null)
  const [waiting, setWaiting] = useState(false)
  const [ready, setReady] = useState(false)
  const sourceScenes = ready && !saved.length ? incoming : saved
  const presenter = model === 'screens' && studio?.narration !== 'off' ? studio?.presenter : undefined
  const scenes = model === 'screens' ? assignPresenters(sourceScenes, presenter) : sourceScenes
  const outdatedPlan = !!studio && scenes.some(scene => !scene.studio?.composition?.blocks?.length)
  const canTransfer = saved.length > 0 && incoming.length > 0 && !saved.some(s => s.job)
    && (saved.length !== incoming.length || saved.some((s, i) => s.id !== incoming[i].id
      || s.settings.prompt !== incoming[i].settings.prompt || s.speech?.revision !== incoming[i].speech?.revision
      || JSON.stringify(s.studio) !== JSON.stringify(incoming[i].studio)))
  const [editing, setEditing] = useState('')
  const [remove, setRemove] = useState<Scene | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [timing, setTiming] = useState<Timing>()
  const [progress, setProgress] = useState('')
  const [preview, setPreview] = useState<{ blob: Blob; name: string }>()
  const [url, setUrl] = useState('')
  const db = useRef<IDBDatabase | null>(null)
  const controller = useRef<AbortController | null>(null)
  const player = useRef<HTMLVideoElement>(null)
  const audio = useRef<HTMLAudioElement>(null)
  const voicePreview = preview?.name.endsWith('.wav')
  useEffect(() => {
    setPreview(previous => previous?.name.endsWith('.wav') ? previous : undefined)
  }, [presenter])
  const finished = scenes.filter(scene => scene.clip).length
  const complete = scenes.length > 0 && finished === scenes.length
  const narration = studio?.narration ?? 'off'
  const screens = model === 'screens'
  const narrated = !!studio && narration !== 'off'
  const planned = studio ? scenes.reduce((sum, scene) => sum + scene.studio!.seconds, 0) : 0
  const selectedVoice = !narrated ? '' : narration === 'auto' ? automaticVoice(scenes) : narration
  const hasVoice = (s: Scene) => narrated && !!selectedVoice && matchesSpeech(s, selectedVoice)
  const presenterScenes = screens ? scenes.filter(scene => scene.presenter) : []
  const measured = scenes.filter(hasVoice).length
  const needsVoice = narrated && measured < scenes.length
  const changeAudio = screens && scenes.some(s => s.clip && s.studio?.voice !== (selectedVoice || ''))
  const elapsed = studio ? generationTimes(scenes, hasVoice, changeAudio) : undefined
  const secondsFor = (scene: Scene) => hasVoice(scene) ? speechFrames(scene.speech!.samples) / screenFps
    : screens ? scene.studio!.seconds : scene.settings.frames / fps
  const duration = scenes.reduce((sum, scene) => sum + secondsFor(scene), 0)
  const other = scenes.find(scene => scene.id !== editing)
  const mismatch = other && other.settings.outputFps !== settings.outputFps

  useEffect(() => {
    if (!account || !navigator.locks) {
      setError('Timelines require a signed-in account and browser support for Web Locks.')
      return
    }
    let closed = false
    setReady(false)
    const updates = new BroadcastChannel('video:' + key)
    channel.current = updates
    async function connect() {
      const store = await openTimeline()
      if (closed) {
        store.close()
        return
      }
      db.current = store
      async function refresh() {
        const saved = await timelineData(store, key)
        if (!closed && !controller.current) {
          setProject(saved)
          setDraft(undefined)
          setEditing('')
          setRemove(null)
          setPreview(undefined)
          setReady(true)
        }
      }
      updates.onmessage = () => {
        void refresh().catch(cause => setError(cause.message))
      }
      await refresh()
    }
    void connect().catch(cause => {
      if (!closed) {
        setError(cause.message)
      }
    })
    return () => {
      closed = true
      controller.current?.abort()
      updates.close()
      channel.current = null
      db.current?.close()
      db.current = null
    }
  }, [key, !!account])

  useEffect(() => {
    if (!preview) {
      setUrl('')
      return
    }
    const src = URL.createObjectURL(preview.blob)
    setUrl(src)
    return () => URL.revokeObjectURL(src)
  }, [preview])

  useEffect(() => {
    if (!active) {
      player.current?.pause()
      audio.current?.pause()
    }
  }, [active])

  useEffect(() => {
    setPreview(undefined)
  }, [narration])

  async function save(next: Scene[]) {
    if (!db.current) {
      throw new Error('Timeline closed.')
    }
    const saved = await timelineData(db.current, key, next)
    setIncoming([])
    setProject(saved)
    channel.current?.postMessage(saved.revision)
    setPreview(undefined)
  }

  async function perform(action: string, work: (signal: AbortSignal) => Promise<void>) {
    if (controller.current) {
      return
    }
    const request = new AbortController()
    controller.current = request
    setError('')
    setBusy(action)
    onBusy(true)
    try {
      // Idle views never hold a lock. Serialize changes across browser and request tabs.
      setWaiting(true)
      await navigator.locks.request('video:' + key, { signal: request.signal }, async () => {
        setWaiting(false)
        if (!db.current) {
          return
        }
        const latest = await timelineData(db.current, key)
        request.signal.throwIfAborted()
        if (latest.revision !== revision) {
          setProject(latest)
          setDraft(undefined)
          setEditing('')
          setRemove(null)
          setPreview(undefined)
          setError('Another tab updated the timeline. The latest scenes are loaded. Review them before retrying.')
          return
        }
        await work(request.signal)
      })
    } catch (cause) {
      if (!request.signal.aborted) {
        setError(cause instanceof Error ? cause.message : 'Timeline operation failed.')
      }
    } finally {
      controller.current = null
      setWaiting(false)
      setBusy('')
      setTiming(undefined)
      setProgress('')
      onBusy(false)
    }
  }

  function move(index: number, delta: number) {
    const next = scenes.slice()
    next.splice(index + delta, 0, ...next.splice(index, 1))
    void perform('Saving', () => save(next))
  }

  function add() {
    const scene = { id: editing || crypto.randomUUID(), settings }
    const next = editing ? scenes.map(item => item.id === editing ? scene : item) : [...scenes, scene]
    void perform('Saving', async () => {
      await save(next)
      setEditing('')
    })
  }

  function discard(scene: Scene, cancelOnly = false) {
    setRemove(null)
    void perform('Saving', async () => {
      if (scene.job) {
        try {
          await deleteVideo(model, scene.job)
        } catch (cause) {
          if (!(cause instanceof ApiError && cause.status === 404)) {
            throw cause
          }
        }
      }
      await save(cancelOnly ? scenes.map(item => item === scene ? { ...item, job: undefined } : item)
        : scenes.filter(item => item !== scene))
      if (draft?.id === scene.id) {
        setDraft(undefined)
      }
      if (editing === scene.id) {
        setEditing('')
      }
    })
  }

  async function produce(source: Scene[], signal: AbortSignal, stage: 'all' | 'voice' | 'output' = 'all') {
    setPreview(undefined)
    const report = (i: number, percent: number) => {
      setProgress((screens ? 'Rendering screen ' : 'Scene ') + (i + 1) + ' of ' + source.length + ' \u00b7 ' + percent + '%')
    }
    let clips: Scene[]
    let voice = ''
    let timed = source
    if (studio && (screens || narrated)) {
      const { prepareNarration } = await import('./renderScreens')
      if (stage === 'output') {
        voice = narrated ? selectedVoice || '' : ''
        if (narrated && (!voice || source.some(scene => !matchesSpeech(scene, voice)))) {
          throw new Error('Generate voice before rendering this output.')
        }
      } else {
        voice = await timelineVoice(source, narration, signal)
      }
      timed = await prepareNarration(source, voice, signal, save, setProgress, {
        force: stage === 'voice' && !needsVoice, footage: !screens, automatic: narration === 'auto',
      })
      signal.throwIfAborted()
      if (stage === 'voice') {
        return
      }
    }
    if (screens) {
      setProgress('Preparing animation...')
      const { renderScreens } = await import('./renderScreens')
      clips = await renderScreens(assignPresenters(timed, presenter), signal, save, report, voice, setTiming)
    } else {
      if (voice) {
        timed = timed.map(scene => scene.clip || scene.job || scene.studio?.customDuration ? scene : {
          ...scene, settings: { ...scene.settings, frames: outputFrames(model, speechFrames(scene.speech!.samples) / screenFps) },
        })
      }
      clips = await renderTimeline(model, timed, signal, save, report)
    }
    signal.throwIfAborted()
    setProgress('Joining scenes...')
    const { joinScenes } = await import('./joinScenes')
    const blob = await joinScenes(clips, fps, model === 'ltx2' || !!voice, signal, !!voice && !screens)
    setPreview({ blob, name: model + '-timeline.mp4' })
  }

  function regeneratePresenters(selected: Scene[]) {
    void perform('Rendering', async signal => {
      const voice = selectedVoice || ''
      const { source, ids, checkpoint } = presenterPass(sourceScenes, selected, voice)
      setProgress('Preparing presenter...')
      const { renderScreens } = await import('./renderScreens')
      const rendered = await renderScreens(source, signal, next => save(checkpoint(next)), (index, percent) => {
        setProgress('Rendering presenter on screen ' + (index + 1) + ' · ' + percent + '%')
      }, voice, setTiming, ids)
      signal.throwIfAborted()
      if (selected.length === 1) {
        const index = rendered.findIndex(scene => scene.id === selected[0].id)
        setPreview({ blob: rendered[index].clip!, name: model + '-scene-' + (index + 1) + '.mp4' })
      } else if (rendered.every(scene => scene.clip && scene.studio?.voice === voice) && !needsVoice) {
        setProgress('Joining scenes...')
        const { joinScenes } = await import('./joinScenes')
        const blob = await joinScenes(rendered, fps, true, signal, false)
        setPreview({ blob, name: model + '-timeline.mp4' })
      }
    })
  }

  function render(regenerate = false) {
    const source = regenerate ? scenes.map(scene => ({
      ...scene, clip: undefined,
      settings: screens ? scene.settings : { ...scene.settings, seed: crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff },
    })) : scenes
    void perform('Rendering', signal => produce(source, signal, 'output'))
  }

  function transfer() {
    setReplace(undefined)
    void perform('Saving', () => save(incoming))
  }

  function plan(immediate: boolean) {
    if (!studio) {
      return
    }
    if (scenes.length && replace === undefined) {
      setReplace(immediate)
      return
    }
    setReplace(undefined)
    void perform('Rendering', async signal => {
      setProgress('Planning scenes...')
      const next = await planVideo(studio.prompt, model, signal, studio.director)
      signal.throwIfAborted()
      await save(next)
      if (immediate) {
        await produce(next, signal)
      }
    })
  }

  function commit() {
    if (!draft) {
      return
    }
    const speech = draft.speech?.text === draft.studio?.narration ? draft.speech : undefined
    const frames = screens
      ? speech && draft.studio?.voice === speech.voice ? speechFrames(speech.samples) : draft.studio!.seconds * fps
      : draft.settings.frames
    const original = scenes.find(scene => scene.id === draft.id)
    const clip = !screens && original?.settings === draft.settings ? original.clip : undefined
    const updated = { ...draft, speech, clip, settings: { ...draft.settings, frames } }
    void perform('Saving', async () => {
      await save(scenes.map(scene => scene.id === draft.id ? updated : scene))
      setDraft(undefined)
    })
  }

  function renderLabel() {
    if (studio && (!complete || changeAudio)) {
      return finished && !changeAudio ? 'Resume output' : 'Render output'
    }
    if (complete) {
      return 'Assemble MP4'
    }
    return scenes.some(scene => scene.clip || scene.job) ? 'Resume timeline' : 'Generate timeline'
  }

  let start = 0
  const timeline = <div className="decision-panel video-output">
    <div className="decision-panel-heading">
      <h3>Timeline</h3>
      <span className="video-meta">{changeAudio ? 0 : finished}/{scenes.length} ready · {duration.toFixed(1)} s</span>
    </div>
    <div className="timeline-body">
      {error && <ErrorBanner message={error} />}
      {studio && scenes.length > 0 && <div className="studio-timing" role="status">
        <span>Planned <strong>{planned.toFixed(1)} s</strong></span>
        {narrated && <span>Voice <strong>{measured}/{scenes.length}</strong></span>}
        <span>{needsVoice ? 'Current' : 'Video'} <strong>{duration.toFixed(1)} s</strong></span>
      </div>}
      {elapsed && scenes.length > 0 && <section className="studio-generation" aria-label="Generation time">
        <strong>Generation time</strong>
        <div className="studio-timing">
          <span>Plan <strong>{elapsedLabel(elapsed.plan)}</strong></span>
          <span>Voice <strong>{elapsedLabel(elapsed.voice)}</strong></span>
          {screens && <span>Presenter <strong>{elapsedLabel(elapsed.presenter)}</strong></span>}
          <span>{screens ? 'Screens' : 'Shots'} <strong>{elapsedLabel(elapsed.screen)}</strong></span>
        </div>
      </section>}
      <div className="video-meta">{screens
        ? 'Saved in this browser. Narration sets each screen length, including 0.2 s before and 0.4 s after speech.'
        : 'Scenes and clips stay in this browser for this account. Pause stops the queue. Submitted jobs keep running until you cancel them or they finish.'}</div>
      {studio && scenes.length > 0 && <div className="video-meta">
        <strong>{scenes[0].studio?.project}</strong>
        {narrated ? ' \u00b7 ' + (selectedVoice || 'Auto narration') : screens ? ' \u00b7 Captions only' : ''}
      </div>}
      {canTransfer && <button type="button" disabled={!!busy || !!draft} onClick={() => setReplace('transfer')}>
        Use previous storyboard ({incoming[0].studio?.project})
      </button>}
      {!outdatedPlan && needsVoice && <span className="video-meta" role="status">Generate voice to time this output. Your storyboard stays the same.</span>}
      {!studio && <div className="row">
        <button type="button" disabled={!ready || !!busy || !valid || !!mismatch} onClick={add}>
          <Plus size={15} />{editing ? 'Save scene' : 'Add scene'}
        </button>
        {editing && <button type="button" disabled={!!busy} onClick={() => setEditing('')}>Cancel edit</button>}
        {mismatch && <span className="video-meta">Match the timeline frame rate ({other.settings.outputFps ?? 16} fps).</span>}
      </div>}
      {!scenes.length && ready && <div className="video-empty"><Film size={28} />{studio ? 'Describe a video to plan its scenes and timing.' : 'Set the prompt and duration, then add your first scene.'}</div>}
      {outdatedPlan && <div className="video-notice">This storyboard uses an older format. Plan scenes again to create dynamic screens.</div>}
      <ol className="timeline-list">
        {scenes.map((scene, index) => {
          const seconds = secondsFor(scene)
          const times = studio ? generationTimes([scene], hasVoice, changeAudio) : undefined
          const position = start
          start += seconds
          const name = 'scene ' + (index + 1)
          return <li key={scene.id} data-presenter={scene.presenter ? 'active' : screens && scene.studio?.showPresenter ? 'planned' : undefined}
            data-editing={scene.id === (draft?.id ?? editing)}>
            <div className="timeline-copy">
              <span className="video-meta">{index + 1} · {position.toFixed(1)}–{start.toFixed(1)} s · {scene.clip && !changeAudio ? 'Ready' : scene.job ? 'Submitted' : hasVoice(scene) ? 'Voice ready' : 'Pending'}</span>
              {scene.presenter && <span className="timeline-presenter"><UserRound size={14} />{presenterLabel(scene.presenter)}</span>}
              {screens && scene.studio?.showPresenter && !scene.presenter && <span className="timeline-presenter"><UserRound size={14} />Presenter planned · off</span>}
              {screens && <span className="video-meta">Planned {scene.studio!.seconds} s
                {scene.speech && hasVoice(scene) && <> · Voice {(scene.speech.samples / speechRate).toFixed(2)} s · Screen {seconds.toFixed(2)} s</>}
              </span>}
              {times && (times.voice !== undefined || times.screen !== undefined) && <span className="video-meta">
                Generation · {[
                  times.voice !== undefined && 'Voice ' + elapsedLabel(times.voice),
                  times.presenter !== undefined && 'Presenter ' + elapsedLabel(times.presenter),
                  times.screen !== undefined && (screens ? 'Screen ' : 'Shot ') + elapsedLabel(times.screen),
                ].filter(Boolean).join(' \u00b7 ')}
              </span>}
              <strong title={scene.settings.prompt}>{scene.studio?.title ?? scene.settings.prompt}</strong>
              {studio && <span className="studio-summary">{model === 'screens' ? scene.studio?.narration : scene.settings.prompt}</span>}
            </div>
            <div className="timeline-controls">
              {!outdatedPlan && screens && scene.presenter && <button type="button" className="timeline-refresh"
                aria-label={'Regenerate presenter for ' + name}
                title={hasVoice(scene) ? 'Reuse saved voice and refresh only this screen' : 'Generate voice for this screen first'}
                disabled={!!busy || !!draft || !canRenderPresenter(scene, selectedVoice || '')}
                onClick={() => regeneratePresenters([scene])}><RefreshCw size={14} />Regenerate presenter</button>}
              {hasVoice(scene) && <button type="button" title={'Preview voice for ' + name} disabled={!!busy}
                onClick={() => setPreview({ blob: scene.speech!.wav, name: 'voice-' + (index + 1) + '.wav' })}><Mic size={14} /></button>}
              {scene.clip && !changeAudio && <button type="button" title={'Preview ' + name} disabled={!!busy}
                onClick={() => setPreview({ blob: scene.clip!, name: model + '-scene-' + (index + 1) + '.mp4' })}><Play size={14} /></button>}
              {scene.job ? <button type="button" disabled={!!busy} onClick={() => discard(scene, true)}>Cancel job</button>
                : <button type="button" title={'Edit ' + name} disabled={outdatedPlan || !!busy} onClick={() => {
                  if (studio) {
                    setDraft(scene)
                    return
                  }
                  setEditing(scene.id)
                  load(scene.settings)
                }}><Pencil size={14} /></button>}
              <button type="button" title={'Move ' + name + ' up'} disabled={!!busy || !index} onClick={() => move(index, -1)}><ArrowUp size={14} /></button>
              <button type="button" title={'Move ' + name + ' down'} disabled={!!busy || index === scenes.length - 1} onClick={() => move(index, 1)}><ArrowDown size={14} /></button>
              <button type="button" title={'Remove ' + name} disabled={!!busy} onClick={() => setRemove(scene)}><Trash2 size={14} /></button>
            </div>
          </li>
        })}
      </ol>
      {(editing || draft) && <span className="video-meta">{screens || !studio ? 'Saving replaces this scene and clears its generated clip.' : 'Changing the shot prompt or duration clears its clip. Narration edits keep the footage.'}</span>}
      {timing && <PresenterTimingPanel timing={timing} />}
      {preview && url && (voicePreview ? <audio controls src={url} ref={audio} /> : <video controls src={url} ref={player} />)}
    </div>
    <div className="video-actions">
      {waiting ? <>
        <span role="status" className="video-meta">Waiting for the other timeline operation to finish...</span>
        <button type="button" onClick={() => controller.current?.abort()}>Stop waiting</button>
      </> : busy === 'Rendering' ? <>
        <button type="button" onClick={() => controller.current?.abort()}><Pause size={15} />Pause</button>
        <span role="status" className="video-meta">{progress}</span>
      </> : <>
        {!outdatedPlan && narrated && scenes.length > 0 && <button type="button" disabled={!!busy || !!draft}
          onClick={() => void perform('Rendering', signal => produce(scenes, signal, 'voice'))}>
          <Mic size={15} />{needsVoice ? 'Generate voice' : 'Regenerate voice'}</button>}
        {!outdatedPlan && presenterScenes.length > 1 && <button type="button"
          title="Reuse saved voices and refresh only screens with a presenter"
          disabled={!!busy || !!draft || presenterScenes.some(scene => !canRenderPresenter(scene, selectedVoice || ''))}
          onClick={() => regeneratePresenters(presenterScenes)}><RefreshCw size={15} />Regenerate all presenters</button>}
        {!outdatedPlan && studio && complete && !changeAudio && <button type="button" title={screens ? 'Render all screens again' : 'Generate all shots again with new seeds'} disabled={!!busy || !!draft || !configured || needsVoice}
          onClick={() => render(true)}>Regenerate output</button>}
        <button type="button" className="primary" disabled={outdatedPlan || !scenes.length || needsVoice || !!busy || !!editing || !!draft || (!configured && !complete)}
          onClick={() => render()}><Play size={15} />{renderLabel()}</button>
      </>}
      {preview && url && <a className="button" href={url} download={preview.name}><Download size={15} />Download {voicePreview ? 'WAV' : 'MP4'}</a>}
    </div>
    <Modal open={replace !== undefined} title="Replace this Studio timeline?" onClose={() => setReplace(undefined)} footer={<>
      <button type="button" onClick={() => setReplace(undefined)}>Keep timeline</button>
      <button type="button" onClick={() => replace === 'transfer' ? transfer() : plan(!!replace)}>Replace timeline</button>
    </>}>The new plan will replace the current scenes and saved clips. Download any videos you want to keep first.</Modal>
    <Modal open={!!remove} title="Remove scene?" onClose={() => setRemove(null)} footer={<>
      <button type="button" onClick={() => setRemove(null)}>Keep scene</button>
      <button type="button" onClick={() => remove && discard(remove)}>Remove scene</button>
    </>}>This deletes the saved scene and its clip from this browser and cancels any associated job.</Modal>
  </div>
  if (!studio) {
    return timeline
  }
  const submitted = scenes.some(scene => !!scene.job)
  return <>
    {submitted && <span className="video-meta">Resume or cancel submitted jobs before replacing the plan.</span>}
    <div className="decision-playground-grid">
      {studio.editor(plan, ready && !submitted, draft, setDraft, commit, scenes, ready)}
      {timeline}
    </div>
  </>
}
