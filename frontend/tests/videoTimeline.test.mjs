import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, unlinkSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  plugins: [{
    name: 'timeline-test-service',
    load(id) {
      if (id.endsWith('/src/auth.ts')) {
        return `export const API_BASE = ''
          export const responses = []
          export const bodies = []
          export const urls = []
          export async function authorizedFetch(url, init) {
            urls.push(url)
            bodies.push(JSON.parse(init.body))
            return Response.json({ id: 'presenter' }, { status: responses.shift() })
          }`
      }
      if (id.endsWith('/api/speechPlaygroundClient.ts')) {
        return 'export const getSpeechOptions = async () => ({ configured: false, voices: [] })'
      }
      if (id.endsWith('/api/videoPlaygroundClient.ts')) {
        return `
          export const calls = []
          export const createVideo = async (_, settings) => {
            calls.push('create ' + settings.prompt)
            return { id: 'replacement' }
          }
          export const getVideo = async (_, id) => {
            calls.push('get ' + id)
            if (id === 'expired') {
              const { ApiError } = await import('./http')
              throw new ApiError('Expired', 404)
            }
            if (id === 'offline') {
              throw new Error('Offline')
            }
            return { status: 'completed' }
          }
          export const downloadVideo = async (_, id) => new Blob([id])
          export const deleteVideo = async (_, id) => calls.push('delete ' + id)
        `
      }
    },
  }],
})
after(() => server.close())
const { renderTimeline, assignPresenters, humanProfile } = await server.ssrLoadModule('/src/pages/timelineJobs.ts')
const { sampleFace, makeHumanPose } = await server.ssrLoadModule('/src/pages/humanPresenter.ts')
const { facialPose } = await server.ssrLoadModule('/src/pages/studioPresenter.ts')
const { calls } = await server.ssrLoadModule('/src/api/videoPlaygroundClient.ts')

test('LongCat uses the presenter route without LTX-only settings', async () => {
  const { createPresenter } = await server.ssrLoadModule('/src/api/videoPlaygroundClient.ts?presenter')
  const { bodies, responses } = await server.ssrLoadModule('/src/auth.ts')
  responses.push(202)
  await createPresenter('longcat', 'male', 'AQI=', new AbortController().signal, {
    seed: 12, prompt: 'Hi', portrait: 'jpeg', quality: { audioOffsetMs: 5 },
  })
  assert.deepEqual(bodies.at(-1), { profile: 'male', pcm: 'AQI=', seed: 12, prompt: 'Hi', portrait: 'jpeg' })
})

test('MuseTalk uses its dedicated route and omits motion prompts', async () => {
  const { createPresenter } = await server.ssrLoadModule('/src/api/videoPlaygroundClient.ts?presenter')
  const { bodies, responses, urls } = await server.ssrLoadModule('/src/auth.ts')
  responses.push(202)
  await createPresenter('musetalk', 'female', 'AQI=', new AbortController().signal, {
    seed: 42, prompt: 'Ignored', portrait: 'jpeg',
  })
  assert.equal(urls.at(-1), '/api/admin/video-playground/musetalk/jobs/presenter')
  assert.deepEqual(bodies.at(-1), { profile: 'female', pcm: 'AQI=', seed: 42, portrait: 'jpeg' })
  responses.push(202)
  await createPresenter('musetalk', 'female', 'AQI=', new AbortController().signal, {
    seed: 42, prompt: '', referenceFrame: 246,
  })
  assert.deepEqual(bodies.at(-1), { profile: 'female', pcm: 'AQI=', seed: 42, referenceFrame: 246 })
  const { portraitPresenter, presenterLabel } = await server.ssrLoadModule('/src/pages/timelineJobs.ts')
  assert.deepEqual(portraitPresenter('musetalk-male'), { model: 'musetalk', profile: 'male' })
  assert.match(presenterLabel('musetalk-female'), /Female presenter .*MuseTalk/)
})

test('MuseTalk preferences and long narration offsets preserve the original signal', async () => {
  const { presets, presetName, loadQuality, saveQuality, drivingSamples } = await server.ssrLoadModule('/src/pages/museTalkQuality.ts')
  const { createPresenter } = await server.ssrLoadModule('/src/api/videoPlaygroundClient.ts?presenter')
  const { bodies, responses } = await server.ssrLoadModule('/src/auth.ts')
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const store = new Map()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => store.get(key), setItem: (key, value) => store.set(key, value),
  } })
  try {
    assert.deepEqual(loadQuality(), presets.Natural)
    const quality = { ...presets.Smooth, audioOffsetMs: -10 }
    saveQuality(quality)
    assert.equal(presetName(loadQuality()), 'Custom')
    responses.push(202)
    await createPresenter('musetalk', 'female', 'AQI=', new AbortController().signal, {
      seed: 42, prompt: '', quality: loadQuality(),
    })
    assert.deepEqual(bodies.at(-1).quality, quality)
    saveQuality({ ...quality, stabilization: 101 })
    assert.deepEqual(loadQuality(), presets.Natural)
  } finally {
    if (original) {
      Object.defineProperty(globalThis, 'localStorage', original)
    } else {
      delete globalThis.localStorage
    }
  }
  const samples = new Float32Array(300000)
  samples[240000] = 1
  assert.equal(drivingSamples(samples, -10).indexOf(1), 239760)
  assert.equal(drivingSamples(samples, 10).indexOf(1), 240240)
  assert.equal(samples.indexOf(1), 240000)
})

test('MuseTalk estimates use observed eight-frame batches across clips', async () => {
  const { presenterTimer, estimateSeconds } = await server.ssrLoadModule('/src/pages/presenterTiming.ts')
  let state
  let now = 0
  const timer = presenterTimer(value => {
    state = value
  }, 'musetalk', 1, () => now)
  timer.plan([240000, 24000])
  assert.equal(state.total, 36)
  timer.submit(240000)
  timer.progress('running', 10)
  assert.equal(estimateSeconds(state, now), undefined)
  now = 3000
  timer.progress('running', 18)
  assert.equal(state.completed, 3)
  assert.equal(estimateSeconds(state, now), 33)
  timer.startDownload()
  timer.submit(24000)
  timer.progress('running', 37)
  assert.equal(state.completed, 33)
  assert.equal(timer.finish().completed, 36)
})

