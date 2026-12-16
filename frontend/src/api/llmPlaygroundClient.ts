import { API_BASE, authorizedFetch } from '../auth'
import { request, toError } from './http'

const base = '/api/admin/llm-playground'

export type LlmModel = 'gemma' | 'qwen4'

export async function isLlmConfigured(model: LlmModel, signal: AbortSignal) {
  const options = await request<Record<LlmModel, boolean>>(base + '/options', { signal })
  return options[model]
}

export async function generateText(model: LlmModel, input: { prompt: string; instructions: string; maxTokens: number; temperature: number },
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
          if (!received) {
            throw new Error('The model returned no text. Try increasing the token limit.')
          }
          return
        }
        const choice = JSON.parse(data).choices?.[0]
        if (choice?.delta?.content) {
          received = true
          append(choice.delta.content)
        }
        if (choice?.finish_reason === 'length') {
          throw new Error('The response reached the token limit.')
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
