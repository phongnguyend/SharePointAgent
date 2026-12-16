import { matchesCue, type Transition } from './sceneTiming'
import { blockTextError, graphicError, graphicNames, isChart, isGraphic, type ScreenEntry } from './screenGraphics'
import { groupBlocks, rowOptions, type ScreenBlock, type ScreenComposition } from './dynamicScreens'
import type { StudioMetadata } from './studioPlan'

type Props = {
  composition: ScreenComposition
  narration: string
  patch: (value: Partial<StudioMetadata>) => void
  busy: boolean
}

export function CompositionEditor({ composition, narration, patch, busy }: Props) {
  const { blocks, theme, reveal } = composition
  const counts = [1, 2, 3].map(row => blocks.filter(block => block.row === row).length).filter(Boolean)
  function update(value: Partial<ScreenComposition>) {
    patch({ composition: { ...composition, ...value } })
  }
  function edit(index: number, value: Partial<ScreenBlock>) {
    update({ blocks: blocks.map((block, i) => i === index ? { ...block, ...value } : block) })
  }
  const error = blockTextError(blocks) ?? graphicError(blocks)
  function changeKind(index: number, kind: ScreenBlock['kind']) {
    let entries = blocks[index].entries ?? []
    if (!isGraphic(kind)) {
      entries = []
    } else if (!entries.length) {
      entries = [{ label: '', value: '' }, { label: '', value: '' }]
    }
    edit(index, { kind, entries })
  }
  function remove(index: number) {
    const next = counts.slice()
    next[blocks[index].row - 1]--
    update({ blocks: groupBlocks(blocks.filter((_, i) => i !== index), next.filter(Boolean)) })
  }
  function add() {
    const next = counts.slice()
    const last = next.length - 1
    if (next[last] < 3) {
      next[last]++
    } else if (next.length < 3) {
      next.push(1)
    } else {
      next[next.findIndex(size => size < 3)]++
    }
    update({ blocks: groupBlocks([...blocks, { kind: 'panel', row: 1, weight: 1, label: '', value: '' }], next) })
  }

  return <>
    <fieldset disabled={busy} className="video-settings">
      <label>Transition<select value={composition.transition ?? 'fade'} onChange={e => update({ transition: e.target.value as Transition })}>
        <option value="fade">Fade</option><option value="slide">Slide</option><option value="zoom">Zoom</option>
      </select></label>
      <label>Theme<select value={theme} onChange={e => update({ theme: e.target.value as typeof theme })}>
        <option value="ocean">Ocean</option><option value="forest">Forest</option><option value="plum">Plum</option>
      </select></label>
      <label>Reveal<select value={reveal} onChange={e => update({ reveal: e.target.value as typeof reveal })}>
        <option value="sequence">One at a time</option><option value="rows">By row</option><option value="together">Together</option>
      </select></label>
      <label>Items per row<select value={counts.join('+')} onChange={e => update({ blocks: groupBlocks(blocks, e.target.value.split('+').map(Number)) })}>
        {rowOptions(blocks.length).map(row => <option key={row.join('+')} value={row.join('+')}>{row.join(' + ')}</option>)}
      </select></label>
    </fieldset>
    <span className="video-meta">Use a short phrase from the narration to time a reveal. Timing is estimated from speech and pauses.
      {reveal !== 'sequence' && ' The earliest cue starts the entire group.'}</span>
    {blocks.map((block, index) => <div className="studio-block" key={index}>
      <div className="studio-block-heading"><strong>Row {block.row} · Item {index + 1}</strong>
        <button type="button" disabled={busy || blocks.length === 1} aria-label={'Remove item ' + (index + 1)}
          onClick={() => remove(index)}>Remove</button>
      </div>
      <fieldset disabled={busy} className="video-settings">
        <label>Style<select value={block.kind} onChange={e => changeKind(index, e.target.value as ScreenBlock['kind'])}>
          <option value="metric">Highlight</option><option value="panel">Fact</option>
          <option value="counter">Animated counter</option>
          {Object.entries(graphicNames).map(([kind, name]) => <option key={kind} value={kind}>{name}</option>)}
          <option value="step">Numbered step</option><option value="note">Note</option>
        </select></label>
        <label>Relative width<select value={block.weight} disabled={counts[block.row - 1] === 1}
          onChange={e => edit(index, { weight: +e.target.value })}>
          <option value="1">1</option><option value="2">2</option><option value="3">3</option>
        </select></label>
      </fieldset>
      <fieldset disabled={busy} className="video-settings">
        {(['label', 'value'] as const).map(field => <label key={field}>{field === 'label' ? 'Label' : isGraphic(block.kind) ? 'Subtitle / unit (optional)' : 'Value'} {index + 1}
          <input value={block[field]} maxLength={field === 'label' ? 48 : 64}
            onChange={event => edit(index, { [field]: event.target.value })} />
        </label>)}
      </fieldset>
      <CueField label={'Narration cue for item ' + (index + 1)} narration={narration} cue={block.cue} disabled={busy}
        onChange={cue => edit(index, { cue })} />
      {isGraphic(block.kind) && <EntryEditor narration={narration} kind={block.kind} entries={block.entries!} busy={busy}
        change={entries => edit(index, { entries })} />}
    </div>)}
    {error && <div className="video-notice" role="alert">{error}</div>}
    {blocks.length < 6 && <button type="button" disabled={busy} onClick={add}>Add item</button>}
  </>
}

function CueField({ label, cue, narration, disabled, onChange }: {
  label: string; cue?: string; narration: string; disabled: boolean; onChange: (value: string) => void
}) {
  return <label>{label}
    <input value={cue ?? ''} disabled={disabled} maxLength={100} placeholder="Automatic" onChange={e => onChange(e.target.value)} />
    {!matchesCue(narration, cue) && <span className="video-meta">Phrase missing from narration. Automatic timing will be used.</span>}
  </label>
}

function EntryEditor({ kind, entries, busy, change, narration }: {
  narration: string
  kind: ScreenBlock['kind']
  entries: ScreenEntry[]
  busy: boolean
  change: (entries: ScreenEntry[]) => void
}) {
  const labels = kind === 'timeline' ? ['Date', 'Milestone'] : kind === 'diagram' ? ['Stage', 'Action']
    : isChart(kind) ? ['Category', 'Number'] : ['Indicator', 'Value']
  return <>
    {entries.map((entry, i) => <fieldset disabled={busy} className="studio-entry" key={i}>
      {(['label', 'value'] as const).map((key, j) => <label key={key}>{labels[j]} {i + 1}
        <input maxLength={j ? 32 : 24} value={entry[key]} inputMode={j && isChart(kind) ? 'decimal' : 'text'}
          onChange={e => change(entries.map((item, n) => n === i ? { ...item, [key]: e.target.value } : item))} />
      </label>)}
      <button type="button" aria-label={'Remove entry ' + (i + 1)} disabled={entries.length <= 2}
        onClick={() => change(entries.filter((_, n) => n !== i))}>Remove</button>
      <div className="studio-entry-cue">
        <CueField label={'Narration cue for entry ' + (i + 1)} narration={narration} disabled={busy} cue={entry.cue}
          onChange={cue => change(entries.map((item, n) => n === i ? { ...item, cue } : item))} />
      </div>
    </fieldset>)}
    {entries.length < 4 && <button type="button" disabled={busy}
      onClick={() => change([...entries, { label: '', value: '' }])}>Add entry</button>}
  </>
}
