import { useEffect, useState } from 'react'
import { Bot, Eye } from 'lucide-react'
import type { DirectorRequest, LlmModel, OpenDirectorRequest } from '../api/llmPlaygroundClient'
import { request } from '../api/http'
import { CopyButton, ErrorBanner, Modal } from '../components/ui'
import './DirectorPromptDialog.css'

type Preview = Pick<DirectorRequest, 'systemPrompt' | 'schema' | 'validationRules' | 'maxOutputTokens'>
const sections = ['System prompt', 'User message', 'Validation rules', 'JSON schema'] as const

export function DirectorPromptDialog({ engine, director, brief, openDirectorRequest, onClose }: {
  engine: string; director: LlmModel; brief: string; openDirectorRequest: OpenDirectorRequest; onClose: () => void
}) {
  const [preview, setPreview] = useState<Preview>()
  const [error, setError] = useState('')
  const [section, setSection] = useState<typeof sections[number]>('System prompt')
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    void request<Preview>('/api/admin/video-playground/studio/prompt?engine=' + encodeURIComponent(engine), { signal })
      .then(result => {
        if (!signal.aborted) {
          setPreview(result)
        }
      }).catch(cause => {
        if (!signal.aborted) {
          setError(cause.message)
        }
      })
    return () => controller.abort()
  }, [engine])

  const text = {
    'System prompt': preview?.systemPrompt,
    'User message': brief,
    'Validation rules': preview?.validationRules,
    'JSON schema': JSON.stringify(preview?.schema, null, 2),
  }[section]
  const name = director === 'azure' ? 'Azure OpenAI' : director === 'gemma' ? 'Gemma 4' : 'Qwen4'
  return <Modal open title="AI director prompt" icon={<Eye size={17} />} className="director-prompt-dialog"
    onClose={onClose} footer={<>
      {preview && text && <CopyButton key={section} value={text} variant="outlined" label={`Copy ${section}`} />}
      <button type="button" onClick={onClose}>Close</button>
      {preview && <button type="button" className="primary" onClick={() => {
        onClose()
        openDirectorRequest({ ...preview, engine, director, brief })
      }}><Bot size={15} />Open in LLM playground</button>}
    </>}>
    {error ? <ErrorBanner message={error} /> : !preview ? <span role="status">Loading prompt…</span> :
      <div className="stack">
        <div className="row">
          <strong>{name}</strong>
          <span className="video-meta">{engine} · Strict JSON schema · {preview.maxOutputTokens.toLocaleString()} max output tokens</span>
        </div>
        <div className="page-tabs page-tabs-secondary" role="group" aria-label="Prompt sections">
          {sections.map(item => <button key={item} type="button" aria-pressed={section === item}
            onClick={() => setSection(item)}>{item}</button>)}
        </div>
        <pre key={section} aria-label={section} tabIndex={0}>{text || 'Enter a video brief to preview the user message.'}</pre>
        <span className="video-meta">Preview of the first planning request. Retries may add corrections or change the output settings.</span>
      </div>}
  </Modal>
}
