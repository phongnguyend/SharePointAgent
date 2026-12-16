import { useToast } from '../components/Toast'
import { presets, presetName, saveQuality, type MuseTalkQuality } from './museTalkQuality'

const sliders = [
  ['audioOffsetMs', 'Audio offset', -300, 300, ' ms'],
  ['cropOffsetPx', 'Face crop', -20, 20, ' px'],
  ['blendStrength', 'Blending strength', 0, 100, '%'],
  ['stabilization', 'Temporal stabilization', 0, 100, '%'],
] as const

export function MuseTalkSettings({ value, change }: { value: MuseTalkQuality; change: (value: MuseTalkQuality) => void }) {
  const toast = useToast()
  const preset = presetName(value)
  return <details className="muse-settings">
    <summary>Advanced settings · {preset}</summary>
    <div className="muse-options">
      <label>Quality preset<select value={preset} onChange={event => change(presets[event.target.value as keyof typeof presets])}>
        {Object.keys(presets).map(name => <option key={name}>{name}</option>)}
        <option disabled>Custom</option>
      </select></label>
      <div className="muse-sliders">
        {sliders.map(([field, label, min, max, unit]) => <label key={field}>
          <span>{label}<span className="muse-value" aria-hidden="true">{value[field]}{unit}</span></span>
          <input type="range" aria-label={label} min={min} max={max} value={value[field]}
            aria-valuetext={value[field] + unit} onChange={event => change({ ...value, [field]: +event.target.value })} />
        </label>)}
      </div>
      <span className="video-meta">Positive offsets move lips later. Positive crop values move the crop center down. Adjust any control for a custom preset.</span>
      <div className="muse-buttons">
        <label><input type="checkbox" checked={value.skinMatching} onChange={e => change({ ...value, skinMatching: e.target.checked })} />Skin-tone matching</label>
        <label><input type="checkbox" checked={value.jawBlending} onChange={e => change({ ...value, jawBlending: e.target.checked })} />Jaw blending</label>
      </div>
      <div className="muse-buttons">
        <button type="button" onClick={() => {
          try {
            saveQuality(value)
            toast.success('Saved for new MuseTalk requests and Video Studio renders in this browser.')
          } catch {
            toast.error('Browser storage is unavailable. Settings still apply to this request.')
          }
        }}>Save as default</button>
        <button type="button" onClick={() => change(presets.Natural)}>Reset to Natural</button>
      </div>
    </div>
  </details>
}