test('presenter refresh reuses speech and preserves other clips and unfinished screens', async () => {
  const { presenterPass } = await server.ssrLoadModule('/src/pages/timelineJobs.ts')
  const { speechFrames } = await server.ssrLoadModule('/src/pages/screenTiming.ts')
  const saved = ['a', 'b', 'c', 'd'].map((id, i) => ({
    id, settings: { frames: speechFrames(24000) }, clip: i === 3 ? undefined : new Blob([id]),
    studio: { narration: id, voice: 'voice', showPresenter: i % 2 === 0 },
    speech: { voice: 'voice', text: id, samples: 24000, wav: new Blob([id]) },
    presenter: i % 2 === 0 ? 'longcat-female' : undefined,
  }))
  const scenes = assignPresenters(saved, 'musetalk-female')
  const single = presenterPass(saved, [scenes[2]], 'voice')
  assert.deepEqual([...single.ids], ['c'])
  assert.equal(single.source[0], saved[0])
  assert.equal(single.source[2].speech, saved[2].speech)
  assert.equal(single.source[2].settings.frames, saved[2].settings.frames)
  assert.equal(single.source[2].presenter, 'musetalk-female')
  assert.equal(single.source[2].clip, undefined)
  assert.deepEqual(single.checkpoint(single.source), saved)
  const bulk = presenterPass(saved, [scenes[0], scenes[2]], 'voice')
  const rendered = bulk.source.slice()
  rendered[0] = { ...rendered[0], clip: new Blob(['new']) }
  const partial = bulk.checkpoint(rendered)
  assert.equal(partial[0], rendered[0])
  assert.deepEqual(partial.slice(1), saved.slice(1))
  rendered[2] = { ...rendered[2], clip: new Blob(['new']) }
  assert.deepEqual(bulk.checkpoint(rendered), [rendered[0], saved[1], rendered[2], saved[3]])
  assert.throws(() => presenterPass(saved, [scenes[1]], 'voice'))
  assert.throws(() => presenterPass(saved, [scenes[0]], 'different voice'))
  assert.throws(() => presenterPass(saved, [{ ...scenes[0], speech: undefined }], 'voice'))
})

test('presenter placement follows each screen through edits, profile changes and reordering', () => {
  const scenes = [1, 2, 3, 4].map(id => ({
    id, studio: { showPresenter: id === 2 }, clip: new Blob(), speech: { revision: String(id) },
  }))
  const selected = assignPresenters(scenes, 'female')
  assert.deepEqual(selected.map(s => s.presenter), [undefined, 'female', undefined, undefined])
  assert.deepEqual(selected.map(s => !!s.clip), [true, false, true, true])
  assert.equal(selected[1].speech, scenes[1].speech)
  const rendered = selected.map(s => ({ ...s, clip: new Blob() }))
  assert.deepEqual(assignPresenters(rendered, 'female'), rendered)
  const reordered = assignPresenters([rendered[1], rendered[0], ...rendered.slice(2)], 'female')
  assert.deepEqual(reordered.map(s => !!s.clip), [true, true, true, true])
  assert.equal(reordered[0].presenter, 'female')
  for (const choice of ['male', '3d-male', '3d-female', 'makehuman-female', 'makehuman-male', 'longcat-female', 'longcat-male', 'musetalk-female', 'musetalk-male', undefined]) {
    const changed = assignPresenters(rendered, choice)
    assert.deepEqual(changed.map(s => !!s.clip), [true, false, true, true])
    assert.equal(changed[1].studio.showPresenter, true)
  }
  const edited = rendered.map(s => ({ ...s, studio: { showPresenter: s.id === 3 } }))
  assert.deepEqual(assignPresenters(edited, 'female').map(s => !!s.clip), [true, false, false, true])
  assert.equal(assignPresenters([scenes[0]], 'male')[0].presenter, undefined)
})

test('LongCat estimates use measured windows and exclude queue, startup and download time', async () => {
  const { presenterTimer, inferenceWindows, estimateSeconds } = await server.ssrLoadModule('/src/pages/presenterTiming.ts')
  assert.deepEqual([1, 93, 94, 173, 174, 250].map(frames => inferenceWindows(frames * 960)), [1, 1, 2, 2, 3, 3])
  let now = 0
  let state
  const timer = presenterTimer(value => {
    state = value
  }, 'longcat', 2, () => now)
  timer.plan([240000, 48000])
  timer.submit(240000)
  timer.progress('queued', 0)
  now = 10000
  timer.progress('running', 1)
  now = 400000
  assert.equal(estimateSeconds(state, now), 500)
  timer.progress('running', 10)
  now += 100000
  timer.progress('running', 38)
  assert.equal(state.completed, 1)
  assert.equal(estimateSeconds(state, now + 10000), 290)
  now += 200000
  timer.progress('running', 95)
  timer.startDownload()
  now += 20000
  timer.submit(48000)
  timer.progress('running', 10)
  assert.equal(state.clip, 2)
  assert.equal(state.completed, 3)
  assert.equal(estimateSeconds(state, now), 100)
  now += 100000
  timer.startDownload()
  timer.update('Composing')
  const result = timer.finish()
  assert.equal(result.completed, 4)
  assert.equal(result.durations.Generating, 400000)
  assert.equal(result.durations['Loading model'], 390000)
  assert.equal(estimateSeconds(result, now), undefined)
})

test('Standalone presenters split 30.80 seconds into four bounded jobs at 25 fps', async () => {
  const { presenterWindows } = await server.ssrLoadModule('/src/pages/studioPortraits.ts')
  for (const length of [240000, 240001, 739200, 739201]) {
    const windows = presenterWindows(new Float32Array(length), 25)
    assert.equal(windows.length, length === 240000 ? 1 : length === 240001 ? 2 : 4)
    let next = 0
    for (const { start, end } of windows) {
      assert.equal(start, next)
      assert.ok(end > start && (end - start) * 960 <= 240000)
      next = end - 4
    }
    assert.equal(windows.at(-1).end, Math.ceil(length / 960))
  }
})

