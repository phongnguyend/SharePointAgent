import { useState } from 'react'
import { Bot, Play, Square } from 'lucide-react'
import { generateText, isGemmaConfigured } from '../api/llmPlaygroundClient'
import { PlaygroundRequestTabs, type PlaygroundRequestTab } from '../components/PlaygroundRequestTabs'
import { ErrorBanner } from '../components/ui'
import { useModelRequest } from './useModelRequest'
import './LlmPlaygrounds.css'

const label = 'Gemma 4 · 26B-A4B'

export default function LlmPlaygrounds({ active }: { active: boolean }) {
  return <PlaygroundRequestTabs label={label} active={active}>
    {tab => <LlmRequest tab={tab} />}
  </PlaygroundRequestTabs>
}

function LlmRequest({ tab }: { tab: PlaygroundRequestTab }) {
  const { configured, busy, error, status, run, cancel } = useModelRequest(tab, isGemmaConfigured)
  const [prompt, setPrompt] = useState('')
  const [instructions, setInstructions] = useState('')
  const [temperature, setTemperature] = useState(0.7)
  const [maxTokens, setMaxTokens] = useState(1024)
  const [answer, setAnswer] = useState('')

  const valid = !!prompt.trim()
  function generate() {
    void run('Generating text…', async signal => {
      setAnswer('')
      await generateText({ prompt, instructions, temperature, maxTokens }, signal, text => setAnswer(value => value + text))
    })
  }

  return <section className="card">
    <div className="card-head decision-toolbar">
      <h2><Bot size={18} />{label}</h2>
      {tab.headerActions}
    </div>
    <div className="card-body stack">
      <p className="decision-description">Self-hosted Google Gemma · Text generation with streaming responses. Each request starts a new conversation.</p>
      <div className="playground-request-boundary">
        {tab.tabBar}
        <div className="stack playground-request-content" role="tabpanel" id={tab.panelId} aria-labelledby={tab.tabId}>
          {configured === false && <span role="status">Configure the {label} endpoint and API key on the server to begin.</span>}
          {error && <ErrorBanner message={error} />}
          <div className="decision-playground-grid">
            <div className="decision-panel">
              <div className="decision-panel-heading"><h3>Prompt</h3>
                {busy ? <button type="button" onClick={cancel}><Square size={14} />Cancel</button>
                  : <button type="button" className="primary" disabled={!configured || !valid} onClick={generate}>
                    <Play size={14} />Generate</button>}
              </div>
              <fieldset className="llm-fields" disabled={busy}>
                <div className="row">
                  <label>Temperature<input type="number" value={temperature} step={0.1} min={0} max={2}
                    onChange={e => setTemperature(Number(e.target.value))} /></label>
                  <label>Max tokens<input type="number" value={maxTokens} min={1} max={4096}
                    onChange={e => setMaxTokens(Number(e.target.value))} /></label>
                </div>
                <label>System instructions<textarea rows={3} placeholder="Optional tone or response format"
                  maxLength={4000} value={instructions} onChange={e => setInstructions(e.target.value)} /></label>
                <label>Message
                  <textarea rows={9} maxLength={16000} value={prompt}
                    placeholder="Ask Gemma a question…"
                    onChange={e => setPrompt(e.target.value)} />
                </label>
              </fieldset>
            </div>
            <div className="decision-panel" aria-busy={busy}>
              <div className="decision-panel-heading"><h3>Response</h3>
                <span role="status">{status}</span>
              </div>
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
