import * as THREE from 'three'
import type { Motion } from '../api/aiAvatarPlaygroundClient'

// Original lightweight presenter. Exports keep every channel for full-size ARKit rigs.
export function mountRig(canvas: HTMLCanvasElement, motion: Motion | undefined, clock: () => number) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(33, 1, 0.1, 50)
  const resize = new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = canvas
    camera.aspect = Math.max(0.1, width / Math.max(1, height))
    camera.position.set(0, 0, Math.max(6.1, 5.6 / camera.aspect))
    camera.updateProjectionMatrix()
    renderer.setSize(width, height, false)
  })
  resize.observe(canvas)
  const head = new THREE.Group()
  head.position.y = 0.26
  scene.add(head)
  scene.add(new THREE.HemisphereLight(0xe9f8ff, 0x6276a1, 1.65))
  const key = new THREE.DirectionalLight(0xfff6e6, 2.5)
  key.position.set(-4, 5, 3)
  const rim = new THREE.DirectionalLight(0x62eaff, 4)
  rim.position.set(3, 2, -2)
  scene.add(key, rim)
  const shell = new THREE.MeshStandardMaterial({ color: 0xe2edf5, roughness: 0.32, metalness: 0.24 })
  const dark = new THREE.MeshStandardMaterial({ color: 0x101e32, roughness: 0.42 })
  const trim = new THREE.MeshStandardMaterial({ color: 0x16758c, metalness: 0.35 })
  const light = new THREE.MeshBasicMaterial({ color: 0x6efaf1 })
  const mouthColor = new THREE.MeshBasicMaterial({ color: 0x071020 })
  const sphere = new THREE.SphereGeometry(1, 48, 32)
  function oval(material: THREE.Material, x: number, y: number, z: number, w: number, h: number, d: number, parent: THREE.Object3D = head) {
    const mesh = new THREE.Mesh(sphere, material)
    mesh.position.set(x, y, z)
    mesh.scale.set(w, h, d)
    parent.add(mesh)
    return mesh
  }
  oval(shell, 0, -1.93, 0, 1.65, 0.94, 0.86, scene)
  oval(trim, 0, -1.06, 0, 0.78, 0.24, 0.68, scene)
  oval(dark, 0, -0.91, 0, 0.51, 0.52, 0.48, scene)
  oval(shell, 0, 0, 0, 1.18, 1.17, 1.02)
  oval(dark, 0, 0.08, 0.48, 1.09, 0.86, 0.7)
  const eyes = [-1, 1].map(side => {
    oval(trim, 1.12 * side, 0, 0, 0.22, 0.44, 0.44)
    oval(shell, 1.24 * side, 0, 0, 0.15, 0.32, 0.32)
    oval(light, 1.28 * side, 0, 0.22, 0.07, 0.16, 0.065)
    const eye = oval(light, 0.42 * side, 0.14, 1.121, 0.105, 0.16, 0.047)
    eye.rotation.y = side * 0.3
    const brow = oval(light, side * 0.4, 0.46, 1.056, 0.165, 0.025, 0.033)
    brow.rotation.y = side * 0.28
    return { eye, brow, side, suffix: side > 0 ? 'Left' : 'Right' }
  })
  const mouth = oval(light, 0, -0.282, 1.11, 0.24, 0.05, 0.054)
  const inside = oval(mouthColor, 0, -0.282, 1.145, 0.2, 0.01, 0.04)
  const channels = new Map(motion?.names.map((name, index) => [name, index]))
  let frame = 0
  function draw(ms: number) {
    const tick = clock() * (motion?.fps ?? 30)
    const i = Math.floor(tick)
    const current = motion?.frames[i]
    const next = motion?.frames[i + 1] ?? current
    function value(name: string) {
      const k = channels.get(name)
      return k === undefined || !current || !next ? 0 : THREE.MathUtils.lerp(current[k], next[k], tick - i)
    }
    const jaw = Math.max(0, value('jawOpen') - 0.8 * value('mouthClose'))
    const smile = value('mouthSmileLeft') + value('mouthSmileRight')
    const width = 0.24 + smile * 0.12 - 0.14 * value('mouthPucker') + 0.05 * value('mouthStretchLeft')
    const height = Math.min(0.23, 0.034 + jaw * 0.38 + 0.09 * value('mouthFunnel'))
    mouth.scale.set(width, height, 0.058)
    inside.scale.set(Math.max(0.01, width - 0.031), Math.max(0.001, height - 0.031), 0.044)
    inside.visible = height > 0.047
    mouth.position.y = inside.position.y = -0.28 - jaw * 0.12 + smile * 0.04
    mouth.position.x = inside.position.x = 0.08 * (value('mouthLeft') - value('mouthRight'))
    head.rotation.y = 0.09 * Math.sin(ms * 0.00083)
    head.rotation.x = 0.025 * Math.cos(ms * 0.0012) + jaw * 0.05
    const blink = Math.max(0, 1 - Math.abs(ms % 4300 - 4000) / 110)
    for (const { eye, brow, side, suffix } of eyes) {
      eye.scale.y = Math.max(0.017, 0.16 * (1 - Math.max(blink, value('eyeBlink' + suffix))) + value('eyeWide' + suffix) * 0.09)
      eye.position.y = 0.14 + (value('eyeLookUp' + suffix) - value('eyeLookDown' + suffix)) * 0.07
      brow.position.y = 0.46 + 0.09 * (value('browOuterUp' + suffix) - value('browDown' + suffix))
      brow.rotation.z = side * (-0.08 + value('browDown' + suffix) * 0.4)
    }
    renderer.render(scene, camera)
    frame = requestAnimationFrame(draw)
  }
  frame = requestAnimationFrame(draw)
  return () => {
    cancelAnimationFrame(frame)
    resize.disconnect()
    sphere.dispose()
    for (const material of [shell, dark, trim, light, mouthColor]) {
      material.dispose()
    }
    renderer.dispose()
  }
}
