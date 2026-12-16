import type { StudioMetadata } from './studioPlan'
import type { ScreenBlock, screenPalette } from './dynamicScreens'

export const graphicNames = {
  bar: 'Bar chart', line: 'Line chart', area: 'Area chart', pie: 'Pie chart',
  dashboard: 'Dashboard', timeline: 'Timeline', diagram: 'Flow diagram',
}

export type GraphicKind = keyof typeof graphicNames
export type ScreenEntry = { label: string; value: string; cue?: string }

export function isGraphic(kind: ScreenBlock['kind']): kind is GraphicKind {
  return Object.hasOwn(graphicNames, kind)
}

export function isChart(kind: ScreenBlock['kind']) {
  return ['bar', 'line', 'area', 'pie'].includes(kind)
}

const amount = /^([^\d+-]*)(\d{1,3}(?:,\d{3})+|\d{1,12})(\.\d{1,6})?(\D*)$/

function parseAmount(value: string) {
  const match = amount.exec(value)
  if (!match || value.replace(/\D/g, '').length > 15) {
    return
  }
  const [, prefix, whole, fraction = '', suffix] = match
  return { prefix, whole, fraction, suffix, digits: Number(whole.replaceAll(',', '') + fraction.slice(1)) }
}

export function counterText(value: string, progress: number) {
  const parsed = parseAmount(value)
  if (!parsed || progress >= 1) {
    return value
  }
  const { prefix, whole, fraction, suffix, digits } = parsed
  const places = Math.max(0, fraction.length - 1)
  const current = String(Math.round(digits * progress)).padStart(places + 1, '0')
  let integer = current.slice(0, current.length - places)
  if (whole.includes(',')) {
    integer = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  }
  return prefix + integer + (places ? '.' + current.slice(-places) : '') + suffix
}

export function blockTextError(blocks: ScreenBlock[]) {
  for (const [index, block] of blocks.entries()) {
    const item = 'Item ' + (index + 1)
    if (['panel', 'step', 'note'].includes(block.kind)) {
      if (!block.label.trim() && !block.value.trim()) {
        return item + ' needs a label or value.'
      }
    } else if (!block.label.trim()) {
      return item + ' needs a label.'
    } else if (!isGraphic(block.kind) && !block.value.trim()) {
      return item + ' needs a value.'
    }
  }
}

export function graphicError(blocks: ScreenBlock[]) {
  for (const [i, block] of blocks.entries()) {
    const item = 'Item ' + (i + 1)
    if (block.kind === 'counter' && !parseAmount(block.value)) {
      return item + ' needs one nonnegative amount, such as GBP 1,250.50 or 42%.'
    }
    if (!isGraphic(block.kind)) {
      continue
    }
    if (blocks.some(b => b.row > 2) || blocks.filter(b => b.row === block.row).length > 2) {
      return 'Use at most two rows and at most two items in a row with graphics. Change Items per row or remove an item.'
    }
    const entries = block.entries
    if (!entries || entries.length < 2 || entries.length > 4 || entries.some(e => !e.label.trim() || !e.value.trim())) {
      return item + ' needs two to four complete entries.'
    }
    if (isChart(block.kind) && entries.some(e => !/^\d{1,12}(?:\.\d{1,6})?$/.test(e.value))) {
      return item + ' needs nonnegative numbers such as 1250.50. Put the common unit in the subtitle.'
    }
    if (block.kind === 'pie' && entries.every(e => Number(e.value) === 0)) {
      return item + ' needs at least one positive slice.'
    }
  }
}

type Context = CanvasRenderingContext2D
type Palette = ReturnType<typeof screenPalette>

function text(ctx: Context, value: string, x: number, y: number, width: number, size: number, color: string,
  align: CanvasTextAlign = 'left', weight = 600) {
  ctx.fillStyle = color
  ctx.font = weight + ' ' + size + 'px "Segoe UI", sans-serif'
  ctx.textAlign = align
  ctx.textBaseline = 'middle'
  ctx.fillText(value, x, y, width)
}