test('Portrait presenters cover long narration on the Studio clock without dropping the last partial frame', async () => {
  const { presenterWindows } = await server.ssrLoadModule('/src/pages/studioPortraits.ts')
  const { portraitPresenter, presenterLabel } = await server.ssrLoadModule('/src/pages/timelineJobs.ts')
  assert.deepEqual(portraitPresenter('longcat-male'), { model: 'longcat', profile: 'male' })
  assert.deepEqual(portraitPresenter('longcat-female'), { model: 'longcat', profile: 'female' })
  assert.equal(portraitPresenter('3d-female'), undefined)
  assert.match(presenterLabel('longcat-female'), /Female presenter .*LongCat/)
  for (const length of [1, 240000, 240001, 61 * 24000 + 1, 180 * 24000]) {
    const windows = presenterWindows(new Float32Array(length))
    assert.equal(windows[0].start, 0)
    assert.equal(windows.length === 1, length <= 240000)
    let frames = 0
    for (const [i, { start, end }] of windows.entries()) {
      assert.ok(end > start && end - start <= 300)
      if (i > 0) {
        assert.equal(start, windows[i - 1].end - 4)
      }
      frames += end - start - (i ? 4 : 0)
    }
    assert.equal(frames, Math.ceil(length / 800))
  }
  const speech = new Float32Array(20 * 24000).fill(0.25)
  speech.fill(0, 266 * 800, 270 * 800)
  assert.equal(presenterWindows(speech)[0].end, 270)
})

test('retired presenter profiles clear only affected output and preserve narration and placement', () => {
  const first = { studio: {}, presenter: 'ltx-female', clip: new Blob(), speech: { revision: 'voice' } }
  const middle = { studio: { showPresenter: false }, clip: new Blob() }
  const updated = assignPresenters([first, middle])
  assert.equal(updated[0].presenter, undefined)
  assert.equal(updated[0].clip, undefined)
  assert.equal(updated[0].speech, first.speech)
  assert.equal(updated[0].studio.showPresenter, true)
  assert.equal(updated[1], middle)
  assert.equal(assignPresenters(updated, 'makehuman-female')[0].presenter, 'makehuman-female')
})

test('3D humans use locally bundled facial controls and stay independent of LTX', () => {
  for (const profile of ['female', 'male']) {
    assert.equal(humanProfile('3d-' + profile), profile)
    assert.equal(humanProfile(profile), undefined)
    const glb = readFileSync('public/assets/presenters/' + profile + '.glb')
    assert.equal(glb.toString('ascii', 0, 4), 'glTF')
    const model = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)))
    const names = model.meshes[0].extras.targetNames
    for (const key of ['jawOpen', 'mouthClose', 'mouthPucker', 'mouthSmileLeft', 'eyeBlinkRight', 'browInnerUp']) {
      assert.ok(names.includes(key))
    }
    assert.ok(model.images.every(image => !image.uri))
  }
})

test('MakeHuman profiles ship self-contained rigs with nonzero, floating-point jaw targets', () => {
  for (const profile of ['makehuman-female', 'makehuman-male']) {
    assert.equal(humanProfile(profile), profile)
    const glb = readFileSync('public/assets/presenters/' + profile + '.glb')
    const model = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)))
    assert.ok(model.nodes.some(node => node.name === 'mixamorig:Head'))
    assert.ok(model.nodes.some(node => node.name === 'eyes-high-poly'))
    assert.ok(model.images.every(image => !image.uri))
    const mesh = model.meshes[0]
    const names = mesh.extras.targetNames
    for (const key of ['jawOpen', 'eyeBlinkLeft', 'mouthSmile', 'mouthFunnel', 'mouthPucker']) {
      const target = mesh.primitives[0].targets[names.indexOf(key)]
      const accessor = model.accessors[target.POSITION]
      assert.equal(accessor.componentType, 5126)
      assert.ok(accessor.max.some((v, i) => v > accessor.min[i]))
    }
  }
})

test('MakeHuman maps paired lip controls and closes the jaw for sealed lips', () => {
  const pose = makeHumanPose(new Map([
    ['jawOpen', 0.5], ['mouthClose', 0.5], ['mouthStretchLeft', 0.3], ['mouthStretchRight', 0.7],
    ['browInnerUp', 0.2], ['mouthRight', 0.1],
  ]))
  assert.equal(pose.get('jawOpen'), 0)
  assert.equal(pose.get('mouthStretch'), 0.5)
  assert.equal(pose.get('mouthLeft'), -0.1)
  assert.equal(pose.get('browInnerUpLeft'), 0.2)
  assert.equal(pose.get('browInnerUpRight'), 0.2)
  assert.ok(makeHumanPose(new Map([['jawOpen', 0.5]])).get('jawOpen') > 0)
})

test('3D facial animation interpolates named channels at the audio clock and rests outside speech', () => {
  const motion = { fps: 30, names: ['mouthPucker', 'jawOpen', 'browInnerUp'], frames: [[0, 0.5, 0], [1, 0, 0.5]] }
  const pose = sampleFace(motion, 1 / 60)
  assert.equal(pose.get('jawOpen'), 0.25)
  assert.equal(pose.get('mouthPucker'), 0.5)
  assert.equal(pose.get('browInnerUp'), 0.25)
  assert.equal(sampleFace(motion, -0.1).has('jawOpen'), false)
  assert.equal(sampleFace(motion, 0.2).has('jawOpen'), false)
  assert.ok(sampleFace(undefined, 2.2).get('eyeBlinkLeft') > 0.99)
})

test('presenter mouth follows speech frames and rests during padding and closed lips', () => {
  const motion = { fps: 30, names: ['mouthClose', 'jawOpen'], frames: [[0, 0.4], [0.4, 0.4]] }
  assert.equal(facialPose(motion, -0.2).gap, 0)
  assert.ok(facialPose(motion, 0).gap > 0)
  assert.equal(facialPose(motion, 1 / 30).gap, 0)
  assert.equal(facialPose(motion, 2 / 30).gap, 0)
})
const signal = new AbortController().signal

