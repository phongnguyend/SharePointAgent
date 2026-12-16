import { MuseTalkSettings } from './MuseTalkSettings'
import { MuseTalkPreview } from './MuseTalkPreview'
import { loadQuality, presetName, type MuseTalkQuality } from './museTalkQuality'
import { useSearchParams } from 'react-router-dom'
import { useEffect, useId, useRef, useState } from 'react'
import { Dices, Download, Play, Square, UserRound } from 'lucide-react'
import { PlaygroundRequestTabs, type PlaygroundRequestTab } from '../components/PlaygroundRequestTabs'
import { ErrorBanner } from '../components/ui'
import { getSpeechOptions, synthesizeSpeech, type SpeechVoice } from '../api/speechPlaygroundClient'
import { getVideoOptions, presenterPrompt, presenterSeed, type PresenterModel } from '../api/videoPlaygroundClient'
import { generatePresenter } from './presenterJobs'
import { presenterNames } from './timelineJobs'
import { speechRate } from './screenTiming'
import { PresenterTimingPanel } from './PresenterTimingPanel'
import { presenterTimer, type Timing } from './presenterTiming'
import './PresentersPage.css'

type Speech = { audio: Blob; samples: Float32Array }
type Clip = { source: Blob; quality?: MuseTalkQuality; timing: Timing; blob: Blob; profile: string; seed: number; prompt: string }

function useMediaUrl(blob?: Blob) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    const next = blob && URL.createObjectURL(blob)
    setUrl(next)
    return () => {
      if (next) {
        URL.revokeObjectURL(next)
      }
    }
  }, [blob])
  return url
}

async function cropPortrait(file: File) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 12 * 1024 * 1024) {
    throw new Error('Choose a JPEG, PNG or WebP portrait up to 12 MB.')
  }
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 832
    canvas.height = 480
    const scale = Math.max(832 / bitmap.width, 480 / bitmap.height)
    const w = bitmap.width * scale
    const h = bitmap.height * scale
    canvas.getContext('2d')!.drawImage(bitmap, (832 - w) / 2, (480 - h) / 2, w, h)
    return canvas.toDataURL('image/jpeg', 0.93).split(',')[1]
  } finally {
    bitmap.close()
  }
}

async function prepareAudio(audio: Blob): Promise<Speech> {
  if (audio.size > 12 * 1024 * 1024) {
    throw new Error('Choose an audio file up to 12 MB.')
  }
  const decoded = await new OfflineAudioContext(1, 1, speechRate).decodeAudioData(await audio.arrayBuffer())
  const samples = new Float32Array(decoded.length)
  for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
    const data = decoded.getChannelData(channel)
    for (let i = 0; i < samples.length; i++) {
      samples[i] += data[i] / decoded.numberOfChannels
    }
  }
  if (!samples.some(value => Math.abs(value) > 0.001)) {
    throw new Error('The audio is silent. Choose another recording or voice.')
  }
  return { audio, samples }
}

export default function PresentersPage({ active }: { active: boolean }) {
  const [params, setParams] = useSearchParams()
  const uid = useId()
  const models = ['longcat', 'musetalk'] as const
  const selected = params.get('presenter') === 'musetalk' ? 'musetalk' : 'longcat'
  function select(model: PresenterModel) {
    const next = new URLSearchParams(params)
    next.set('presenter', model)
    setParams(next)
  }
  return <div className="stack">
    <div className="page-tabs page-tabs-secondary" role="tablist" aria-label="Presenter models" onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
        return
      }
      event.preventDefault()
      const next = event.key === 'Home' ? 'longcat' : event.key === 'End' ? 'musetalk'
        : selected === 'longcat' ? 'musetalk' : 'longcat'
      select(next)
      document.getElementById(uid + next)?.focus()
    }}>
      {models.map(model => <button type="button" key={model} role="tab" id={uid + model}
        aria-controls={uid + model + '-panel'} aria-selected={selected === model}
        tabIndex={selected === model ? 0 : -1} onClick={() => select(model)}>{presenterNames[model]}</button>)}
    </div>
    {models.map(model => <div key={model} role="tabpanel" id={uid + model + '-panel'}
      aria-labelledby={uid + model} hidden={selected !== model}>
      <PlaygroundRequestTabs label={presenterNames[model]} active={active && selected === model}>
        {tab => <PresenterRequest tab={tab} model={model} />}
      </PlaygroundRequestTabs>
    </div>)}
  </div>
}