function rect(ctx: Context, x: number, y: number, w: number, h: number, color: string, radius = 8) {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, radius)
  ctx.fillStyle = color
  ctx.fill()
}

function dot(ctx: Context, x: number, y: number, radius: number, color: string) {
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, 2 * Math.PI)
  ctx.fillStyle = color
  ctx.fill()
}

// Keep an amount with its label when a panel contains a compact list.
// If any part is prose, keep the original paragraph intact.
const breakdownSeparator = /\s*(?:[·•|;]|\r?\n)\s*/

export function breakdownRows(value: string): ScreenEntry[] | undefined {
  const parts = value.split(breakdownSeparator)
  if (parts.length < 2 || parts.length > 4) {
    return
  }
  const rows = []
  for (const part of parts) {
    const pair = part.trim().match(/^(.+?)(?:\s*:\s*|\s+)([+\-−]?(?:\p{Sc}|[A-Z]{3})?\s*[+\-−]?\d(?:[\d,.\u00a0\u202f ]*\d)?(?:\s*(?:%|\p{Sc}|[A-Z]{3}))?)$/u)
    if (!pair) {
      return
    }
    rows.push({ label: pair[1], value: pair[2].trim() })
  }
  return rows
}

export function drawBreakdown(ctx: Context, block: ScreenBlock, colors: Palette, width: number, height: number) {
  const inset = Math.min(44, width * .065)
  const available = width - inset * 2
  const heading = block.label.trim()
  // Keep number-first phrases together, including units and unlabelled amounts.
  const parts = block.value.trim().split(breakdownSeparator)
  if (parts.length >= 2 && parts.length <= 4 &&
    parts.every(part => /^(?:[A-Z]{3}\s+)?[+\-−]?\p{Sc}?\s*\d[\d., ]*%?(?:\s+[\p{L}/-]+){0,3}$/u.test(part))) {
    const columns = parts.length === 3 ? (width < 800 ? 1 : 3) : 2
    const rows = Math.ceil(parts.length / columns)
    const gap = Math.min(18, height * .05)
    const cellWidth = (available - gap * (columns - 1)) / columns
    const titleSize = Math.min(36, height * .15)
    const titleHeight = heading ? titleSize * 1.5 : 0
    const cellHeight = Math.min(112, (height - titleHeight - gap * (rows + 2)) / rows)
    const top = (height - titleHeight - rows * cellHeight - (rows - 1) * gap) / 2
    if (heading) {
      text(ctx, heading, inset, top + titleSize * .5, available, titleSize, colors.accent)
    }
    const size = Math.min(46, cellHeight * .55, cellWidth * .14)
    parts.forEach((part, i) => {
      const x = inset + (i % columns) * (cellWidth + gap)
      const y = top + titleHeight + Math.floor(i / columns) * (cellHeight + gap)
      rect(ctx, x, y, cellWidth, cellHeight, colors.background, 12)
      text(ctx, part, x + cellWidth / 2, y + cellHeight / 2, cellWidth * .92, size, colors.ink, 'center')
    })
    return true
  }
  const rows = breakdownRows(block.value)
  if (!rows) {
    return false
  }
  const line = Math.min(110, height / (rows.length + (heading ? 1.2 : .4)))
  const size = Math.min(39, line * .53, available * .069)
  const top = (height - line * (rows.length + (heading ? .84 : 0))) / 2
  if (heading) {
    text(ctx, heading, inset, top + line * .24, available, size * .92, colors.accent, 'left', 600)
  }
  ctx.font = '700 ' + size + 'px "Segoe UI", sans-serif'
  const column = Math.min(available * .52, Math.max(...rows.map(row => ctx.measureText(row.value).width)) + 6)
  const labelWidth = available - column - size * .65
  rows.forEach((row, i) => {
    const y = top + line * (i + (heading ? .84 : 0) + .5)
    if (i > 0) {
      rect(ctx, inset, y - line / 2, available, 2, colors.soft, 1)
    }
    text(ctx, row.label, inset, y, labelWidth, size, colors.ink, 'left', 500)
    text(ctx, row.value, width - inset, y, column, size, colors.ink, 'right', 700)
  })
  return true
}