test('voice timing replaces estimates in either direction before rendering', async () => {
  const { prepareScreens, speechFrames } = await server.ssrLoadModule('/src/pages/screenTiming.ts')
  const scenes = [10, 3].map((seconds, i) => ({
    id: String(i), settings: { frames: seconds * 30 }, studio: { seconds, narration: 'text' + i, voice: '' },
  }))
  const calls = []
  const snapshots = []
  const generate = async (text, voice, index) => {
    calls.push([text, voice])
    return { wav: new Blob([text]), samples: index ? 120001 : 24000 }
  }
  const save = async next => snapshots.push(next.map(s => s.settings.frames))
  const timed = await prepareScreens(scenes, 'UK', signal, generate, save)
  assert.ok(timed.every(scene => scene.speech.generationMs >= 0))
  assert.deepEqual(snapshots, [[48, 90], [48, 169]])
  assert.equal(speechFrames(120000), 168)
  assert.deepEqual(timed.map(s => s.studio.seconds), [10, 3])
  assert.equal(timed.some(s => s.clip), false)
  timed[0].studio.title = 'Visual change'
  await prepareScreens(timed, 'UK', signal, generate, save)
  assert.equal(calls.length, 2)
  timed[1].studio.narration = 'New text'
  const edited = await prepareScreens(timed, 'UK', signal, generate, save)
  assert.deepEqual(calls.slice(2), [['New text', 'UK']])
  const silent = await prepareScreens(edited, '', signal, generate, save)
  assert.deepEqual(silent.map(s => s.settings.frames), [300, 90])
  assert.equal(calls.length, 3)
  await prepareScreens(silent, 'US', signal, generate, save)
  assert.deepEqual(calls.slice(3), [['text0', 'US'], ['New text', 'US']])
})

test('switching output keeps the edited storyboard and measured voice without carrying model jobs', async () => {
  const { adaptOutput } = await server.ssrLoadModule('/src/pages/studioPlan.ts')
  const speech = { text: 'Words', voice: 'one', samples: 24000, wav: new Blob(['voice']) }
  const scene = {
    id: 'a', studio: { narration: 'Words', seconds: 12, voice: 'one' }, speech,
    settings: { prompt: 'Updated shot', frames: 48, seed: 42, steps: 30 }, clip: new Blob(), job: 'old',
  }
  const [shot] = adaptOutput([scene], 'self-forcing')
  assert.equal(shot.id, scene.id)
  assert.equal(shot.settings.prompt, 'Updated shot')
  assert.equal(shot.settings.steps, 4)
  assert.equal(shot.settings.frames, 33)
  assert.equal(shot.speech, speech)
  assert.equal(shot.job, undefined)
  assert.equal(shot.clip, undefined)
  assert.equal(adaptOutput([shot], 'screens')[0].settings.frames, 48)
})

test('regenerating speech preserves GPU footage and an output pass reuses the new audio', async () => {
  const { prepareScreens } = await server.ssrLoadModule('/src/pages/screenTiming.ts')
  const scene = {
    id: 'a', studio: { narration: 'Words', seconds: 12, voice: 'one' }, settings: { frames: 33 },
    speech: { text: 'Words', voice: 'one', samples: 24000, wav: new Blob(['old']) }, clip: new Blob(['shot']),
  }
  let calls = 0
  const generate = async () => {
    calls++
    return { samples: 48000, wav: new Blob(['new']) }
  }
  const next = await prepareScreens([scene], 'one', signal, generate, async () => {}, { force: true, footage: true })
  const [output] = await prepareScreens(next, 'one', signal, generate, async () => {}, { footage: true })
  assert.equal(calls, 1)
  assert.equal(await output.speech.wav.text(), 'new')
  assert.equal(output.clip, scene.clip)
  assert.equal(output.settings.frames, 33)
})

test('paused speech pass resumes from the first unmeasured scene', async () => {
  const { prepareScreens } = await server.ssrLoadModule('/src/pages/screenTiming.ts')
  const scenes = ['a', 'b'].map(id => ({ id, studio: { narration: id, seconds: 3 }, settings: { frames: 90 } }))
  const request = new AbortController()
  let saved
  const calls = []
  async function synthesize(text) {
    calls.push(text)
    return { wav: new Blob([text]), samples: 48000 }
  }
  await assert.rejects(prepareScreens(scenes, 'UK', request.signal, synthesize, async value => {
    saved = value
    request.abort()
  }), { name: 'AbortError' })
  assert.deepEqual(saved.map(s => s.settings.frames), [78, 90])
  const result = await prepareScreens(saved, 'UK', signal, synthesize, async () => {})
  assert.deepEqual(calls, ['a', 'b'])
  assert.deepEqual(result.map(s => s.settings.frames), [78, 78])
})

test('Auto prefers the requested region and falls back only within the same language', async () => {
  const { selectVoice } = await server.ssrLoadModule('/src/pages/studioPlan.ts')
  const speech = { configured: true, voices: [
    { locale: 'fr-FR', shortName: 'french', gender: 'Female' },
    { locale: 'en-US', shortName: 'us', gender: 'Female' },
    { locale: 'en-GB', shortName: 'british', gender: 'Male' },
  ] }
  assert.equal(selectVoice(speech, ' EN_gb ', 'auto'), 'british')
  assert.equal(selectVoice(speech, 'en-AU', 'auto'), 'us')
  assert.equal(selectVoice(speech, 'en', 'auto'), 'us')
  assert.equal(selectVoice(speech, 'en-US', 'british'), 'british')
  assert.throws(() => selectVoice(speech, 'zh-CN', 'auto'), /No Azure Speech voice/)
  assert.throws(() => selectVoice(speech, 'en', 'missing'), /unavailable/)
  assert.throws(() => selectVoice({ ...speech, configured: false }, 'en', 'auto'), /not configured/)
  assert.throws(() => selectVoice({ configured: true, voices: [] }, 'en', 'auto'), /No Azure Speech voice/)
})

test('only explicit captions mode bypasses speech for a silent saved timeline', async () => {
  const { timelineVoice } = await server.ssrLoadModule('/src/pages/studioPlan.ts')
  const scenes = [{ studio: { voice: '', locale: 'en-GB' }, clip: new Blob(['silent']) }]
  assert.equal(await timelineVoice(scenes, 'kokoro:af_heart', signal), 'kokoro:af_heart')
  assert.equal(await timelineVoice(scenes, 'kittentts:Bella', signal), 'kittentts:Bella')
  assert.equal(await timelineVoice(scenes, 'off', signal), '')
  await assert.rejects(timelineVoice(scenes, 'auto', signal), /not configured/)
  scenes[0].studio.voice = 'existing'
  assert.equal(await timelineVoice(scenes, 'auto', signal), 'existing')
  assert.equal(await timelineVoice(scenes, 'off', signal), '')
})

