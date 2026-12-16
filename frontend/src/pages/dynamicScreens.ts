import { sceneTiming, type BlockTiming, type Transition } from './sceneTiming'
import { counterText, drawBreakdown, drawGraphic, isGraphic, type GraphicKind, type ScreenEntry } from './screenGraphics'
import type { StudioMetadata } from './studioPlan'

export type ScreenBlock = {
  label: string
  value: string
  kind: 'metric' | 'panel' | 'step' | 'note' | 'counter' | GraphicKind
  row: number
  weight: number
  entries?: ScreenEntry[] | null
  cue?: string
}
export type ScreenComposition = {
  theme: 'ocean' | 'forest' | 'plum'
  reveal: 'sequence' | 'rows' | 'together'
  transition?: Transition
  blocks: ScreenBlock[]
}

const palettes = {
  ocean: { ink: '#123652', accent: '#0469ba', soft: '#dbeafe', bright: '#87e8fa', background: '#f0f5fa' },
  forest: { ink: '#103e36', accent: '#006855', soft: '#d3eee2', bright: '#99f4cd', background: '#eff6f2' },
  plum: { ink: '#422652', accent: '#784093', soft: '#efdff6', bright: '#ffcfef', background: '#f7f2f9' },
}

export function screenPalette(screen: StudioMetadata) {
  return palettes[screen.composition.theme]
}

// A minimum column width keeps a small weight readable next to larger blocks.
// Coordinates stay inside the same content area used by the presenter transform.
export function placeBlocks(composition: ScreenComposition) {
  const { blocks, reveal } = composition
  const gap = 22
  const rows = blocks[blocks.length - 1].row
  const height = (514 - gap * (rows - 1)) / rows
  let step = 0
  let index = 0
  const boxes = []
  for (let row = 1; row <= rows; row++) {
    const members = blocks.filter(block => block.row === row)
    const total = members.reduce((sum, block) => sum + block.weight, 0)
    const extra = 1700 - (members.length - 1) * gap - members.length * 390
    let x = 110
    for (const block of members) {
      const width = 390 + extra * block.weight / total
      const order = reveal === 'sequence' ? index : reveal === 'rows' ? row - 1 : 0
      const groups = reveal === 'sequence' ? blocks.length : reveal === 'rows' ? rows : 1
      boxes.push({ x, y: 350 + (row - 1) * (height + gap), width, height, kind: block.kind,
        step: block.kind === 'step' ? ++step : 0, index, order, groups })
      x += width + gap
      index++
    }
  }
  return boxes
}

function lines(ctx: CanvasRenderingContext2D, value: string, width: number) {
  if (ctx.measureText(value).width <= width) {
    return [value]
  }
  const chars = Array.from(value)
  const middle = Math.ceil(chars.length / 2)
  for (let i = 0; i < middle / 2; i++) {
    for (const at of [middle - i, middle + i]) {
      if (chars[at] === ' ') {
        return [chars.slice(0, at).join(''), chars.slice(at + 1).join('')]
      }
    }
  }
  return [value]
}

export function drawBlocks(ctx: CanvasRenderingContext2D, screen: StudioMetadata, time: number, duration: number,
  timing: BlockTiming[] = sceneTiming(screen.narration ?? '', screen.composition, duration).blocks) {
  const colors = screenPalette(screen)
  for (const box of placeBlocks(screen.composition)) {
    const { x, y, width, height, kind, index, step } = box
    const item = screen.composition.blocks[index]
    const { start: delay, span, entries } = timing[index]
    const progress = Math.min(1, Math.max(0, (time - delay) / span))
    const t = Math.min(1, Math.max(0, (time - delay) / Math.min(.35, span)))
    if (!t) {
      continue
    }
    const reveal = t * t * (3 - 2 * t)
    ctx.save()
    ctx.globalAlpha *= reveal
    ctx.translate(x, y + (1 - reveal) * 28)
    const compact = height < 200
    const inset = compact ? 26 : 36
    const metric = kind === 'metric' || kind === 'counter'
    const note = kind === 'note'
    const start = inset + (step ? 68 : 0)
    const available = width - start - inset
    ctx.beginPath()
    ctx.roundRect(0, 0, width, height, 22)
    ctx.fillStyle = metric ? colors.ink : note ? colors.soft : '#ffffff'
    ctx.fill()
    if (kind === 'panel' && drawBreakdown(ctx, item, colors, width, height)) {
      ctx.restore()
      continue
    }
    if (isGraphic(kind)) {
      const phases = entries.map(entry => Math.max(0, Math.min(1, (time - entry.start) / entry.span)))
      drawGraphic(ctx, item, colors, width, height, phases, screen.locale, screen.title)
      ctx.restore()
      continue
    }
    if (step) {
      ctx.beginPath()
      ctx.arc(inset + 23, height / 2, 24, 0, Math.PI * 2)
      ctx.fillStyle = colors.accent
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      ctx.font = '700 28px "Segoe UI", sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText(String(step), inset + 23, height / 2 + 10)
      ctx.textAlign = 'left'
    }
    const size = Math.min(height * .235, width * .095, metric ? 100 : note ? 46 : 66)
    const font = (metric ? '700 ' : '600 ') + size + 'px "Segoe UI", sans-serif'
    ctx.font = font
    const singleText = !item.label.trim() || !item.value.trim()
    const values = kind === 'counter'
      ? [counterText(item.value, 1 - (1 - progress) ** 3)]
      : lines(ctx, item.value.trim() || item.label, available)
    if (singleText) {
      ctx.textBaseline = 'middle'
      ctx.fillStyle = metric ? '#ffffff' : colors.ink
      values.forEach((line, i) => ctx.fillText(line, start, height / 2 + (i - (values.length - 1) / 2) * size * 1.12, available))
      ctx.restore()
      continue
    }
    const labelSize = Math.min(36, height * .17)
    const labelY = height / 2 - (values.length * size * 1.12 + 12 - labelSize) / 2
    ctx.fillStyle = metric ? colors.bright : colors.accent
    ctx.font = '600 ' + labelSize + 'px "Segoe UI", sans-serif'
    ctx.fillText(item.label, start, labelY, available)
    ctx.font = font
    ctx.fillStyle = metric ? '#ffffff' : colors.ink
    values.forEach((line, i) => ctx.fillText(line, start, labelY + 12 + size * (1 + i * 1.12), available))
    ctx.restore()
  }
}

export function rowOptions(count: number) {
  const options: number[][] = []
  function add(prefix: number[], remaining: number) {
    if (!remaining) {
      options.push(prefix)
      return
    }
    if (prefix.length < 3) {
      for (let size = Math.min(remaining, 3); size >= 1; size--) {
        add([...prefix, size], remaining - size)
      }
    }
  }
  add([], count)
  return options
}

export function groupBlocks(blocks: ScreenBlock[], counts: number[]) {
  const rows = counts.flatMap((count, index) => Array<number>(count).fill(index + 1))
  return blocks.map((block, i) => ({ ...block, row: rows[i] }))
}