function PresenterRequest({ tab, model }: { tab: PlaygroundRequestTab; model: PresenterModel }) {
  const isMuseTalk = model === 'musetalk'
  const { id, active, onSummary } = tab
  const [configured, setConfigured] = useState<boolean>()
  const [usePhoto, setUsePhoto] = useState(false)
  const [portrait, setPortrait] = useState<string>()
  const imageRequest = useRef(0)
  const [voices, setVoices] = useState<SpeechVoice[]>([])
  const [voice, setVoice] = useState('')
  const [upload, setUpload] = useState(false)
  const [file, setFile] = useState<File>()
  const [line, setLine] = useState('Welcome to Video Studio. Today we will explore how your personal plan works.')
  const [custom, setCustom] = useState<string>()
  const [profile, setProfile] = useState<'female' | 'male'>('female')
  const [seed, setSeed] = useState('42')
  const [speech, setSpeech] = useState<Speech>()
  const [quality, setQuality] = useState(loadQuality)
  const [comparison, setComparison] = useState(-1)
  const [clips, setClips] = useState<Clip[]>([])
  const [index, setIndex] = useState(0)
  const [timing, setTiming] = useState<Timing>()
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const controller = useRef<AbortController | null>(null)
  const video = useRef<HTMLVideoElement>(null)
  const audio = useRef<HTMLAudioElement>(null)
  const clip = clips[index]
  const comparisons = clips.map((item, i) => ({ item, i })).filter(({ item, i }) => i !== index && item.source === clip?.source)
  const other = comparisons.find(entry => entry.i === comparison)?.item
  const otherUrl = useMediaUrl(other?.blob)
  const videoUrl = useMediaUrl(clip?.blob)
  const audioUrl = useMediaUrl(speech?.audio)
  const dialogue = upload ? '' : line.trim()
  const prompt = isMuseTalk ? '' : custom ?? presenterPrompt(speech && speech.samples.length > 10 * speechRate ? '' : dialogue)
  const ready = upload ? !!file : !!voice && !!dialogue
  const busy = !!status
  const valid = ready && configured && (isMuseTalk || prompt.trim()) && seed && Number.isInteger(+seed) && +seed >= 0 &&
    +seed <= 2147483647 && (!usePhoto || !!portrait)

  useEffect(() => onSummary(id, clip ? 'Seed ' + clip.seed : '', busy), [id, onSummary, clip, busy])
  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    if (!active) {
      video.current?.pause()
      audio.current?.pause()
      return
    }
    const request = new AbortController()
    const { signal } = request
    void getVideoOptions(signal).then(options => {
      if (!signal.aborted) {
        setConfigured(options.models.some(item => item.id === model && item.configured))
      }
    }).catch(() => {
      if (!signal.aborted) {
        setConfigured(false)
      }
    })
    void Promise.all((['kokoro', 'kittentts', 'azure'] as const).map(async provider => {
      const options = await getSpeechOptions(signal, provider).catch(() => undefined)
      return options?.configured ? options.voices : []
    })).then(groups => {
      if (!signal.aborted) {
        const list = groups.flat()
        setVoices(list)
        setVoice(current => current || list.find(v => v.locale.startsWith('en'))?.shortName || list[0]?.shortName || '')
      }
    })
    return () => request.abort()
  }, [active, model])

  async function run(render: boolean, nextSeed = +seed) {
    if (controller.current) {
      return
    }
    const request = new AbortController()
    controller.current = request
    const { signal } = request
    setError('')
    const timer = presenterTimer(setTiming, model)
    setStatus('Preparing audio')
    try {
      const source = speech ?? await prepareAudio(upload ? file! : await synthesizeSpeech(dialogue, voice, 'wav', signal))
      signal.throwIfAborted()
      setSpeech(source)
      if (!render) {
        return
      }
      const multi = source.samples.length > 10 * speechRate
      // Without word timestamps, let each clip's audio supply its dialogue.
      const motion = multi && !isMuseTalk && custom === undefined ? presenterPrompt('') : prompt
      const settings = { seed: nextSeed, prompt: motion, portrait: usePhoto ? portrait : undefined,
        quality: isMuseTalk ? quality : undefined }
      const report = (percent: number) => setStatus(percent ? 'Rendering ' + percent + '%' : 'Queued')
      setStatus('Submitting')
      let blob: Blob
      if (multi) {
        const { renderPresenter } = await import('./renderPresenter')
        blob = await renderPresenter(model, profile, source.samples, signal, report, settings, timer)
      } else {
        timer.plan([source.samples.length])
        blob = await generatePresenter(model, profile, source.samples, signal, report, settings, timer)
      }
      signal.throwIfAborted()
      const rendered = { source: source.audio, quality: settings.quality, timing: timer.finish(), seed: nextSeed, prompt: motion, blob, profile: usePhoto ? 'custom' : profile }
      setClips(previous => [rendered, ...previous.slice(0, 2)])
      setComparison(-1)
      setIndex(0)
    } catch (cause) {
      if (!signal.aborted) {
        setError(cause instanceof Error ? cause.message : 'Presenter generation failed.')
      }
    } finally {
      controller.current = null
      setTiming(undefined)
      setStatus('')
    }
  }

  return <section className="card video-playground presenter-test">
    <div className="card-head decision-toolbar">
      <h2><UserRound size={18} />{isMuseTalk ? 'MuseTalk 1.5' : 'LongCat Avatar 1.6'} <span className="video-meta">Experimental</span></h2>{tab.headerActions}
    </div>
    <div className="card-body playground-request-boundary">
      {tab.tabBar}
      <div className="playground-request-content video-content" role="tabpanel" id={tab.panelId} aria-labelledby={tab.tabId}>
        {configured === false && <div className="video-notice">Check the {presenterNames[model]} endpoint and API key on the server. You can still preview speech.</div>}
        {error && <ErrorBanner message={error} />}
        <div className="decision-playground-grid">
          <div className="decision-panel video-editor">
            <div className="decision-panel-heading"><h3>Speech &amp; portrait</h3><span className="video-meta">{speech ? (speech.samples.length / speechRate).toFixed(2) + ' s' : 'Auto-split over 10 s'}</span></div>
            <fieldset className="video-fields" disabled={busy}>
              <div className="video-settings">
                <label>Portrait<select value={usePhoto ? 'photo' : profile} onChange={e => {
                  setUsePhoto(e.target.value === 'photo')
                  imageRequest.current++
                  setPortrait(undefined)
                  if (e.target.value !== 'photo') {
                    setProfile(e.target.value === 'male' ? 'male' : 'female')
                  }
                }}>
                  <option value="female">Female</option><option value="male">Male</option>
                  <option value="photo">Upload portrait</option>
                </select></label>
                <label>Audio source<select value={upload ? 'file' : 'tts'} onChange={e => {
                  setUpload(e.target.value === 'file')
                  setSpeech(undefined)
                  setFile(undefined)
                  setCustom(undefined)
                }}>
                  <option value="tts">Text to speech</option><option value="file">Upload audio</option>
                </select></label>
              </div>
              {usePhoto && <>
                <label>Portrait photo · centered crop<input type="file" accept="image/png,image/jpeg,image/webp"
                  onChange={async e => {
                    const file = e.target.files?.[0]
                    const version = ++imageRequest.current
                    setPortrait(undefined)
                    setError('')
                    if (file) {
                      try {
                        const jpeg = await cropPortrait(file)
                        if (version === imageRequest.current) {
                          setPortrait(jpeg)
                        }
                      } catch {
                        if (version === imageRequest.current) {
                          setError('Choose a valid JPEG, PNG or WebP portrait up to 12 MB.')
                        }
                      }
                    }
                  }} /></label>
                {portrait && <img src={'data:image/jpeg;base64,' + portrait} alt={'Portrait crop for ' + presenterNames[model]} />}
              </>}
              {upload ? <label>Audio file · up to 12 MB<input type="file" accept="audio/*" onChange={e => {
                setFile(e.target.files?.[0])
                setSpeech(undefined)
              }} /></label> : <>
                <label>Voice<select value={voice} onChange={e => {
                  setVoice(e.target.value)
                  setSpeech(undefined)
                }}>
                  {!voices.length && <option value="">No voices available · try uploading audio</option>}
                  {voices.map(v => <option key={v.shortName} value={v.shortName}>
                    {v.shortName.startsWith('kokoro:') ? 'Kokoro' : v.shortName.startsWith('kittentts:') ? 'KittenTTS' : 'Azure'} · {v.displayName} · {v.locale}
                  </option>)}
                </select></label>
                <label>Narration<textarea rows={3} maxLength={750} value={line} onChange={e => {
                  setLine(e.target.value)
                  setSpeech(undefined)
                }} /></label>
              </>}
              {speech ? <audio ref={audio} controls src={audioUrl} /> :
                <button type="button" disabled={!ready} onClick={() => run(false)}><Play size={14} />Preview audio</button>}
              <div className="video-settings">
                <label>Seed<input type="number" min={0} max={2147483647} value={seed} onChange={e => setSeed(e.target.value)} /></label>
                {!isMuseTalk && <label>Inference steps<input type="text" readOnly value="8 · Distilled" /></label>}
              </div>
              {isMuseTalk && <MuseTalkSettings value={quality} change={setQuality} />}
              {isMuseTalk ? <span className="video-meta">{usePhoto
                ? 'Use one front-facing photo. Only the mouth moves on uploaded portraits.'
                : 'The bundled presenters blink and move their heads as MuseTalk syncs their lips to the audio.'}</span>
                : <details><summary>Motion prompt · {custom === undefined ? 'Studio default' : 'Custom'}</summary>
                  <textarea aria-label="Motion prompt" rows={5} maxLength={2000} value={prompt} onChange={e => setCustom(e.target.value)} />
                  <button type="button" onClick={() => setCustom(undefined)}>Reset to Studio prompt</button>
                </details>}
            </fieldset>
            <div className="video-actions">
              {busy ? <button type="button" onClick={() => controller.current?.abort()}><Square size={14} />Cancel</button> : <>
                <button type="button" className="primary" disabled={!valid} onClick={() => run(true)}><Play size={14} />{isMuseTalk && clip && clip.source === speech?.audio && clip.seed === +seed ? 'Regenerate' : 'Generate'}</button>
                <button type="button" disabled={!valid} onClick={() => {
                  const next = presenterSeed()
                  setSeed(String(next))
                  void run(true, next)
                }}><Dices size={14} />Try new seed</button>
              </>}
            </div>
          </div>
          <div className="decision-panel video-output">
            <div className="decision-panel-heading"><h3>Presenter preview</h3>
              <span className="video-status" role="status" data-running={busy}>{status || (clip ? 'Ready' : 'Idle')}</span>
            </div>
            {timing ? <PresenterTimingPanel timing={timing} /> : !busy && clip && <PresenterTimingPanel timing={clip.timing} />}
            <div className="video-stage">
              {clip ? <>
                <label>Recent renders<select value={index} onChange={e => {
                  setComparison(-1)
                  setIndex(+e.target.value)
                }}>
                  {clips.map((item, i) => <option key={i} value={i}>{i === 0 ? 'Latest' : 'Previous ' + i} · {item.profile} · Seed {item.seed}{item.quality && ' · ' + presetName(item.quality)}</option>)}
                </select></label>
                {clip.quality ? <>
                  {comparisons.length ? <label>Compare with<select value={comparison} onChange={e => setComparison(+e.target.value)}>
                    <option value={-1}>Single render</option>
                    {comparisons.map(({ item, i }) => <option key={i} value={i}>
                      {i === 0 ? 'Latest' : 'Previous ' + i} · {item.profile} · Seed {item.seed} · {presetName(item.quality!)}
                    </option>)}
                  </select></label> : <span className="video-meta">Render again with the same audio to compare results.</span>}
                  <MuseTalkPreview master={video} url={videoUrl} otherUrl={otherUrl} quality={clip.quality} otherQuality={other?.quality} />
                  <div className="muse-buttons">
                    <button type="button" disabled={busy} onClick={() => {
                      setSeed(String(clip.seed))
                      setQuality(clip.quality!)
                    }}>Use A settings and seed</button>
                    {other && <span className="video-meta">Play or seek A to control both videos.</span>}
                  </div>
                </> : <video ref={video} src={videoUrl} controls playsInline loop />}
                {clip.prompt && <details><summary>Rendered prompt</summary><p>{clip.prompt}</p></details>}
              </> : <div className="video-empty"><UserRound size={36} />
                <strong>Test a speaking presenter</strong>
                <span>Long narration is split into overlapping clips and combined into one MP4 with continuous audio.</span>
              </div>}
            </div>
            <div className="video-actions"><span className="video-meta">480p · 25 fps · MP4 with audio</span>
              {clip && videoUrl && <a href={videoUrl} download={model + '-' + clip.profile + '-' + clip.seed + '.mp4'}><Download size={14} /> Download MP4</a>}
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
}