test('Studio maps a single plan to supported durations and keeps screen content outside GPU requests', async () => {
  const { storyboard } = await server.ssrLoadModule('/src/pages/studioPlan.ts')
  const plan = {
    title: 'Overview',
    scenes: [23, 48].map(seconds => ({
      seconds, showPresenter: seconds === 48, title: 'Savings', composition: {
        theme: 'ocean', reveal: 'sequence', blocks: [{ kind: 'metric', row: 1, weight: 1, label: 'Balance', value: 'GBP 94,218' }],
      },
      narration: 'Your balance', visualPrompt: 'Steady shot of the dashboard',
    })),
  }
  for (const [model, expected] of [['screens', [690, 1440]], ['wan21', [480, 480]],
    ['self-forcing', [480, 960]], ['ltx2', [720, 720]]]) {
    const scenes = storyboard(plan, model, 'voice')
    assert.deepEqual(scenes.map(scene => scene.studio.showPresenter), [false, true])
    assert.deepEqual(scenes.map(scene => scene.settings.frames), expected)
    assert.notEqual(scenes[0].id, scenes[1].id)
    assert.equal(scenes[0].studio.composition.blocks[0].value, 'GBP 94,218')
    assert.equal(scenes[0].settings.steps, model === 'self-forcing' ? 4 : 30)
    assert.deepEqual(Object.keys(scenes[0].settings).sort(), ['frames', 'negativePrompt', 'prompt', 'seed', 'steps'])
  }
})

test('Studio metadata survives remote job checkpoints and completed clip recovery', async () => {
  calls.length = 0
  const studio = { title: 'Opening', project: 'Story' }
  const scenes = [{ id: 'intro', studio, speech: { voice: 'one' }, settings: { prompt: 'boat' } }]
  const checkpoints = []
  const result = await renderTimeline('wan21', scenes, signal, async next => {
    checkpoints.push(next[0].studio)
  }, () => {})
  assert.ok(result[0].renderTime.screenMs >= 0)
  assert.deepEqual(checkpoints, [studio, studio])
  assert.equal(result[0].studio, studio)
  assert.equal(result[0].speech, scenes[0].speech)
})

test('reconnects, skips saved scenes and checkpoints a replacement before polling', async () => {
  calls.length = 0
  const scenes = [
    { id: '1', clip: new Blob(['saved']) },
    { id: '2', job: 'existing' },
    { id: '3', job: 'expired', settings: { prompt: 'lake' } },
  ]
  const result = await renderTimeline('wan21', scenes, signal, async next => {
    calls.push('save ' + next.map(s => s.clip ? 'clip' : s.job || 'pending').join(','))
  }, () => {})
  assert.deepEqual(calls, [
    'get existing', 'save clip,clip,expired', 'delete existing',
    'get expired', 'save clip,clip,pending', 'create lake', 'save clip,clip,replacement',
    'get replacement', 'save clip,clip,clip', 'delete replacement',
  ])
  assert.deepEqual(await Promise.all(result.map(s => s.clip.text())), ['saved', 'existing', 'replacement'])
})

test('pause during submission saves the job ID and skips polling', async () => {
  calls.length = 0
  const request = new AbortController()
  const scenes = [{ id: '1', settings: { prompt: 'lake' } }]
  const task = renderTimeline('wan21', scenes, request.signal, async next => {
    calls.push('saved ' + next[0].job)
  }, () => {})
  request.abort()
  await assert.rejects(task, { name: 'AbortError' })
  assert.deepEqual(calls, ['create lake', 'saved replacement'])
})

test('a transient failure never resubmits or discards an existing job', async () => {
  calls.length = 0
  await assert.rejects(renderTimeline('ltx2', [{ job: 'offline' }], signal, assert.fail, () => {}), /Offline/)
  assert.deepEqual(calls, ['get offline'])
})

test('a failed clip save keeps the remote job available for recovery', async () => {
  calls.length = 0
  await assert.rejects(renderTimeline('wan21', [{ job: 'existing' }], signal, async () => {
    throw new Error('Storage full')
  }, () => {}), /Storage full/)
  assert.deepEqual(calls, ['get existing'])
})

