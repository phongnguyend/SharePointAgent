import type { ScreenComposition } from './dynamicScreens'
import { leadSamples, screenFps, speechRate } from './screenTiming'

export type Transition = 'fade' | 'slide' | 'zoom'
export type BlockTiming = { start: number; span: number; entries: { start: number; span: number }[] }
type Word = { key: string; index: number; weight: number }

const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' })

function words(text: string) {
  const list: Word[] = []
  for (const { segment, index, isWordLike } of segmenter.segment(text)) {
    if (isWordLike) {
      const key = segment.normalize('NFKC').toLowerCase()
      list.push({ key, index, weight: Math.sqrt(key.length) })
    }
  }
  return list
}

function match(tokens: Word[], phrase: string) {
  const parts = words(phrase.trim())
  if (!parts.length) {
    return -1
  }
  return tokens.findIndex((token, index) => token.key === parts[0].key &&
    parts.every((part, offset) => tokens[index + offset]?.key === part.key))
}

export function matchesCue(narration: string, cue?: string) {
  return !cue?.trim() || match(words(narration), cue) >= 0
}

// Estimate word starts on the voiced parts of the recording. Short gaps
// inside a word count towards its length, longer pauses consume no words.
function speechClock(duration: number, pcm?: Float32Array) {
  const lead = leadSamples / speechRate
  const length = pcm ? pcm.length / speechRate : duration - 2 * lead
  const end = lead + length
  const bins: number[] = []
  if (pcm) {
    const stride = speechRate / 100
    let peak = 0
    for (let i = 0; i < pcm.length; i += stride) {
      let sum = 0
      for (let j = i; j < Math.min(i + stride, pcm.length); j++) {
        sum += pcm[j] ** 2
      }
      const energy = Math.sqrt(sum / stride)
      peak = Math.max(peak, energy)
      bins.push(energy)
    }
    const threshold = Math.max(.0001, peak * .035)
    let last = -1
    for (let i = 0; i < bins.length; i++) {
      if (bins[i] >= threshold) {
        if (last >= 0 && i - last < 12) {
          bins.fill(1, last + 1, i)
        }
        last = i
        bins[i] = 1
      } else {
        bins[i] = 0
      }
    }
  }
  const active = bins.flatMap((value, i) => value ? [i] : [])
  const at = (fraction: number) => active.length
    ? lead + active[Math.min(active.length - 1, Math.floor(fraction * active.length))] / 100
    : lead + fraction * length
  return { at, end }
}

export function sceneTiming(narration: string, composition: ScreenComposition, duration: number, pcm?: Float32Array) {
  const clock = speechClock(duration, pcm)
  const tokens = words(narration)
  const total = tokens.reduce((sum, token) => sum + token.weight, 0)
  let accumulated = 0
  const starts = tokens.map(token => {
    const start = clock.at(accumulated / total)
    accumulated += token.weight
    return start
  })
  const captions: { start: number; text: string }[] = []
  for (let i = 0; i < tokens.length; i += 9) {
    captions.push({ start: starts[i], text: narration.slice(i ? tokens[i].index : 0, tokens[i + 9]?.index).trim() })
  }
  if (!tokens.length) {
    captions.push({ start: clock.at(0), text: narration })
  }

  const { reveal, blocks } = composition
  const group = blocks.map((block, i) => reveal === 'together' ? 0 : reveal === 'rows' ? block.row - 1 : i)
  const count = group[group.length - 1] + 1
  const finish = duration - Math.min(.42, duration * .24)
  const latest = finish - Math.min(.38, duration * .22)
  function cue(item: { cue?: string; label: string }) {
    const index = match(tokens, item.cue?.trim() || item.label)
    return index < 0 ? undefined : Math.min(latest, Math.max(0, starts[index] - .1))
  }
  const anchors = blocks.map(block => ({ block: cue(block), entries: (block.entries ?? []).map(cue) }))
  const groups: number[] = []
  for (let i = 0; i < count; i++) {
    // An explicit block cue takes precedence over earlier mentions of entry labels.
    const matches = anchors.flatMap((a, j) => {
      if (group[j] !== i) {
        return []
      }
      return blocks[j].cue?.trim() && a.block !== undefined ? [a.block] : [a.block, ...a.entries]
    })
      .filter((time): time is number => time !== undefined)
    const fallback = Math.min(latest, clock.at(i / count) - .1)
    groups.push(Math.max(groups[i - 1] ?? 0, matches.length ? Math.min(...matches) : fallback))
  }
  const timing = anchors.map((anchor, i) => {
    const start = groups[group[i]]
    const next = groups[group[i] + 1] ?? finish
    const span = Math.min(finish - start, Math.max(.32, Math.min(1.4, next - start)))
    const entries: number[] = []
    for (const time of anchor.entries) {
      const fallback = start + span * .65 * entries.length / anchor.entries.length
      entries.push(Math.max(entries[entries.length - 1] ?? start, Math.min(latest, time ?? fallback)))
    }
    return {
      start, span,
      entries: entries.map(time => ({ start: time, span: Math.min(.55, span, finish - time) })),
    }
  })
  return {
    blocks: timing,
    caption(time: number) {
      if (time < captions[0].start || time >= clock.end) {
        return ''
      }
      const next = captions.findIndex(caption => caption.start > time)
      return captions[(next < 0 ? captions.length : next) - 1].text
    },
  }
}

// Both boundaries meet on the same background, independent of the adjacent
// clip. Moving or regenerating a screen never requires re-encoding a neighbor.
export function transitionFrame(style: Transition, time: number, duration: number) {
  const smooth = (n: number) => {
    const t = Math.max(0, Math.min(n, 1))
    return t * t * (3 - 2 * t)
  }
  const enter = smooth(time / Math.min(.3, duration * .22))
  const exit = smooth((duration - 1 / screenFps - time) / Math.min(.35, duration * .22))
  return {
    opacity: enter * exit,
    x: style === 'slide' ? (exit - enter) * 150 : 0,
    scale: style === 'zoom' ? 1 + (enter - exit) * .065 : 1,
  }
}
