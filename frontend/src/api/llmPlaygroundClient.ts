import { API_BASE, authorizedFetch } from '../auth'
import { request, toError } from './http'

const base = '/api/admin/llm-playground'

export type LlmModel = 'azure' | 'gemma' | 'qwen4'
export type DirectorRequest = {
  director: LlmModel
  engine: string
  brief: string
  systemPrompt: string
  validationRules: string
  schema: object
  maxOutputTokens: number
}
export type OpenDirectorRequest = (request: DirectorRequest) => void
export type LlmUsage = { inputTokens?: number; outputTokens?: number }

export async function isLlmConfigured(model: LlmModel, signal: AbortSignal) {
  const options = await request<Record<LlmModel, boolean>>(base + '/options', { signal })
  return options[model]
}

export async function generateText(model: LlmModel, input: {
  prompt: string; instructions: string; maxTokens: number; temperature?: number; storyboardEngine?: string
},
  signal: AbortSignal, append: (text: string) => void) {
  const response = await authorizedFetch(API_BASE + base + '/' + model, {
    method: 'POST', body: JSON.stringify(input), signal, headers: { 'Content-Type': 'application/json' },
  })
  if (!response.ok) {
    throw await toError(response)
  }
  if (!response.body) {
    throw new Error('Missing response stream.')
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let pending = ''
  let received = false
  let truncated = false
  const usage: LlmUsage = {}
  try {
    while (true) {
      const { value, done } = await reader.read()
      pending += done ? '\n' : value
      const lines = pending.split('\n')
      pending = lines.pop()!
      for (const line of lines) {
        if (!line.startsWith('data:')) {
          continue
        }
        const data = line.slice(5).trim()
        if (data === '[DONE]') {
          if (!received && !truncated) {
            throw new Error('The model returned no text. Try increasing the token limit.')
          }
          return { usage, truncated }
        }
        const chunk = JSON.parse(data)
        if (chunk.error) {
          throw new Error(chunk.error === 'filtered' ? 'The response was blocked by the content filter.' : 'The response stream was interrupted.')
        }
        // The final usage event can have no choices, even after a length stop.
        const inputTokens = chunk.usage?.prompt_tokens
        const outputTokens = chunk.usage?.completion_tokens
        if (Number.isSafeInteger(inputTokens) && inputTokens >= 0) {
          usage.inputTokens = inputTokens
        }
        if (Number.isSafeInteger(outputTokens) && outputTokens >= 0) {
          usage.outputTokens = outputTokens
        }
        const choice = chunk.choices?.[0]
        if (choice?.delta?.content) {
          received = true
          append(choice.delta.content)
        }
        if (choice?.finish_reason === 'length') {
          truncated = true
        }
      }
      if (done) {
        throw new Error('The response stream ended early.')
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}