test('assembled H.264 scenes preserve frame count and stereo duration', async () => {
  const { joinScenes } = await server.ssrLoadModule('/src/pages/joinScenes.ts')
  const dir = mkdtempSync(join(tmpdir(), 'timeline-'))
  const file = join(dir, 'test.mp4')
  const ffmpeg = (...args) => execFileSync(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-y', ...args],
    { maxBuffer: 16000000 })
  try {
    for (const [fps, rate] of [[24, 24], [16, 16], [16, 32]]) {
      const scenes = [17, 33, 81].map((frames, i) => {
        const seconds = frames / fps
        const color = ['red', 'green', 'blue'][i]
        ffmpeg('-f', 'lavfi', '-i', `color=c=${color}:size=160x96:rate=${rate}:duration=${seconds}`,
          ...(fps === 24 ? ['-f', 'lavfi', '-i', `sine=sample_rate=24000:duration=${seconds}`, '-ac', '2', '-c:a', 'aac'] : []),
          '-c:v', 'libx264', file)
        return { clip: new Blob([readFileSync(file)]), settings: { frames, outputFps: rate } }
      })
      const result = await joinScenes(scenes, fps, fps === 24, signal)
      writeFileSync(file, Buffer.from(await result.arrayBuffer()))
      const video = ffmpeg('-xerror', '-i', file, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-')
      const stride = 160 * 96 * 3
      assert.equal(video.length / stride, 131 * rate / fps)
      for (const [channel, frame] of [0, 17, 50].entries()) {
        assert.ok(video[stride * frame * rate / fps + channel] > 100)
      }
      if (fps === 24) {
        const audio = ffmpeg('-xerror', '-i', file, '-map', '0:a', '-f', 's16le', '-')
        assert.ok(Math.abs(audio.length / 4 - 131000) <= 1024)
      }
    }
  } finally {
    if (existsSync(file)) {
      unlinkSync(file)
    }
    rmdirSync(dir)
  }
})

test('dynamic screen geometry keeps every valid row grouping inside the content area', async () => {
  const { groupBlocks, rowOptions, placeBlocks } = await server.ssrLoadModule('/src/pages/dynamicScreens.ts')
  for (let count = 1; count <= 6; count++) {
    const options = rowOptions(count)
    assert.ok(options.length)
    for (const sizes of options) {
      assert.equal(sizes.reduce((a, b) => a + b), count)
      assert.ok(sizes.length <= 3 && sizes.every(n => n > 0 && n <= 3))
      const blocks = groupBlocks(Array.from({ length: count }, (_, i) => ({
        kind: i % 2 ? 'metric' : 'step', weight: 1 + i % 3,
      })), sizes)
      for (const reveal of ['sequence', 'rows', 'together']) {
        const boxes = placeBlocks({ blocks, reveal, theme: 'forest' })
        assert.equal(boxes.length, count)
        for (const [index, box] of boxes.entries()) {
          assert.ok(box.x >= 110 && box.y >= 350 && box.x + box.width <= 1810.01 && box.y + box.height <= 864.01)
          assert.ok(box.width >= 390)
          assert.equal(box.order, reveal === 'sequence' ? index : reveal === 'rows' ? blocks[index].row - 1 : 0)
          assert.equal(box.step, index % 2 ? 0 : index / 2 + 1)
          for (const prior of boxes.slice(0, index)) {
            assert.ok(prior.x + prior.width < box.x || prior.y + prior.height < box.y)
          }
        }
      }
    }
  }
})

test('dynamic screen blocks reveal by row and preserve formatted values', async () => {
  const { drawBlocks } = await server.ssrLoadModule('/src/pages/dynamicScreens.ts')
  const values = []
  const ctx = new Proxy({
    globalAlpha: 1, fillText: text => values.push(text), measureText: () => ({ width: 100 }),
  }, { get: (target, key) => target[key] ?? (() => undefined) })
  const composition = { reveal: 'rows', theme: 'plum', blocks: [
    { row: 1, kind: 'metric', weight: 2, label: 'Total', value: 'GBP 94,218' },
    { row: 1, kind: 'panel', weight: 1, label: 'Plan', value: 'Current' },
    { row: 2, kind: 'note', weight: 1, label: 'Note', value: 'Illustrative' },
  ] }
  drawBlocks(ctx, { composition }, .8, 6)
  assert.deepEqual(values, ['Total', 'GBP 94,218', 'Plan', 'Current'])
  values.length = 0
  drawBlocks(ctx, { composition }, 4, 6)
  assert.deepEqual(values.slice(-2), ['Note', 'Illustrative'])
})

test('animated counter formats intermediate digits and restores the exact supplied amount', async () => {
  const { counterText, graphicError } = await server.ssrLoadModule('/src/pages/screenGraphics.ts')
  assert.equal(counterText('GBP 12,500.80', 0), 'GBP 0.00')
  assert.equal(counterText('GBP 12,500.80', .5), 'GBP 6,250.40')
  assert.equal(counterText('12.50%', 1), '12.50%')
  for (const value of ['-5', '2 to 4', '1,25', 'missing']) {
    assert.ok(graphicError([{ kind: 'counter', value }]))
  }
})

test('graphic editor validates chart values, pie totals, series sizes and row capacity', async () => {
  const { graphicError } = await server.ssrLoadModule('/src/pages/screenGraphics.ts')
  const entries = [{ label: 'Jan', value: '0' }, { label: 'Feb', value: '0.00' }]
  const block = { kind: 'bar', row: 1, entries }
  assert.equal(graphicError([block]), undefined)
  assert.ok(graphicError([{ ...block, kind: 'pie' }]))
  assert.ok(graphicError([{ ...block, entries: entries.slice(1) }]))
  assert.ok(graphicError([block, block, block]))
  assert.ok(graphicError([block, { kind: 'note', row: 3 }]))
  entries[1].value = '10%'
  assert.ok(graphicError([block]))
  assert.equal(graphicError([{ ...block, kind: 'dashboard' }]), undefined)
  entries[1].value = '12.30'
  assert.equal(graphicError([{ ...block, kind: 'pie' }]), undefined)
})

test('every graphic animates from the scene clock and shows all entries before a short scene ends', async () => {
  const { drawBlocks } = await server.ssrLoadModule('/src/pages/dynamicScreens.ts')
  const { graphicNames } = await server.ssrLoadModule('/src/pages/screenGraphics.ts')
  for (const kind of Object.keys(graphicNames)) {
    const entries = [{ label: 'One', value: '5' }, { label: 'Two', value: '10.00' }]
    const composition = { reveal: 'sequence', theme: 'forest', blocks: [
      { kind, entries, row: 1, weight: 1, label: 'Example', value: 'Units' },
    ] }
    const render = time => {
      const calls = []
      const ctx = new Proxy({ globalAlpha: 1, measureText: value => ({ width: value.length * 15 }) }, {
        get: (target, name) => target[name] ?? ((...args) => {
          assert.ok(args.every(arg => typeof arg !== 'number' || Number.isFinite(arg)))
          calls.push([name, ...args])
        }),
      })
      drawBlocks(ctx, { composition }, time, 1.2)
      return calls
    }
    assert.deepEqual(render(0), [])
    const final = render(.9)
    assert.notDeepEqual(render(.23), final)
    assert.deepEqual(render(.9), final)
    const text = final.filter(call => call[0] === 'fillText').map(call => call[1])
    for (const entry of entries) {
      assert.ok(text.includes(entry.label) && text.includes(entry.value), kind)
    }
  }
})

test('timing follows spoken intervals and skips a pause before a cue', async () => {
  const { sceneTiming, matchesCue } = await server.ssrLoadModule('/src/pages/sceneTiming.ts')
  const narration = 'First. Later!'
  const composition = { reveal: 'sequence', blocks: [
    { row: 1, label: 'A', cue: 'first' }, { row: 1, label: 'B', cue: 'LATER' },
  ] }
  const samples = new Float32Array(3 * 24000)
  samples.fill(.4, 0, 24000)
  samples.fill(.3, 2 * 24000)
  const timing = sceneTiming(narration, composition, 3.6, samples)
  assert.equal(timing.caption(.1), '')
  assert.equal(timing.caption(.2), narration)
  assert.equal(timing.caption(3.25), '')
  assert.ok(Math.abs(timing.blocks[1].start - 2.1) < .01)
  assert.equal(matchesCue(narration, 'First later'), true)
  assert.equal(matchesCue(narration, 'late'), false)
  assert.equal(matchesCue(narration, ' '), true)
  assert.ok(sceneTiming(narration, composition, 3.6).blocks[1].start < 1.8)
  assert.equal(samples[24000], 0)
})

test('rows share the earliest spoken cue and charts retain entry order', async () => {
  const { sceneTiming } = await server.ssrLoadModule('/src/pages/sceneTiming.ts')
  const text = 'One two six ten'
  const blocks = [
    { label: 'A', row: 1, cue: 'two' },
    { label: 'B', row: 1, cue: 'one', entries: [{ label: 'two' }, { label: 'ten' }] },
    { label: 'C', row: 2, cue: 'six' },
  ]
  const rows = sceneTiming(text, { blocks, reveal: 'rows' }, 8.4).blocks
  assert.equal(rows[0].start, rows[1].start)
  assert.ok(rows[2].start > 4)
  assert.ok(rows[1].entries[1].start > rows[1].entries[0].start + 3)
  const later = sceneTiming(text, { blocks: [{ ...blocks[1], cue: 'six' }], reveal: 'sequence' }, 8.4).blocks[0]
  assert.ok(later.start > 4)
  assert.equal(later.entries[0].start, later.start)
  const together = sceneTiming(text, { blocks, reveal: 'together' }, 8.4).blocks
  assert.equal(together[0].start, together[2].start)
  const automatic = sceneTiming('Updated text', { blocks, reveal: 'sequence' }, 1.2).blocks
  assert.ok(automatic[2].start > automatic[0].start)
  assert.ok(automatic.every(b => b.start + b.span < 1.2))
})

test('transitions meet at a common boundary without overlapping adjacent frame clocks', async () => {
  const { transitionFrame } = await server.ssrLoadModule('/src/pages/sceneTiming.ts')
  for (const style of ['fade', 'slide', 'zoom']) {
    for (const frames of [19, 90, 234]) {
      const duration = frames / 30
      assert.equal(transitionFrame(style, 0, duration).opacity, 0)
      assert.ok(transitionFrame(style, (frames - 1) / 30, duration).opacity < 1e-9)
      assert.deepEqual(transitionFrame(style, duration / 2, duration), { opacity: 1, x: 0, scale: 1 })
    }
  }
  assert.ok(transitionFrame('slide', .1, 3).x > 0)
  assert.ok(transitionFrame('zoom', 2.9, 3).scale > 1)
})

test('studio accepts optional subtitles and single text fields without dropping visible content', async () => {
  const { blockTextError } = await server.ssrLoadModule('/src/pages/screenGraphics.ts')
  const { drawBlocks } = await server.ssrLoadModule('/src/pages/dynamicScreens.ts')
  const blocks = [
    { kind: 'note', label: '', value: 'Keep this text', row: 1, weight: 1 },
    { kind: 'step', label: 'Review', value: '', row: 1, weight: 1 },
    { kind: 'bar', label: 'Balances', value: '', row: 2, weight: 1,
      entries: [{ label: 'A', value: '12.50' }, { label: 'B', value: '31.75' }] },
  ]
  assert.equal(blockTextError(blocks), undefined)
  assert.match(blockTextError([{ ...blocks[0], value: ' ' }]), /label or value/)
  assert.match(blockTextError([{ ...blocks[1], kind: 'metric' }]), /needs a value/)
  const values = []
  const ctx = new Proxy({
    globalAlpha: 1, fillText: text => values.push(text), measureText: () => ({ width: 100 }),
  }, { get: (target, key) => target[key] ?? (() => undefined) })
  drawBlocks(ctx, { composition: { blocks, theme: 'forest', reveal: 'sequence' } }, 5, 6)
  assert.deepEqual(values, ['Keep this text', '1', 'Review', 'Balances', 'A', '12.50', 'B', '31.75'])
})

test('chart labels group thousands by locale without changing values or chart geometry', async () => {
  const { drawBlocks } = await server.ssrLoadModule('/src/pages/dynamicScreens.ts')
  const entries = [
    { label: 'Personal', value: '25924' },
    { label: 'Employer', value: '38795' },
    { label: 'Tax relief', value: '6481' },
    { label: 'Other', value: '1234567.005600' },
  ]
  const original = structuredClone(entries)
  for (const kind of ['pie', 'bar', 'line', 'area']) {
    const composition = { theme: 'ocean', reveal: 'together', blocks: [
      { kind, label: 'Contributions', value: 'GBP', row: 1, weight: 1, entries },
    ] }
    function render(locale) {
      const labels = []
      const geometry = []
      const ctx = new Proxy({ globalAlpha: 1, fillText: value => labels.push(value), measureText: value => ({ width: value.length * 15 }) }, {
        get: (target, name) => target[name] ?? ((...args) => geometry.push([name, ...args])),
      })
      drawBlocks(ctx, { composition, locale }, 4, 5)
      return { labels, geometry }
    }
    const english = render('en-GB')
    for (const label of ['25,924', '38,795', '6,481', '1,234,567.005600']) {
      assert.ok(english.labels.includes(label), kind + ' ' + label)
    }
    const german = render('de-DE')
    assert.ok(german.labels.includes('1.234.567,005600'))
    assert.deepEqual(german.geometry, english.geometry)
    assert.deepEqual(render('invalid_locale').labels, english.labels)
    assert.deepEqual(render(undefined).labels, english.labels)
    assert.deepEqual(entries, original)
  }
})

test('pie legend replaces only a redundant text key and keeps all amounts aligned', async () => {
  const { piePresentation } = await server.ssrLoadModule('/src/pages/screenGraphics.ts')
  const { drawBlocks, placeBlocks } = await server.ssrLoadModule('/src/pages/dynamicScreens.ts')
  const pie = { kind: 'pie', row: 1, weight: 1, label: 'Contributions', value: 'GBP', entries: [
    { label: 'Personal', value: '25924' }, { label: 'Employer', value: '38795' }, { label: 'Tax relief', value: '6481' },
  ] }
  const key = { kind: 'panel', row: 1, weight: 1, label: 'Legend',
    value: 'Personal \u00a325,924 \u00b7 Employer \u00a338,795 \u00b7 Tax relief \u00a36,481' }
  const screen = { title: 'Contributions', locale: 'en-GB',
    composition: { blocks: [pie, key], theme: 'ocean', reveal: 'sequence' } }
  const display = piePresentation(screen)
  assert.deepEqual(display.composition.blocks, [pie])
  assert.equal(placeBlocks(display.composition)[0].width, 1700)
  assert.equal(screen.composition.blocks.length, 2)
  const labels = []
  const ctx = new Proxy({
    globalAlpha: 1, measureText: value => ({ width: value.length * 20 }),
    fillText: (value, x, y) => labels.push({ value, x, y }),
  }, { get: (target, key) => target[key] ?? (() => undefined) })
  drawBlocks(ctx, display, 4, 5)
  assert.deepEqual(labels.map(item => item.value), ['Personal', '\u00a325,924', 'Employer', '\u00a338,795', 'Tax relief', '\u00a36,481'])
  assert.equal(new Set([labels[1].x, labels[3].x, labels[5].x]).size, 1)
  for (const i of [0, 2, 4]) {
    assert.equal(labels[i].y, labels[i + 1].y)
  }
  for (const value of [key.value + ' (estimated)', key.value.replace('6,481', '6,482'), 'Figures exclude fees']) {
    const other = { ...screen, composition: { ...screen.composition, blocks: [pie, { ...key, value }] } }
    assert.equal(piePresentation(other), other)
  }
})

test('panel breakdown aligns formatted amounts in rows and leaves mixed prose alone', async () => {
  const { breakdownRows } = await server.ssrLoadModule('/src/pages/screenGraphics.ts')
  const { drawBlocks } = await server.ssrLoadModule('/src/pages/dynamicScreens.ts')
  const value = 'Contributions \u00a371,200 \u00b7 Growth \u00a323,017'
  const blocks = [{ kind: 'panel', label: 'Components', value, row: 1, weight: 1 }]
  const labels = []
  const ctx = new Proxy({
    globalAlpha: 1, measureText: text => ({ width: text.length * 20 }),
    fillText(text, x, y) {
      labels.push({ text, x, y, align: this.textAlign })
    },
  }, { get: (target, key) => target[key] ?? (() => undefined) })
  drawBlocks(ctx, { composition: { theme: 'ocean', reveal: 'sequence', blocks } }, 4, 5)
  assert.deepEqual(labels.map(item => item.text), ['Components', 'Contributions', '\u00a371,200', 'Growth', '\u00a323,017'])
  assert.equal(labels[1].y, labels[2].y)
  assert.equal(labels[3].y, labels[4].y)
  assert.ok(labels[1].y < labels[3].y)
  assert.equal(labels[2].x, labels[4].x)
  assert.equal(labels[2].align, 'right')
  assert.equal(blocks[0].value, value)
  assert.deepEqual(breakdownRows('Gross: GBP 25,000.50 | Fees: -1.5%'), [
    { label: 'Gross', value: 'GBP 25,000.50' }, { label: 'Fees', value: '-1.5%' },
  ])
  assert.equal(breakdownRows('Personal 30% \u00b7 Subject to change'), undefined)
  assert.equal(breakdownRows('Single amount 100'), undefined)
})

test('compact assumptions panel keeps each number and unit together in a two-by-two grid', async () => {
  const { drawBreakdown } = await server.ssrLoadModule('/src/pages/screenGraphics.ts')
  const { screenPalette } = await server.ssrLoadModule('/src/pages/dynamicScreens.ts')
  const colors = screenPalette({ composition: { theme: 'ocean' } })
  const parts = ['\u00a31,000 pcm', '29 years', '4% growth', '\u00a3932,000']
  const block = { label: 'Assumptions', value: parts.join(' \u00b7 ') }
  const labels = []
  const ctx = new Proxy({
    fillText(text, x, y) {
      labels.push({ text, x, y })
    },
  }, { get: (target, key) => target[key] ?? (() => undefined) })
  assert.equal(drawBreakdown(ctx, block, colors, 990, 246), true)
  assert.deepEqual(labels.map(item => item.text), ['Assumptions', ...parts])
  const [heading, a, b, c, d] = labels
  assert.ok(heading.y < a.y && a.y < c.y && c.y < 246)
  assert.ok(a.x < b.x)
  assert.equal(a.x, c.x)
  assert.equal(b.x, d.x)
  assert.equal(a.y, b.y)
  assert.equal(c.y, d.y)
  assert.equal(drawBreakdown(ctx, { ...block, value: '29 years | Subject to change' }, colors, 990, 246), false)
})

test('Studio totals count the plan once and only include current saved assets', async () => {
  const { generationTimes, elapsedLabel } = await server.ssrLoadModule('/src/pages/studioGeneration.ts')
  const scene = {
    studio: { planMs: 1200 }, speech: { generationMs: 250 }, clip: new Blob(),
    renderTime: { presenterMs: 62000, screenMs: 2000 },
  }
  const scenes = [scene, { ...scene, renderTime: { screenMs: 3000 } }]
  assert.deepEqual(generationTimes(scenes, () => true, false), {
    plan: 1200, voice: 500, presenter: 62000, screen: 5000,
  })
  assert.deepEqual(generationTimes([{ ...scene, clip: undefined }], () => true, false), {
    plan: 1200, voice: 250, presenter: undefined, screen: undefined,
  })
  assert.deepEqual(generationTimes(scenes, () => false, true), {
    plan: 1200, voice: undefined, presenter: undefined, screen: undefined,
  })
  assert.equal(elapsedLabel(), '\u2014')
  assert.equal(elapsedLabel(250), '250 ms')
  assert.equal(elapsedLabel(1200), '1.2 s')
  assert.equal(elapsedLabel(62000), '1m 02s')
})
