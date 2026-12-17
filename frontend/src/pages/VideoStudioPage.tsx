import { blockTextError, graphicError } from './screenGraphics'
import { CompositionEditor } from './CompositionEditor'
import { useEffect, useState } from 'react'
import { Clapperboard, Eye, ListVideo, Sparkles } from 'lucide-react'
import { DirectorPromptDialog } from './DirectorPromptDialog'
import type { LlmModel, OpenDirectorRequest } from '../api/llmPlaygroundClient'
import { getVideoOptions, type VideoModel } from '../api/videoPlaygroundClient'
import { getSpeechOptions, type SpeechVoice } from '../api/speechPlaygroundClient'
import { ErrorBanner } from '../components/ui'
import { VideoTimeline } from './VideoTimeline'
import { humanProfile, portraitPresenter, type Presenter, type Scene } from './timelineJobs'
import { adaptOutput, studioFps, studioFrames } from './studioPlan'

const defaults = { prompt: '', frames: 33, steps: 30, seed: 42, negativePrompt: '' }

export default function VideoStudioPage({ active, openDirectorRequest }: { active: boolean; openDirectorRequest: OpenDirectorRequest }) {
  const [director, setDirector] = useState<LlmModel>('azure')
  const [model, setModel] = useState('screens')
  const [incoming, setIncoming] = useState<Scene[]>([])
  const [models, setModels] = useState<VideoModel[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [showPrompt, setShowPrompt] = useState(false)
  const [narration, setNarration] = useState('auto')
  const [presenter, setPresenter] = useState<Presenter>()
  const portraitModel = portraitPresenter(presenter)?.model
  const [localVoices, setLocalVoices] = useState<SpeechVoice[]>([])
  useEffect(() => {
    if (!active) {
      return
    }
    const request = new AbortController()
    const providers = ['kokoro', 'kittentts'] as const
    void Promise.all(providers.map(async provider => {
      const options = await getSpeechOptions(request.signal, provider).catch(() => undefined)
      return options?.configured ? options.voices : []
    })).then(groups => {
      if (!request.signal.aborted) {
        setLocalVoices(groups.flat())
      }
    })
    return () => request.abort()
  }, [active])
  const [voices, setVoices] = useState<SpeechVoice[]>([])
  const [speechError, setSpeechError] = useState('')
  useEffect(() => {
    if (!active || narration === 'off') {
      return
    }
    const controller = new AbortController()
    void getSpeechOptions(controller.signal).then(options => {
      setVoices(options.voices)
      setSpeechError(!options.configured ? 'Azure Speech is not configured on the API server.'
        : !options.voices.length ? 'Azure Speech returned no voices.' : '')
    }).catch(cause => {
      if (!controller.signal.aborted) {
        setSpeechError(cause.message)
      }
    })
    return () => controller.abort()
  }, [active, narration === 'off'])

  useEffect(() => {
    if (!active) {
      return
    }
    const request = new AbortController()
    void getVideoOptions(request.signal).then(result => {
      setModels(result.models)
      setError('')
    }).catch(() => {
      if (!request.signal.aborted) {
        setError('Could not load footage engines. Animated screens are still available.')
      }
    })
    return () => request.abort()
  }, [active])

  return <section className="card video-playground">
    <div className="card-head decision-toolbar">
      <h2><Clapperboard size={18} />Video Studio</h2>
      <span className="video-meta">{model === 'screens' ? '1080p' : '480p'} · {studioFps(model)} fps · MP4</span>
    </div>
    <div className="card-body video-content">
      {error && <ErrorBanner message={error} />}
      <VideoTimeline key={model} model={model} active={active} onBusy={setBusy}
        configured={model === 'screens' || !!models.find(item => item.id === model)?.configured}
        settings={defaults} valid={false} load={() => undefined}
        studio={{ prompt, director, narration, presenter, incoming, editor: (plan, ready, draft, change, commit, scenes, loaded) =>
          <div className="decision-panel video-editor">
            <div className="decision-panel-heading"><h3>{draft ? 'Edit scene' : 'Video brief'}</h3>
              {!draft && <span className="video-meta">{prompt.length.toLocaleString()} / 32,000</span>}
            </div>
            {draft ? <SceneForm scene={draft} model={model} change={change} busy={busy} /> :
              <div className="video-fields">
                <textarea aria-label="Video brief" maxLength={32000} disabled={busy} rows={9} value={prompt}
                  placeholder="Describe your video or paste a detailed brief. Include the audience, facts, style and target length."
                  onChange={event => setPrompt(event.target.value)} />
                <fieldset className="video-settings" disabled={busy}>
                  <label>Director<select value={director} onChange={e => setDirector(e.target.value as LlmModel)}>
                    <option value="azure">Azure OpenAI</option>
                    <option value="gemma">Gemma 4 · Self-hosted</option>
                    <option value="qwen4">Qwen4 35B · Self-hosted</option>
                  </select></label>
                  <label>Output
                    <select disabled={!loaded} value={model} onChange={event => {
                      setIncoming(adaptOutput(scenes, event.target.value))
                      setModel(event.target.value)
                    }}>
                      <option value="screens">Animated screens</option>
                      {models.filter(item => item.id !== 'longcat' && item.id !== 'musetalk').map(item => <option key={item.id} value={item.id}>{item.name}{item.configured ? '' : ' (offline)'}</option>)}
                    </select>
                  </label>
                  <label>Narration
                    <select value={narration} onChange={event => setNarration(event.target.value)}>
                      <option value="auto">Auto · Azure Speech</option>
                      <option value="off">{model === 'screens' ? 'Captions only' : model === 'ltx2' ? 'Original soundtrack' : 'Silent'}</option>
                      {localVoices.length > 0 && <optgroup label="Self-hosted voices">
                        {localVoices.map(voice => <option key={voice.shortName} value={voice.shortName}>
                          {voice.shortName.startsWith('kokoro:') ? 'Kokoro' : 'KittenTTS'} · {voice.locale} · {voice.displayName}
                        </option>)}
                      </optgroup>}
                      {voices.length > 0 && <optgroup label="Azure Speech voices">
                        {voices.map(voice => <option key={voice.shortName} value={voice.shortName}>{voice.locale} · {voice.displayName || voice.shortName}</option>)}
                      </optgroup>}
                    </select>
                  </label>
                  {model === 'screens' && <label>Presenter
                    <select disabled={narration === 'off'} value={narration === 'off' ? '' : presenter ?? ''}
                      onChange={event => setPresenter(event.target.value as Presenter || undefined)}>
                      <option value="">None</option>
                      <optgroup label="Photorealistic · LongCat">
                        <option value="longcat-female">Female · LongCat</option>
                        <option value="longcat-male">Male · LongCat</option>
                      </optgroup>
                      <optgroup label="Lip sync · MuseTalk">
                        <option value="musetalk-female">Female · MuseTalk</option>
                        <option value="musetalk-male">Male · MuseTalk</option>
                      </optgroup>
                      <optgroup label="3D human · Audio2Face">
                        <option value="makehuman-female">Female · MakeHuman</option>
                        <option value="makehuman-male">Male · MakeHuman</option>
                        <option value="3d-female">Female · Rocketbox</option>
                        <option value="3d-male">Male · Rocketbox</option>
                      </optgroup>
                      <optgroup label="Illustrated · Audio2Face">
                        <option value="female">Female · Illustrated</option>
                        <option value="male">Male · Illustrated</option>
                      </optgroup>
                    </select>
                  </label>}
                </fieldset>
                {model === 'screens' && narration !== 'off' && <span className="video-meta">
                  {scenes.length === 0
                    ? 'Choose a presenter and describe where to show them in the brief, or let the director decide.'
                    : 'Presenter planned on ' + scenes.filter(scene => scene.studio?.showPresenter).length + ' of ' + scenes.length +
                      ' screens. Edit a scene to change placement.' + (presenter ? '' : ' Select a presenter to enable it.')}
                </span>}
                {model === 'screens' && presenter && narration !== 'off' && <span className="video-meta">
                  {portraitModel === 'musetalk'
                    ? 'New renders use the defaults saved in Presenters > MuseTalk > Advanced settings. Long narration is split automatically.'
                    : portraitModel === 'longcat'
                      ? 'LongCat animates a photorealistic presenter. Longer narration is split into overlapping clips of up to 10 seconds each.'
                      : humanProfile(presenter)
                        ? 'Audio2Face animates a 3D human in your browser. Requires WebGL 2 and up to 60 seconds of narration per presenter screen.'
                        : 'Audio2Face animates an illustrated presenter. Keep each presenter screen under 60 seconds of narration.'}
                </span>}
                {narration !== 'off' && !narration.includes(':') && speechError && <span role="status" className="video-meta">{speechError} Narration requires an available voice.</span>}
                <span className="video-meta">{scenes.length > 0
                  ? 'Use the timeline controls to update voice or output without replanning. Generate video and Plan scenes create a new storyboard.'
                  : model === 'screens'
                  ? narration === 'off' ? 'Captions only produces a silent video.'
                    : 'Generate video plans scenes, measures all narration and then animates each screen. Choose Plan scenes to review timings step by step.'
                  : narration === 'off' ? 'Shots use their supported durations. Only LTX2 includes a soundtrack.'
                    : 'Shots use the closest supported duration.'}</span>
                {model !== 'screens' && narration !== 'off' && <span className="video-meta">
                  Voice replaces the original soundtrack. Playback speed adjusts to match each spoken scene.
                </span>}
                <span className="video-meta">The director plans new scenes. Review important facts before sharing.</span>
              </div>}
            <div className="video-actions">
              {draft ? <>
                <button type="button" className="primary" disabled={busy || !validScene(draft, model)} onClick={commit}>Save scene</button>
                <button type="button" disabled={busy} onClick={() => change(undefined)}>Cancel edit</button>
              </> : <>
                <button type="button" className="primary" disabled={busy || !ready || !prompt.trim() || (model !== 'screens' && !models.find(m => m.id === model)?.configured)}
                  onClick={() => plan(true)}><Sparkles size={15} />Generate video</button>
                <button type="button" disabled={busy || !ready || !prompt.trim()} onClick={() => plan(false)}><ListVideo size={15} />Plan scenes</button>
                <button type="button" aria-haspopup="dialog" onClick={() => setShowPrompt(true)}><Eye size={15} />View prompt</button>
              </>}
            </div>
          </div> }} />
      {showPrompt && active && <DirectorPromptDialog engine={model} director={director} brief={prompt}
        openDirectorRequest={openDirectorRequest} onClose={() => setShowPrompt(false)} />}
    </div>
  </section>
}

export type StudioProps = {
  prompt: string
  director: string
  narration: string
  presenter?: Presenter
  incoming: Scene[]
  editor: (plan: (render: boolean) => void, ready: boolean, draft: Scene | undefined,
    change: (value?: Scene) => void, commit: () => void, scenes: Scene[], loaded: boolean) => React.ReactNode
}

function validScene(scene: Scene, model: string) {
  if (model !== 'screens') {
    return !!scene.settings.prompt.trim() && !!scene.studio!.narration.trim()
  }
  const screen = scene.studio!
  return !graphicError(screen.composition.blocks) && screen.title.trim() && screen.narration.trim()
    && !blockTextError(screen.composition.blocks)
    && Number.isInteger(screen.seconds) && screen.seconds >= 3 && screen.seconds <= 90
}

function SceneForm({ scene, model, change, busy }: {
  scene: Scene; model: string; change: (scene: Scene) => void; busy: boolean
}) {
  const screen = scene.studio!
  const patch = (value: Partial<typeof screen>) => change({ ...scene, studio: { ...screen, ...value } })
  const settings = scene.settings
  return <div className="video-fields">
    {model === 'screens' ? <>
      <label>Title<input disabled={busy} value={screen.title} maxLength={80} onChange={event => patch({ title: event.target.value })} /></label>
      <fieldset disabled={busy} className="video-settings">
        <label>Planned seconds<input type="number" min={3} max={90} value={screen.seconds}
          onChange={event => patch({ seconds: Number(event.target.value) })} /></label>
        <label>Presenter on this screen
          <select value={screen.showPresenter ? 'show' : 'hide'} onChange={event => patch({ showPresenter: event.target.value === 'show' })}>
            <option value="show">Show</option>
            <option value="hide">Hide</option>
          </select>
        </label>
      </fieldset>
      <CompositionEditor narration={screen.narration} composition={screen.composition} patch={patch} busy={busy} />
      <label>Narration and captions<textarea disabled={busy} rows={5} maxLength={2000} value={screen.narration}
        onChange={event => patch({ narration: event.target.value })} /></label>
    </> : <>
      <label>Narration<textarea disabled={busy} rows={4} maxLength={2000} value={screen.narration}
        onChange={event => patch({ narration: event.target.value })} /></label>
      <label>Shot prompt<textarea disabled={busy} rows={7} maxLength={2000} value={settings.prompt}
        onChange={event => change({ ...scene, settings: { ...settings, prompt: event.target.value } })} /></label>
      <label>Duration<select disabled={busy} value={settings.frames}
        onChange={event => change({ ...scene, studio: { ...screen, customDuration: true }, settings: { ...settings, frames: Number(event.target.value) } })}>
        {studioFrames(model).map(n => <option key={n} value={n}>{(n / studioFps(model)).toFixed(1)} s</option>)}
      </select></label>
    </>}
  </div>
}
