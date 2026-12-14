import { useEffect, useRef, useState } from 'react'
import type { PlaygroundRequestTab } from '../components/PlaygroundRequestTabs'

export function useModelRequest({ id, active, onSummary }: PlaygroundRequestTab, checkConfigured: (signal: AbortSignal) => Promise<boolean>) {
  const [configured, setConfigured] = useState<boolean>()
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const operation = useRef<AbortController | null>(null)
  const busy = !!status
  useEffect(() => {
    onSummary(id, '', busy)
  }, [id, busy, onSummary])
  useEffect(() => () => operation.current?.abort(), [])
  useEffect(() => {
    if (!active) {
      return
    }
    const controller = new AbortController()
    const signal = controller.signal
    void checkConfigured(signal).then(value => {
      if (!signal.aborted) {
        setConfigured(value)
      }
    }).catch(cause => {
      if (!signal.aborted) {
        setError(cause.message)
      }
    })
    return () => controller.abort()
  }, [active, checkConfigured])

  async function run(message: string, generate: (signal: AbortSignal) => Promise<void>) {
    if (operation.current) {
      return
    }
    const controller = new AbortController()
    operation.current = controller
    const { signal } = controller
    setError('')
    setStatus(message)
    try {
      await generate(signal)
    } catch (cause) {
      if (!signal.aborted) {
        setError(cause instanceof Error ? cause.message : 'Generation failed.')
      }
    } finally {
      operation.current = null
      setStatus('')
    }
  }

  return { configured, busy, error, status, setStatus, run, cancel: () => operation.current?.abort() }
}
