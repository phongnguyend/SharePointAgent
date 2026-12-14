import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import type { Motion } from '../api/aiAvatarPlaygroundClient'

export type HumanProfile = 'female' | 'male' | 'makehuman-female' | 'makehuman-male'

// Sample by name and audio time, independent of preview refresh rate or encoding speed.
export function sampleFace(motion: Motion | undefined, seconds: number) {
  const values = new Map<string, number>()
  if (motion && seconds >= 0) {
    const tick = seconds * motion.fps
    const index = Math.floor(tick)
    const current = motion.frames[index]
    const next = motion.frames[index + 1] ?? current
    if (current) {
      motion.names.forEach((name, i) => {
        const value = THREE.MathUtils.lerp(current[i], next[i], tick - index)
        values.set(name, THREE.MathUtils.clamp(value, 0, 1))
      })
    }
  }
  // Add brief blinks for tracks that contain speech movement only.
  const blink = Math.max(0, 1 - Math.abs((seconds + 1.6) % 4.3 - 3.8) / 0.115)
  for (const side of ['Left', 'Right']) {
    const key = 'eyeBlink' + side
    values.set(key, Math.max(values.get(key) ?? 0, blink))
  }
  return values
}

// MPFB uses shared mouth controls and separate inner brows. Its jaw opens
// further than Rocketbox, and mouthClose alone cannot seal an open jaw.
export function makeHumanPose(values: Map<string, number>) {
  const get = (name: string) => values.get(name) ?? 0
  for (const name of ['mouthSmile', 'mouthFrown', 'mouthLowerDown', 'mouthUpperUp', 'mouthPress', 'mouthStretch', 'mouthDimple']) {
    values.set(name, (get(name + 'Left') + get(name + 'Right')) / 2)
  }
  for (const side of ['Left', 'Right']) {
    values.set('browInnerUp' + side, get('browInnerUp'))
    values.set('eyeWide' + side, get('eyeWide' + side) * 0.35)
  }
  const opening = Math.max(0, get('jawOpen') - get('mouthClose'))
  values.set('jawOpen', opening * 0.7)
  values.set('mouthLeft', get('mouthLeft') - get('mouthRight'))
  values.set('mouthLowerDown', get('mouthLowerDown') * 0.12)
  values.set('mouthDimple', get('mouthDimple') * 0.15)
  values.set('mouthPress', get('mouthPress') * 0.4)
  values.set('mouthFunnel', get('mouthFunnel') * 0.65)
  values.set('mouthSmile', Math.max(get('mouthSmile'), 0.2 * (1 - opening)))
  return values
}

export async function createHuman(canvas: HTMLCanvasElement, profile: HumanProfile, signal: AbortSignal) {
  const response = await fetch('/assets/presenters/' + profile + '.glb', { signal })
  if (!response.ok) {
    throw new Error('Could not load the 3D presenter.')
  }
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  const { scene: model } = await loader.parseAsync(await response.arrayBuffer(), '')
  const meshes: THREE.Mesh[] = []
  const materials = new Set<THREE.MeshStandardMaterial>()
  const skeletons = new Set<THREE.Skeleton>()
  model.traverse(object => {
    if (object instanceof THREE.Mesh) {
      meshes.push(object)
      object.frustumCulled = false
      materials.add(object.material)
    }
    if (object instanceof THREE.SkinnedMesh) {
      skeletons.add(object.skeleton)
    }
  })
  let renderer: THREE.WebGLRenderer | undefined
  function dispose(releaseContext = false) {
    renderer?.dispose()
    if (releaseContext) {
      renderer?.forceContextLoss()
    }
    for (const mesh of meshes) {
      mesh.geometry.dispose()
    }
    for (const skeleton of skeletons) {
      skeleton.dispose()
    }
    for (const material of materials) {
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) {
          value.dispose()
          value.image?.close?.()
        }
      }
      material.dispose()
    }
  }
  try {
    signal.throwIfAborted()
    const gl = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
    renderer = gl
    const scene = new THREE.Scene()
    scene.add(model)
    const camera = new THREE.PerspectiveCamera(25, 1, 0.02, 8)
    model.updateMatrixWorld(true)
    const makeHuman = profile.startsWith('makehuman-')
    const head = model.getObjectByName(makeHuman ? 'mixamorigHead' : 'Head')!
    const neutral = head.quaternion.clone()
    const eyes = makeHuman
      ? new THREE.Box3().setFromObject(model.getObjectByName('eyes-high-poly')!, true).getCenter(new THREE.Vector3())
      : model.getObjectByName('Bip01_LEye')!.getWorldPosition(new THREE.Vector3())
    const faces = meshes.filter(mesh => mesh.morphTargetDictionary?.jawOpen !== undefined)
    if (!faces.length) {
      throw new Error('Missing facial controls on the 3D presenter.')
    }
    for (const material of materials) {
      material.roughness = 0.8
      material.normalScale.setScalar(0.55)
      if (material.transparent) {
        material.alphaTest = makeHuman ? 0.04 : 0.35
        material.depthWrite = !makeHuman
        material.side = THREE.DoubleSide
      }
    }
    scene.add(new THREE.HemisphereLight(0xfff8f3, 0xc3d6f6, 1.45))
    const key = new THREE.DirectionalLight(0xfff1df, 2.05)
    key.position.set(-3, 4, 5)
    const rim = new THREE.DirectionalLight(0xd5e9ff, 2.4)
    rim.position.set(3, 3, -3)
    scene.add(key, rim)

    function resize(width: number, height: number) {
      gl.setSize(width, height, false)
      camera.aspect = width / height
      camera.position.set(0, eyes.y - 0.045, eyes.z + Math.max(0.95, 0.68 / camera.aspect))
      camera.updateProjectionMatrix()
    }
    resize(canvas.width, canvas.height)
    function render(motion: Motion | undefined, seconds: number) {
      const values = sampleFace(motion, seconds)
      if (makeHuman) {
        makeHumanPose(values)
      } else {
        const smile = 0.13 * (1 - (values.get('jawOpen') ?? 0))
        for (const name of ['mouthSmileLeft', 'mouthSmileRight']) {
          values.set(name, Math.max(smile, values.get(name) ?? 0))
        }
      }
      for (const mesh of faces) {
        const influences = mesh.morphTargetInfluences!
        influences.fill(0)
        for (const [name, weight] of values) {
          const index = mesh.morphTargetDictionary![name]
          if (index !== undefined) {
            influences[index] = weight
          }
        }
      }
      // Mixamo uses Y up and X across the face. Rocketbox uses X up and Z across.
      head.quaternion.copy(neutral)
      const turn = 0.04 * Math.sin(1.55 * seconds)
      const tilt = 0.014 * Math.sin(0.9 * seconds)
      const nod = 0.012 * Math.sin(2.4 * seconds) + 0.025 * (values.get('jawOpen') ?? 0)
      head.rotateX(makeHuman ? nod : turn)
      head.rotateY(makeHuman ? turn : tilt)
      head.rotateZ(makeHuman ? tilt : nod)
      gl.render(scene, camera)
      return canvas
    }
    return { render, resize, dispose }
  } catch (error) {
    dispose()
    throw error
  }
}
