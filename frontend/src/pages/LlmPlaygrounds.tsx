import { useCallback, useId, useState } from 'react'
import { Bot, Play, Square } from 'lucide-react'
import { generateText, isLlmConfigured, type LlmModel, type LlmUsage } from '../api/llmPlaygroundClient'
import { PlaygroundRequestTabs, type PlaygroundRequestTab } from '../components/PlaygroundRequestTabs'
import { ErrorBanner } from '../components/ui'
import { useModelRequest } from './useModelRequest'
import './LlmPlaygrounds.css'

const maxInstructions = 32_000
const maxMessage = 96_000

const tabs = [
  { key: 'azure', label: 'Azure OpenAI', Icon: Bot },
  { key: 'gemma', label: 'Gemma 4 · 26B-A4B', Icon: Bot },
  { key: 'qwen4', label: 'Qwen4 · 35B-A3B', Icon: Bot },
] as const

export default function LlmPlaygrounds({ active }: { active: boolean }) {
  const [selected, setSelected] = useState<LlmModel>('azure')
  const id = useId()
  return <div className="stack">
    <div className="page-tabs page-tabs-secondary" role="tablist" aria-label="LLM playgrounds" onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
        return
      }
      event.preventDefault()
      const current = tabs.findIndex(tab => tab.key === selected)
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
        : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
      const next = tabs[index].key
      setSelected(next)
      event.currentTarget.querySelector<HTMLButtonElement>(`[data-llm-tab="${next}"]`)?.focus()
    }}>
      {tabs.map(({ key, label, Icon }) => <button key={key} type="button" role="tab" id={`${id}-${key}`} data-llm-tab={key}
        aria-controls={`${id}-${key}-panel`} aria-selected={selected === key} tabIndex={selected === key ? 0 : -1} onClick={() => setSelected(key)}><Icon size={15} />{label}</button>)}
    </div>
    {tabs.map(({ key, label }) => <div key={key} role="tabpanel" id={`${id}-${key}-panel`} aria-labelledby={`${id}-${key}`} hidden={selected !== key}>
      <PlaygroundRequestTabs label={label} active={active && selected === key}>
        {tab => <LlmRequest tab={tab} model={key} label={label} />}
      </PlaygroundRequestTabs>
    </div>)}
  </div>
}

function LlmRequest({ tab, model, label }: { tab: PlaygroundRequestTab; model: LlmModel; label: string }) {
  const check = useCallback((signal: AbortSignal) => isLlmConfigured(model, signal), [model])
  const { configured, busy, error, status, run, cancel } = useModelRequest(tab, check)
  const [prompt, setPrompt] = useState('')
  const [instructions, setInstructions] = useState('')
  const [temperature, setTemperature] = useState(0.7)
  const [maxTokens, setMaxTokens] = useState(1024)
  const [answer, setAnswer] = useState('')
  const [metrics, setMetrics] = useState<LlmUsage & { elapsedMs: number }>()

  const azure = model === 'azure'
  const contextSize = azure ? 128_000 : model === 'gemma' ? 49_152 : 65_536
  const validTokens = Number.isInteger(maxTokens) && maxTokens >= 1 && maxTokens <= contextSize
  const valid = !!prompt.trim() && validTokens
  function generate() {
    void run('Generating text…', async signal => {
      setAnswer('')
      setMetrics(undefined)
      const start = performance.now()
      const { usage, truncated } = await generateText(model, { prompt, instructions, temperature, maxTokens }, signal,
        text => setAnswer(value => value + text))
      setMetrics({ ...usage, elapsedMs: performance.now() - start })
      if (truncated) {
        throw new Error('The response reached the token limit.')
      }
    })
  }

  return <section className="card">
    <div className="card-head decision-toolbar">
      <h2><Bot size={18} />{label}</h2>
      {tab.headerActions}
    </div>
    <div className="card-body stack">
      <p className="decision-description">{azure ? 'Azure OpenAI' : model === 'gemma' ? 'Self-hosted Google Gemma' : 'Self-hosted Alibaba Qwen4'} · Text generation with streaming responses. Each request starts a new conversation.</p>
      <div className="playground-request-boundary">
        {tab.tabBar}
        <div className="stack playground-request-content" role="tabpanel" id={tab.panelId} aria-labelledby={tab.tabId}>
          {configured === false && <span role="status">{azure ? 'Configure the Azure OpenAI chat deployment on the server to begin.' : `Configure the ${label} endpoint and API key on the server to begin.`}</span>}
          {error && <ErrorBanner message={error} />}
          <div className="decision-playground-grid">
            <div className="decision-panel">
              <div className="decision-panel-heading"><h3>Prompt</h3>
                {busy ? <button type="button" onClick={cancel}><Square size={14} />Cancel</button>
                  : <button type="button" className="primary" disabled={!configured || !valid} onClick={generate}>
                    <Play size={14} />Generate</button>}
              </div>
              <fieldset className="llm-fields" disabled={busy}>
                <div className="llm-generation-settings">
                  {!azure && <label>Temperature<input type="number" value={temperature} step={0.1} min={0} max={2}
                    onChange={e => setTemperature(Number(e.target.value))} /></label>}
                  <div className="llm-token-limit">
                    <label>Max output tokens<input type="number" value={maxTokens || ''} min={1} max={contextSize} aria-invalid={!validTokens}
                      onChange={e => setMaxTokens(Number(e.target.value))} /></label>
                    <button type="button" onClick={() => setMaxTokens(contextSize)}>Use max</button>
                  </div>
                </div>
                {!validTokens && <small role="alert">Enter a whole number from 1 to {contextSize.toLocaleString()}.</small>}
                <label><span className="llm-field-heading">System instructions
                  <small>{instructions.length.toLocaleString()} / {maxInstructions.toLocaleString()} characters</small>
                </span>
                  <textarea rows={5} placeholder="Optional tone or response format"
                    maxLength={maxInstructions} value={instructions} onChange={e => setInstructions(e.target.value)} /></label>
                <label><span className="llm-field-heading">Message
                  <small>{prompt.length.toLocaleString()} / {maxMessage.toLocaleString()} characters</small>
                </span>
                  <textarea rows={12} maxLength={maxMessage} value={prompt}
                    placeholder={azure ? 'Ask Azure OpenAI a question…' : model === 'gemma' ? 'Ask Gemma a question…' : 'Ask Qwen4 a question…'}
                    onChange={e => setPrompt(e.target.value)} />
                </label>
                <p className="decision-description">{azure
                  ? 'Uses the configured Azure chat deployment and its default temperature. Reasoning tokens count toward the output limit.'
                  : `Instructions, message and response share a ${contextSize.toLocaleString()}-token context window. Longer prompts leave less room for the response.`}</p>
              </fieldset>
            </div>
            <div className="decision-panel" aria-busy={busy}>
              <div className="decision-panel-heading"><h3>Response</h3>
                <span role="status">{status}</span>
              </div>
              {metrics && <dl className="llm-metrics" aria-label="Response metrics">
                <div><dt>Response time</dt><dd>{metrics.elapsedMs < 1000
                  ? `${Math.round(metrics.elapsedMs)} ms` : `${(metrics.elapsedMs / 1000).toFixed(2)} s`}</dd></div>
                <div><dt>Input tokens</dt><dd>{metrics.inputTokens?.toLocaleString() ?? '—'}</dd></div>
                <div><dt>Output tokens</dt><dd>{metrics.outputTokens?.toLocaleString() ?? '—'}</dd></div>
              </dl>}
              {answer
                ? <div className="llm-answer">{answer}</div>
                : <div className="decision-response-empty">Generated text will appear here.</div>}
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
}