function ease(n: number) {
  const t = Math.max(0, Math.min(n, 1))
  return t * t * (3 - 2 * t)
}

// The director supplies ungrouped decimals for chart geometry. Format only
// the labels, retaining every fractional digit without rounding through a float.
function numberStyle(locale: string) {
  let formatter: Intl.NumberFormat
  try {
    formatter = new Intl.NumberFormat(locale, { useGrouping: true, numberingSystem: 'latn' })
  } catch {
    formatter = new Intl.NumberFormat('en-GB')
  }
  const decimal = formatter.formatToParts(1.1).find(part => part.type === 'decimal')?.value ?? '.'
  return { locale, formatter, decimal }
}

let style = numberStyle('en-GB')

function chartNumber(value: string, locale = 'en-GB') {
  if (style.locale !== locale) {
    style = numberStyle(locale)
  }
  const [whole, fraction] = value.split('.')
  return style.formatter.format(Number(whole)) + (fraction ? style.decimal + fraction : '')
}

function currencyPrefix(unit: string) {
  switch (unit.trim().toUpperCase()) {
    case 'GBP':
    case '\u00a3':
      return '\u00a3'
    case 'EUR':
    case '\u20ac':
      return '\u20ac'
    case 'USD':
    case '$':
      return '$'
    default:
      return ''
  }
}

// Compare complete label/amount pairs. Never hide commentary, different
// amounts or extra facts just because a block is called "Legend".
function repeatsPie(panel: ScreenBlock, pie: ScreenBlock, locale?: string) {
  if (!pie.entries?.length || !['panel', 'note'].includes(panel.kind) || !/^legend\s*:?$/i.test(panel.label.trim())) {
    return false
  }
  const compact = (text: string) => text.toLowerCase().replace(/[\s:\u00b7\u2022;|]/g, '')
  const value = compact(panel.value)
  return [currencyPrefix(pie.value), pie.value, ''].some(unit =>
    [true, false].some(grouped => value === compact(pie.entries!.map(entry =>
      entry.label + unit + (grouped ? chartNumber(entry.value, locale) : entry.value)).join(''))))
}

export function piePresentation(screen: StudioMetadata) {
  const { blocks } = screen.composition
  const pies = blocks.filter(block => block.kind === 'pie')
  if (!pies.length) {
    return screen
  }
  const visible = blocks.filter(block => !pies.some(pie => repeatsPie(block, pie, screen.locale)))
  if (visible.length === blocks.length) {
    return screen
  }
  const rows = [...new Set(visible.map(block => block.row))]
  const layout = visible.map(block => ({ ...block, row: rows.indexOf(block.row) + 1 }))
  return { ...screen, composition: { ...screen.composition, blocks: layout } }
}

type Plot = { locale?: string; ctx: Context; data: ScreenEntry[]; colors: Palette; w: number; h: number; phases: number[] }

function bars({ ctx, data, colors, w, h, phases, locale }: Plot) {
  const max = Math.max(...data.map(d => Number(d.value))) || 1
  const row = h / data.length
  const size = Math.min(34, row * .59)
  data.forEach((entry, i) => {
    const y = row * (i + .5)
    const height = Math.min(36, row * .48)
    const length = w * .52
    const fraction = ease(phases[i])
    ctx.save()
    ctx.globalAlpha *= fraction
    text(ctx, entry.label, 0, y, w * .25, size, colors.ink)
    rect(ctx, w * .27, y - height / 2, length, height, colors.soft)
    rect(ctx, w * .27, y - height / 2, length * Number(entry.value) / max * fraction, height, colors.accent)
    text(ctx, chartNumber(entry.value, locale), w, y, w * .19, size, colors.ink, 'right', 700)
    ctx.restore()
  })
}

