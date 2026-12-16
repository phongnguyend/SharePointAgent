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
      seconds, showPresenter: seconds === 48, title: 'Savings', layout: 'cards', items: [{ label: 'Balance', value: 'GBP 94,218' }],
      narration: 'Your balance', visualPrompt: 'Steady shot of the dashboard',
    })),
  }
  for (const [model, expected] of [['screens', [690, 1440]], ['wan21', [480, 480]],
    ['self-forcing', [480, 960]], ['ltx2', [720, 720]]]) {
    const scenes = storyboard(plan, model, 'voice')
    assert.deepEqual(scenes.map(scene => scene.studio.showPresenter), [false, true])
    assert.deepEqual(scenes.map(scene => scene.settings.frames), expected)
    assert.notEqual(scenes[0].id, scenes[1].id)
    assert.equal(scenes[0].studio.items[0].value, 'GBP 94,218')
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
