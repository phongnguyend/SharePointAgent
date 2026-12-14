import { useEffect, useRef, useState } from 'react'
import { Download, Play, Square, UserRound } from 'lucide-react'
import { animateSpeech, isAudio2FaceConfigured, type Motion } from '../api/aiAvatarPlaygroundClient'
import { getSpeechOptions, synthesizeSpeech, type SpeechVoice } from '../api/speechPlaygroundClient'
import { PlaygroundRequestTabs, type PlaygroundRequestTab } from '../components/PlaygroundRequestTabs'
import { ErrorBanner } from '../components/ui'
import { useModelRequest } from './useModelRequest'
import type { HumanProfile } from './humanPresenter'
import './AiAvatarPlaygrounds.css'

const label = 'Audio2Face-3D'

export default function AiAvatarPlaygrounds({ active }: { active: boolean }) {
  return <PlaygroundRequestTabs label={label} active={active}>
    {tab => <AiAvatarRequest tab={tab} />}
  </PlaygroundRequestTabs>
}

function AiAvatarRequest({ tab }: { tab: PlaygroundRequestTab }) {
  const { configured, busy, error, status, setStatus, run, cancel } = useModelRequest(tab, isAudio2FaceConfigured)
  const [prompt, setPrompt] = useState('')
  const [voices, setVoices] = useState<SpeechVoice[]>([])
  const [voice, setVoice] = useState('')
  const [file, setFile] = useState<File>()
  const [mode, setMode] = useState('speech')
  const [clip, setClip] = useState<{ audio: Blob; motion: Motion }>()

  useEffect(() => {
    if (!tab.active) {
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    void Promise.all((['kokoro', 'kittentts'] as const).map(model =>
      getSpeechOptions(signal, model).then(options => options.voices).catch(() => []))).then(groups => {
      if (!signal.aborted) {
        const list = groups.flat()
        setVoices(list)
        setVoice(current => list.some(v => v.shortName === current) ? current : list[0]?.shortName ?? '')
      }
    })
    return () => controller.abort()
  }, [tab.active])

  const valid = mode === 'upload' ? !!file : !!prompt.trim() && !!voice
  function generate() {
    void run('Preparing audio…', async signal => {
      const audio = mode === 'upload' ? file! : await synthesizeSpeech(prompt, voice, 'wav', signal)
      if (audio.size > 12 * 1024 * 1024) {
        throw new Error('Select an audio file smaller than 12 MB.')
      }
      setStatus('Generating facial animation…')
      const motion = await animateSpeech(audio, signal)
      signal.throwIfAborted()
      setClip({ audio, motion })
    })
  }

  return <section className="card">
    <div className="card-head decision-toolbar">
      <h2><UserRound size={18} />{label}</h2>
      {tab.headerActions}
    </div>
    <div className="card-body stack">
      <p className="decision-description">NVIDIA Claire · Generate facial animation from speech, then play it in sync with the audio. Up to 60 seconds.</p>
      <div className="playground-request-boundary">
        {tab.tabBar}
        <div className="stack playground-request-content" role="tabpanel" id={tab.panelId} aria-labelledby={tab.tabId}>
          {configured === false && <span role="status">Configure the {label} endpoint and API key on the server to begin.</span>}
          {error && <ErrorBanner message={error} />}
          <div className="decision-playground-grid">
            <div className="decision-panel">
              <div className="decision-panel-heading"><h3>Speech</h3>
                {busy ? <button type="button" onClick={cancel}><Square size={14} />Cancel</button>
                  : <button type="button" className="primary" disabled={!configured || !valid} onClick={generate}>
                    <Play size={14} />Animate</button>}
              </div>
              <fieldset className="ai-avatar-fields" disabled={busy}>
                <label>Source<select value={mode} onChange={e => setMode(e.target.value)}>
                  <option value="speech">Text to speech</option><option value="upload">Upload audio</option>
                </select></label>
                {mode === 'speech' ? <label>Voice<select value={voice} onChange={e => setVoice(e.target.value)}>
                  {!voices.length && <option value="">Configure Kokoro or KittenTTS, or upload audio</option>}
                  {voices.map(v => <option key={v.shortName} value={v.shortName}>
                    {v.shortName.startsWith('kokoro:') ? 'Kokoro' : 'KittenTTS'} · {v.displayName} · {v.locale}
                  </option>)}
                </select></label> : <label>Audio file · up to 12 MB<input type="file" accept="audio/*"
                  onChange={e => setFile(e.target.files?.[0])} /></label>}
                {mode === 'speech' && <label>Narration
                  <textarea rows={9} maxLength={750} value={prompt}
                    placeholder="Enter a short script for the presenter…"
                    onChange={e => setPrompt(e.target.value)} />
                </label>}
              </fieldset>
            </div>
            <div className="decision-panel" aria-busy={busy}>
              <div className="decision-panel-heading"><h3>3D preview</h3>
                <span role="status">{status}</span>
              </div>
              <AvatarPreview active={tab.active} clip={clip} />
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
}

function AvatarPreview({ active, clip }: { active: boolean; clip?: { audio: Blob; motion: Motion } }) {
  const [profile, setProfile] = useState<HumanProfile | 'robot'>('makehuman-female')
  const player = useRef<HTMLAudioElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const motion = useRef(clip?.motion)
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(false)
  const [urls, setUrls] = useState<{ sound: string; json: string }>()
  useEffect(() => {
    motion.current = clip?.motion
    if (!clip) {
      return
    }
    const sound = URL.createObjectURL(clip.audio)
    const json = URL.createObjectURL(new Blob([JSON.stringify(clip.motion)], { type: 'application/json' }))
    setUrls({ sound, json })
    return () => {
      URL.revokeObjectURL(sound)
      URL.revokeObjectURL(json)
    }
  }, [clip])
  useEffect(() => {
    if (!active) {
      player.current?.pause()
      return
    }
    const element = canvas.current
    if (!element) {
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    setError(false)
    setLoading(true)
    let stop: (() => void) | undefined
    async function mount(target: HTMLCanvasElement) {
      if (profile === 'robot') {
        const { mountRig } = await import('./avatarRig')
        signal.throwIfAborted()
        stop = mountRig(target, motion.current, () => player.current?.currentTime ?? 0)
      } else {
        const { createHuman } = await import('./humanPresenter')
        const human = await createHuman(target, profile, signal)
        if (signal.aborted) {
          human.dispose()
          return
        }
        const resize = new ResizeObserver(() => {
          const scale = Math.min(window.devicePixelRatio, 2)
          if (target.clientWidth && target.clientHeight) {
            human.resize(Math.round(target.clientWidth * scale), Math.round(target.clientHeight * scale))
          }
        })
        resize.observe(target)
        let frame = 0
        let lastDraw = -Infinity
        function draw(ms: number) {
          frame = requestAnimationFrame(draw)
          if (ms - lastDraw < 1000 / 30 - 1) {
            return
          }
          lastDraw = ms
          const audio = player.current
          const playing = !!audio && !audio.ended && (!audio.paused || audio.currentTime > 0)
          human.render(playing ? motion.current : undefined, playing ? audio.currentTime : ms / 1000)
        }
        frame = requestAnimationFrame(draw)
        stop = () => {
          cancelAnimationFrame(frame)
          resize.disconnect()
          human.dispose()
        }
      }
      setLoading(false)
    }
    void mount(element).catch(() => {
      if (!signal.aborted) {
        setLoading(false)
        setError(true)
      }
    })
    return () => {
      controller.abort()
      stop?.()
    }
  }, [active, profile, profile === 'robot' ? clip : undefined])
  return <div className="avatar-preview">
    <label className="row">Presenter
      <select value={profile} onChange={event => setProfile(event.target.value as typeof profile)}>
        <option value="makehuman-female">Female · MakeHuman</option>
        <option value="makehuman-male">Male · MakeHuman</option>
        <option value="female">Female · Rocketbox</option>
        <option value="male">Male · Rocketbox</option>
        <option value="robot">Robot</option>
      </select>
    </label>
    {loading && <span role="status">Loading presenter…</span>}
    {error && <span role="status">Could not load the 3D preview. Check WebGL 2 support and presenter assets. Animation downloads remain available.</span>}
    <canvas hidden={error} ref={canvas} aria-label="Animated 3D presenter" />
    {urls && clip && <>
      <audio controls src={urls.sound} ref={player} />
      <div className="row">
        <span>{clip.motion.frames.length} frames · {clip.motion.fps} fps</span>
        <a className="button" download="animation.json" href={urls.json}><Download size={15} />Blendshapes</a>
        <a className="button" download={clip.audio instanceof File ? clip.audio.name : 'speech.wav'} href={urls.sound}>Audio</a>
      </div>
    </>}
  </div>
}