function trend({ ctx, data, colors, w, h, phases, locale }: Plot, area: boolean) {
  const max = Math.max(...data.map(d => Number(d.value))) || 1
  const size = h < 200 ? 23 : 31
  const base = h - size * 1.45
  const stride = w / data.length
  const points = data.map((entry, i) => ({
    x: (i + .5) * stride, y: base - Number(entry.value) / max * (base - size * 1.65),
  }))
  rect(ctx, 0, base, w, 3, colors.soft)
  ctx.save()
  ctx.beginPath()
  const extent = phases.slice(1).reduce((sum, phase) => sum + ease(phase), 0)
  ctx.rect(0, 0, stride * (.5 + extent) + 6, h)
  ctx.clip()
  ctx.beginPath()
  points.forEach(({ x, y }) => ctx.lineTo(x, y))
  ctx.strokeStyle = colors.accent
  ctx.lineWidth = 6
  ctx.lineJoin = 'round'
  ctx.stroke()
  if (area) {
    ctx.lineTo(points[points.length - 1].x, base)
    ctx.lineTo(points[0].x, base)
    ctx.fillStyle = colors.soft
    ctx.fill()
  }
  ctx.restore()
  points.forEach(({ x, y }, i) => {
    text(ctx, data[i].label, x, h - size * .55, stride - 10, size, colors.ink, 'center')
    if (phases[i] > 0) {
      ctx.save()
      ctx.globalAlpha *= ease(phases[i])
      dot(ctx, x, y, 9, colors.accent)
      dot(ctx, x, y, 4, '#ffffff')
      text(ctx, chartNumber(data[i].value, locale), x, y - size, stride - 10, size, colors.ink, 'center', 700)
      ctx.restore()
    }
  })
}

function pie({ ctx, data, colors, w, h, phases, locale }: Plot, prefix: string) {
  const wide = w >= 1200
  const radius = Math.min(w * .195, h * .46)
  const center = wide ? w * .215 : radius + 8
  const left = wide ? w * .44 : Math.min(w * .46, center + radius + 36)
  const right = wide ? w * .94 : w - 6
  const row = Math.min(h / data.length, wide ? 128 : 98)
  const size = Math.min(wide ? 43 : 32, row * .58)
  const marker = size * .32
  const labelX = left + marker * 2.7
  const amounts = data.map(entry => prefix + chartNumber(entry.value, locale))
  ctx.font = '700 ' + size + 'px "Segoe UI", sans-serif'
  const amountWidth = Math.min((right - labelX) * .52, Math.max(...amounts.map(amount => ctx.measureText(amount).width)) + 6)
  const total = data.reduce((sum, d) => sum + Number(d.value), 0)
  const shades = [colors.accent, '#e49b38', colors.ink, '#36b7a1']
  const start = -Math.PI / 2
  let angle = start
  data.forEach((entry, i) => {
    const end = angle + Math.PI * 2 * Number(entry.value) / total
    const phase = ease(phases[i])
    ctx.save()
    ctx.globalAlpha *= phase
    if (phase && end > angle) {
      ctx.beginPath()
      ctx.moveTo(center, h / 2)
      ctx.arc(center, h / 2, radius, angle, angle + phase * (end - angle))
      ctx.fillStyle = shades[i]
      ctx.fill()
    }
    angle = end
    const y = h / 2 + (i + .5 - data.length / 2) * row
    if (i > 0) {
      rect(ctx, left - marker, y - row / 2, right - left + marker, 2, colors.soft, 1)
    }
    dot(ctx, left, y, marker, shades[i])
    text(ctx, entry.label, labelX, y, right - labelX - amountWidth - 18, size, colors.ink)
    text(ctx, amounts[i], right, y, amountWidth, size, colors.ink, 'right', 700)
    ctx.restore()
  })
}

