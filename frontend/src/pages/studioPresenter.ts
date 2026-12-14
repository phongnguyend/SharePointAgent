import type { Motion } from '../api/aiAvatarPlaygroundClient'
import type { Presenter } from './timelineJobs'

// Sample the animation on the audio clock. The lead-in and tail use a resting pose.
export function facialPose(motion: Motion, seconds: number) {
  const frame = motion.frames[Math.round(seconds * motion.fps)]
  const weight = (name: string) => Math.min(1, Math.max(0, frame?.[motion.names.indexOf(name)] ?? 0))
  const round = Math.min(1, weight('mouthFunnel') + weight('mouthPucker'))
  const smile = (weight('mouthSmileLeft') + weight('mouthSmileRight')) / 2
  const open = Math.max(0, weight('jawOpen') - weight('mouthClose'))
  return {
    gap: Math.min(48, 92 * open),
    span: 49 + 16 * smile - 32 * round,
    lift: 6 + 14 * smile - 6 * round,
    brow: 15 * weight('browInnerUp'),
  }
}

export function drawPresenter(ctx: CanvasRenderingContext2D, presenter: Presenter, motion: Motion, seconds: number) {
  const female = presenter === 'female'
  const { gap, span, lift, brow } = facialPose(motion, seconds)
  const skin = female ? '#c77a55' : '#edaa79'
  const shade = female ? '#9d503d' : '#cf7857'
  const hair = female ? '#382237' : '#292537'
  const lips = female ? '#982f49' : '#ae534a'
  function path(d: string, fill: string) {
    ctx.fillStyle = fill
    ctx.fill(new Path2D(d))
  }
  function oval(x: number, y: number, rx: number, ry: number, fill: string) {
    ctx.fillStyle = fill
    ctx.beginPath()
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2)
    ctx.fill()
  }

  ctx.save()
  ctx.translate(1540, 178)
  ctx.beginPath()
  ctx.roundRect(-270, 0, 540, 686, 36)
  ctx.clip()
  const sky = ctx.createLinearGradient(-270, 0, 270, 686)
  sky.addColorStop(0, '#cff4ff')
  sky.addColorStop(1, '#70aec9')
  ctx.fillStyle = sky
  ctx.fillRect(-270, 0, 540, 686)
  oval(0, 401, 327, 327, '#ffffff40')
  if (female) {
    path('M-176 523 Q-223 460 -180 276 C-207 -36 203 -37 178 264 Q220 497 149 537Z', hair)
  }
  // Shoulders, shirt and lapels.
  ctx.translate(0, 3 * Math.sin(seconds * 2))
  path('M-290 701 Q-278 552 -207 533 L-72 482 H72 L207 533 Q278 552 290 701Z', female ? '#006077' : '#1b3454')
  path('M-89 502 L0 708 L89 502Z', '#fbffff')
  path('M-65 388 V484 L-84 503 Q0 597 84 503 L65 484 V388Z', skin)
  path('M-65 406 H65 V466 Q4 517 -65 477Z', shade)
  for (const side of [-1, 1]) {
    ctx.save()
    ctx.scale(side, 1)
    path('M65 472 L148 511 L121 562 L162 581 L60 700 H8Z', female ? '#07889a' : '#34537a')
    ctx.restore()
  }

  ctx.translate(4 * Math.sin(seconds * 1.7), 284 + 3 * Math.sin(seconds * 3) + gap * 0.07)
  ctx.rotate(0.023 * Math.sin(seconds * 2.2))
  for (const side of [-1, 1]) {
    oval(142 * side, 8, 26, 43, skin)
    oval(149 * side, 10, 11, 23, shade)
    if (female) {
      oval(148 * side, 50, 9, 12, '#ffda87')
    }
  }
  ctx.save()
  ctx.scale(1, 1 + gap / 720)
  path(female
    ? 'M-146 -43 C-151 -237 151 -237 146 -43 L135 47 C124 120 47 170 0 170 S-124 120 -135 47Z'
    : 'M-149 -58 C-158 -242 158 -242 149 -58 L137 76 Q130 145 49 171 Q0 184 -49 171 Q-130 145 -137 76Z', skin)
  if (!female) {
    path('M-141 29 Q-92 125 -58 81 Q0 55 58 81 Q92 125 141 29 L134 91 Q112 181 0 181 Q-112 181 -134 91Z', '#61394770')
  }
  ctx.restore()
  if (female) {
    path('M-154 9 C-235 -246 27 -275 68 -210 Q203 -192 151 13 Q73 -56 50 -146 Q5 -74 -127 -73Z', hair)
    path('M-139 -110 Q-90 -205 39 -192 Q-43 -179 -139 -110', '#62394d')
  } else {
    path('M-151 4 Q-181 -64 -154 -125 Q-198 -215 -69 -204 C43 -252 117 -211 114 -162 Q190 -159 151 4 L121 -108 Q-29 -73 -118 -111Z', hair)
    path('M-121 -148 Q-48 -212 73 -183 Q8 -188 -121 -148', '#474057')
  }
  const blink = Math.min(1, Math.abs((seconds + 1.4) % 3.7 - 1.85) * 11)
  for (const side of [-1, 1]) {
    ctx.save()
    ctx.scale(side, 1)
    ctx.translate(0, -brow)
    path('M27 -46 Q62 -78 108 -49 Q65 -60 29 -34Z', hair)
    ctx.translate(0, brow)
    oval(85, 43, 34, 15, '#cc47452e')
    ctx.scale(1, Math.max(0.05, blink))
    path('M31 1 Q62 -34 99 -2 Q66 26 31 1Z', '#fffaf6')
    oval(63, -1, 14, 15, '#482c2c')
    oval(63, -1, 9, 10, '#211829')
    oval(59, -6, 4, 4, 'white')
    path('M29 3 Q58 -37 105 -8 L99 0 Q64 -27 29 3', hair)
    ctx.restore()
  }
  path('M-4 6 L-19 48 Q0 61 18 47 L-5 44Z', shade)

  ctx.translate(0, 92)
  const mouth = new Path2D(`M-${span} -${lift} Q0 4 ${span} -${lift} Q0 ${2 * gap + 4} -${span} -${lift}Z`)
  ctx.lineJoin = 'round'
  ctx.strokeStyle = lips
  ctx.lineWidth = female ? 11 : 7
  ctx.stroke(mouth)
  ctx.clip(mouth)
  ctx.fillStyle = '#451d30'
  ctx.fillRect(-70, -24, 140, 90)
  if (gap > 3) {
    oval(0, gap + 5, 30, 15, '#cf6170')
    oval(0, -5, span * 0.86, 11, '#fff7ef')
  }
  ctx.restore()
}
