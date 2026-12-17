import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  plugins: [{
    name: 'mock-llm',
    load(id) {
      if (id.endsWith('/src/auth.ts')) {
        return `export const API_BASE = ''
          export const responses = []
          export const authorizedFetch = async () => responses.shift()`
      }
    },
  }],
})
after(() => server.close())
const { responses } = await server.ssrLoadModule('/src/auth.ts')
const { generateText } = await server.ssrLoadModule('/src/api/llmPlaygroundClient.ts')

for (const model of ['azure', 'gemma', 'qwen4']) {
  test(`${model} reads usage after the last choice and resets on the next request`, async () => {
    const signal = new AbortController().signal
    const finish = model === 'gemma' ? 'stop' : 'length'
    const text = 'data: {"choices":[{"delta":{"content":"Hello"}}],"usage":null}\n\n'
    responses.push(new Response(text +
      `data: {"choices":[{"finish_reason":"${finish}"}]}\n\n` +
      'data: {"choices":[],"usage":{"prompt_tokens":1234,"completion_tokens":7}}\n\ndata: [DONE]\n\n'))
    const parts = []
    const result = await generateText(model, {}, signal, part => parts.push(part))
    assert.deepEqual(parts, ['Hello'])
    assert.deepEqual(result, { usage: { inputTokens: 1234, outputTokens: 7 }, truncated: finish === 'length' })
    responses.push(new Response(text + 'data: [DONE]'))
    assert.deepEqual((await generateText(model, {}, signal, () => {})).usage, {})
  })
}