function dashboard({ ctx, data, colors, w, h, phases }: Plot) {
  const rows = data.length > 2 ? 2 : 1
  const height = (h - 10 * (rows - 1)) / rows
  const size = Math.min(31, height * .31)
  data.forEach((entry, i) => {
    const columns = i === 2 && data.length === 3 ? 1 : 2
    const width = (w - 12 * (columns - 1)) / columns
    const x = i % 2 * (width + 12)
    const phase = ease(phases[i])
    const y = Math.floor(i / 2) * (height + 10) + 14 * (1 - phase)
    ctx.save()
    ctx.globalAlpha *= phase
    rect(ctx, x, y, width, height, colors.background, 12)
    text(ctx, entry.label, x + 20, y + height * .29, width - 40, size, colors.accent)
    text(ctx, entry.value, x + 20, y + height * .7, width - 40, size * 1.25, colors.ink, 'left', 700)
    ctx.restore()
  })
}

function path({ ctx, data, colors, w, h, phases }: Plot, timeline: boolean) {
  const stride = w / data.length
  const mid = h / 2
  const size = Math.min(33, h * .17, stride * .15)
  if (timeline) {
    rect(ctx, stride / 2, mid - 3, w - stride, 6, colors.soft)
    const connections = phases.slice(1).reduce((sum, phase) => sum + ease(phase), 0)
    rect(ctx, stride / 2, mid - 3, stride * connections, 6, colors.accent)
  }
  data.forEach((entry, i) => {
    const x = stride * (i + .5)
    const phase = ease(phases[i])
    const width = stride - (timeline ? 12 : 46)
    ctx.save()
    ctx.globalAlpha *= phase
    if (timeline) {
      dot(ctx, x, mid, 13, colors.accent)
      dot(ctx, x, mid, 6, colors.bright)
    } else {
      const height = Math.min(h * .86, 180)
      rect(ctx, x - width / 2, mid - height / 2, width, height, colors.soft, 14)
      if (i > 0) {
        text(ctx, '\u2192', x - stride / 2, mid, 38, 38, colors.accent, 'center')
      }
    }
    const offset = size * (timeline ? 1.6 : .86)
    text(ctx, entry.label, x, mid - offset, width - 10, size, colors.accent, 'center')
    text(ctx, entry.value, x, mid + offset, width - 10, size * 1.1, colors.ink, 'center', 700)
    ctx.restore()
  })
}

export function drawGraphic(ctx: Context, block: ScreenBlock, colors: Palette, width: number, height: number, phases: number[], locale?: string, title?: string) {
  const inset = height < 300 ? 20 : 32
  const size = inset + 8
  ctx.beginPath()
  ctx.rect(0, 0, width, height)
  ctx.clip()
  const subtitle = block.value.trim()
  const prefix = block.kind === 'pie' ? currencyPrefix(subtitle) : ''
  const showHeading = block.kind !== 'pie' || block.label.trim() !== title?.trim() || (!!subtitle && !prefix)
  if (showHeading) {
    text(ctx, block.label, inset, inset + size / 2, subtitle ? width * .59 - inset : width - 2 * inset, size, colors.ink, 'left', 700)
    if (subtitle) {
      text(ctx, subtitle, width - inset, inset + size / 2, width * .36 - inset, size * .9, colors.accent, 'right')
    }
  }
  const top = showHeading ? inset + size + 15 : inset
  ctx.translate(inset, top)
  const plot = { ctx, colors, phases, locale, data: block.entries!, w: width - inset * 2, h: height - top - inset }
  switch (block.kind) {
    case 'bar':
      bars(plot)
      break
    case 'pie':
      pie(plot, showHeading ? '' : prefix)
      break
    case 'area':
    case 'line':
      trend(plot, block.kind === 'area')
      break
    case 'dashboard':
      dashboard(plot)
      break
    case 'diagram':
    case 'timeline':
      path(plot, block.kind === 'timeline')
      break
  }
}
