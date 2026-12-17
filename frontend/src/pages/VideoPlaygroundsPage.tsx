import { useId } from 'react'
import { useSearchParams } from 'react-router-dom'
import { AudioLines, Clapperboard, Film, Radio, UserRound } from 'lucide-react'
import PresentersPage from './PresentersPage'
import TextToVideoPlaygroundPage from './TextToVideoPlaygroundPage'
import VideoStudioPage from './VideoStudioPage'
import type { OpenDirectorRequest } from '../api/llmPlaygroundClient'

const tabs = [
  { key: 'wan21', label: 'Wan21', Icon: Film },
  { key: 'self-forcing', label: 'Self Forcing', Icon: Radio },
  { key: 'ltx2', label: 'LTX2', Icon: AudioLines },
  { key: 'presenters', label: 'Presenters', Icon: UserRound },
  { key: 'studio', label: 'Video Studio', Icon: Clapperboard },
] as const

export default function VideoPlaygroundsPage({ active, openDirectorRequest }: { active: boolean; openDirectorRequest: OpenDirectorRequest }) {
  const [params, setParams] = useSearchParams()
  const id = useId()
  const video = params.get('video')
  const selected = tabs.find(tab => tab.key === video)?.key ?? 'wan21'
  const select = (key: string) => {
    const next = new URLSearchParams(params)
    next.set('tab', 'playgrounds')
    next.set('provider', 'video')
    next.set('video', key)
    next.delete('presenter')
    setParams(next)
  }

  return <div className="stack">
    <div className="page-tabs page-tabs-secondary" role="tablist" aria-label="Video playgrounds" onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
        return
      }
      event.preventDefault()
      const current = tabs.findIndex(tab => tab.key === selected)
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
        : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
      select(tabs[next].key)
      event.currentTarget.querySelector<HTMLButtonElement>(`[data-video-tab="${tabs[next].key}"]`)?.focus()
    }}>
      {tabs.map(({ key, label, Icon }) => <button key={key} type="button" role="tab" data-video-tab={key}
        id={`${id}-${key}`} aria-controls={`${id}-${key}-panel`} aria-selected={selected === key}
        tabIndex={selected === key ? 0 : -1} onClick={() => select(key)}><Icon size={15} aria-hidden="true" />{label}</button>)}
    </div>
    {tabs.map(({ key, label }) => <div key={key} role="tabpanel" id={`${id}-${key}-panel`}
      aria-labelledby={`${id}-${key}`} hidden={selected !== key}>
      {key === 'studio' ? <VideoStudioPage active={active && selected === key} openDirectorRequest={openDirectorRequest} />
        : key === 'presenters' ? <PresentersPage active={active && selected === key} />
        : <TextToVideoPlaygroundPage model={key} label={label} active={active && selected === key} />}
    </div>)}
  </div>
}
