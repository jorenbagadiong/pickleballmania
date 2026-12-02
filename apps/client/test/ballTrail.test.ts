/**
 * The ball's energy trail (Tezuka Phase D3, src/ball/trail): that it is made of where the
 * ball was drawn and nothing else, bends only when the flight bends, has the length and
 * speed asked for, forgets the flight at every reset, jump and rally end, never shows the
 * TEZUKA ZONE where the server did not pull, stays off the ball, and that its GPU
 * resources are fixed in size and freed.
 */
import { PerspectiveCamera, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import {
  END_FADE_SECONDS,
  FLOW_RATE,
  MASK_INNER,
  MASK_OUTER,
  MAX_TRAIL_POINTS,
  MAX_TRAIL_SECONDS,
  TRAIL_CAPACITY,
  TRAIL_TIERS,
  type TrailBall,
  TrailHistory,
  TrailState,
  advancePhase,
  ballMask,
  clampLength,
  clampSpeed,
  screenRadius,
  trailConfig,
  trailSeconds,
  zoneOnBall,
} from '../src/ball/trail/ballTrailFx'
import { createTrailResources } from '../src/ball/trail/trailResources'

type Path = (t: number) => [number, number, number]
/** A straight flight at 15 m/s, rising. */
const straight: Path = (t) => [2 + 9 * t, 1 + 3 * t, -4 + 11 * t]
/** A flight bending to one side: a circle of 5 m radius on the ground, at 15 m/s. */
const bend =
  (side: 1 | -1): Path =>
  (t) => {
    const a = (15 / 5) * t
    return [side * (5 - 5 * Math.cos(a)), 1, 5 * Math.sin(a)]
  }

/**
 * Flies `path` through a TrailState from 0 to `until` s at `fps`, as frames are drawn
 * (whole frames: the last one is at `until` when it is a whole number of frames).
 */
function fly(
  path: Path,
  fps: number,
  until: number,
  o: Partial<TrailBall> = {},
  s = new TrailState(),
) {
  const dt = 1 / fps
  for (let i = 0; i <= Math.round(until * fps); i++) {
    const t = i / fps
    const [x, y, z] = path(t)
    s.step({ x, y, z, free: true, rally: true, zone: 0, ...o }, t, dt)
  }
  return s
}

function points(s: TrailState, length = 1, m = MAX_TRAIL_POINTS) {
  const pos = new Float32Array(m * 3)
  const zone = new Float32Array(m)
  const span = s.history.resample(trailSeconds(length), m, pos, zone)
  const out: [number, number, number][] = []
  for (let i = 0; i < (span > 0 ? m : 0); i++)
    out.push([pos[i * 3]!, pos[i * 3 + 1]!, pos[i * 3 + 2]!])
  return { span, out, zone: Array.from(zone) }
}

/** Distance from p to the segment a-b. */
function toSegment(p: number[], a: number[], b: number[]): number {
  const ab = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!]
  const ap = [p[0]! - a[0]!, p[1]! - a[1]!, p[2]! - a[2]!]
  const l2 = ab[0]! ** 2 + ab[1]! ** 2 + ab[2]! ** 2
  const k =
    l2 > 0
      ? Math.min(1, Math.max(0, (ap[0]! * ab[0]! + ap[1]! * ab[1]! + ap[2]! * ab[2]!) / l2))
      : 0
  return Math.hypot(ap[0]! - k * ab[0]!, ap[1]! - k * ab[1]!, ap[2]! - k * ab[2]!)
}

/** The farthest any point is from the straight line through the first and the last (m). */
function bulge(pts: [number, number, number][]): { most: number; side: number } {
  const a = pts[0]!
  const b = pts[pts.length - 1]!
  let most = 0
  let side = 0
  for (const p of pts) {
    const d = toSegment(p, a, b)
    if (d > most) {
      most = d
      // Which side of the chord on the ground (the sign of the 2D cross product).
      side = Math.sign((b[0] - a[0]) * (p[2] - a[2]) - (b[2] - a[2]) * (p[0] - a[0]))
    }
  }
  return { most, side }
}

describe('the trail is where the ball was drawn', () => {
  it('starts exactly at the ball as drawn this frame', () => {
    const s = fly(bend(1), 60, 0.6)
    const { out } = points(s)
    expect(out[0]).toEqual(bend(1)(0.6).map((v) => Math.fround(v)))
  })

  it('every point lies on the path the ball was drawn along (no prediction, no smoothing)', () => {
    const drawn: number[][] = []
    const s = new TrailState()
    for (let t = 0; t <= 0.8; t += 1 / 60) {
      const p = bend(-1)(t)
      drawn.push(p)
      s.step({ x: p[0], y: p[1], z: p[2], free: true, rally: true, zone: 0 }, t, 1 / 60)
    }
    const { out } = points(s)
    for (const p of out) {
      const near = Math.min(...drawn.slice(1).map((b, i) => toSegment(p, drawn[i]!, b)))
      expect(near).toBeLessThan(1e-5)
    }
    // And never ahead of the ball: nothing beyond the newest drawn position.
    const head = drawn[drawn.length - 1]!
    for (const p of out.slice(1))
      expect(Math.hypot(p[0] - head[0]!, p[1] - head[1]!, p[2] - head[2]!)).toBeGreaterThan(0)
  })

  it('a second position in the same frame replaces the first', () => {
    const h = new TrailHistory()
    h.push(0, 0, 0, 1, 0)
    h.push(1, 1, 1, 1, 0)
    expect(h.size).toBe(1)
    expect([h.get(0, 0), h.get(0, 3)]).toEqual([1, 1])
  })

  it('the memory is bounded: older samples are overwritten, never added to', () => {
    const s = fly(straight, 240, 40)
    expect(s.history.size).toBe(TRAIL_CAPACITY)
    // Enough for the longest trail even at 240 frames a second.
    expect(TRAIL_CAPACITY / 240).toBeGreaterThan(MAX_TRAIL_SECONDS)
    expect(points(s).span).toBeCloseTo(MAX_TRAIL_SECONDS, 6)
  })

  it('the same trail at 30, 60 and 144 frames a second (within a centimetre)', () => {
    // 1 s is a whole number of frames at each rate, so the ball is in the same place.
    const ref = points(fly(bend(1), 144, 1)).out
    for (const fps of [30, 60]) {
      const got = points(fly(bend(1), fps, 1)).out
      got.forEach((p, i) =>
        expect(Math.hypot(p[0] - ref[i]![0], p[1] - ref[i]![1], p[2] - ref[i]![2])).toBeLessThan(
          0.01,
        ),
      )
    }
  })
})

describe('the trail bends only where the flight bends', () => {
  it('a straight flight leaves a straight trail', () => {
    for (const fps of [30, 60, 144])
      expect(bulge(points(fly(straight, fps, 0.6)).out).most).toBeLessThan(1e-5)
  })

  it('a curved flight leaves a trail curved the same way', () => {
    for (const side of [1, -1] as const) {
      const pts = points(fly(bend(side), 60, 0.6)).out
      const b = bulge(pts)
      // A 5 m circle over the 5.4 m flown in 0.36 s: sagitta of about 0.7 m.
      expect(b.most).toBeGreaterThan(0.5)
      const ref = bulge(
        Array.from({ length: 40 }, (_, k) => bend(side)(0.6 - (0.36 * k) / 39)),
      ).side
      expect(b.side).toBe(ref)
      expect(b.side).not.toBe(0)
    }
    // The two ways round bend opposite ways.
    expect(bulge(points(fly(bend(1), 60, 0.6)).out).side).toBe(
      -bulge(points(fly(bend(-1), 60, 0.6)).out).side,
    )
  })
})

describe('length and speed (viewer controls)', () => {
  it('length sets how far back the trail reaches: 10% to 100% of 0.36 s', () => {
    const s = fly(straight, 60, 1)
    for (const [length, seconds] of [
      [1, 0.36],
      [0.5, 0.18],
      [0.1, 0.036],
      [0.02, 0.036],
      [3, 0.36],
    ] as const) {
      const { span, out } = points(s, length)
      expect(span, `length ${length}`).toBeCloseTo(seconds, 6)
      // At a steady 15 m/s (straight flight: |v| = sqrt(9² + 3² + 11²)), as long in metres.
      const metres = Math.hypot(
        ...(out[0]!.map((v, i) => v - out[out.length - 1]![i]!) as [number, number, number]),
      )
      expect(metres).toBeCloseTo(seconds * Math.hypot(9, 3, 11), 3)
    }
  })

  it('a flight shorter than the length shows only what there is', () => {
    const { span } = points(fly(straight, 60, 0.1))
    expect(span).toBeCloseTo(0.1, 6)
  })

  it('speed sets how fast the energy segments travel: 0.5× to 2×', () => {
    const after = (speed: number) => {
      let p = 0
      for (let i = 0; i < 60; i++) p = advancePhase(p, 1 / 60, speed, true)
      return p
    }
    expect(after(1)).toBeCloseTo(FLOW_RATE, 6)
    expect(after(2)).toBeCloseTo(2 * FLOW_RATE, 6)
    expect(after(0.5)).toBeCloseTo(0.5 * FLOW_RATE, 6)
    expect(after(5)).toBeCloseTo(2 * FLOW_RATE, 6)
    expect(after(0.1)).toBeCloseTo(0.5 * FLOW_RATE, 6)
    // Still (reduced motion, lowest step) or paused: they stay put.
    expect(advancePhase(0.3, 1, 2, false)).toBe(0.3)
    expect(advancePhase(0.3, 0, 2, true)).toBe(0.3)
  })

  it('out-of-range or broken values fall back into range', () => {
    expect([clampLength(NaN), clampSpeed(Infinity), clampSpeed(-1)]).toEqual([1, 1, 0.5])
  })
})

describe('the trail forgets the flight at every discontinuity', () => {
  const ballAt = (x: number, o: Partial<TrailBall> = {}): TrailBall => ({
    x,
    y: 1,
    z: 0,
    free: true,
    rally: true,
    zone: 0,
    ...o,
  })

  it('held for a serve, or hidden: gone at once', () => {
    for (const o of [{ free: false }, null]) {
      const s = fly(straight, 60, 0.5)
      expect(s.history.size).toBeGreaterThan(10)
      s.step(o === null ? null : ballAt(0, o), 0.6, 1 / 60)
      expect([s.history.size, s.level, s.last]).toEqual([0, 0, 'reset'])
    }
  })

  it('a reset (a jump no shot makes in a frame): gone, and it starts again from the new spot', () => {
    const s = fly(straight, 60, 0.5)
    const [x] = straight(0.5)
    s.step(ballAt(x + 4), 0.52, 1 / 60)
    expect([s.history.size, s.last]).toEqual([1, 'jump'])
    s.step(ballAt(x + 4.2), 0.54, 1 / 60)
    const { out } = points(s)
    for (const p of out) expect(p[0]).toBeGreaterThanOrEqual(x + 4 - 1e-5)
  })

  it('a long frame is not mistaken for a reset', () => {
    const s = fly(straight, 60, 0.5)
    const [x, y, z] = straight(0.6)
    s.step({ x, y, z, free: true, rally: true, zone: 0 }, 0.6, 0.1)
    expect(s.last).toBe('none')
  })

  it('the rally ends: nothing new is added, it fades, then it is forgotten', () => {
    for (const fps of [30, 60, 144]) {
      // The ball flies on after the rally (out, into the net...): fast enough to cover
      // more than a reset's distance during the fade, which must not cut it short.
      const s = fly(straight, fps, 0.5)
      const kept = s.history.size
      let gone = -1
      for (let i = 1; i <= fps; i++) {
        const t = 0.5 + i / fps
        const [x, y, z] = straight(t)
        s.step({ x, y, z, free: true, rally: false, zone: 0 }, t, 1 / fps)
        if (s.history.size > 0) expect(s.history.size).toBe(kept)
        if (gone < 0 && s.history.size === 0) {
          gone = t - 0.5
          expect(s.last, `${fps} fps`).toBe('ended')
        }
      }
      expect(gone).toBeGreaterThan(END_FADE_SECONDS - 1.01 / fps)
      expect(gone).toBeLessThan(END_FADE_SECONDS + 1.01 / fps)
    }
  })

  it('the next serve starts a new trail: nothing of the last point is kept', () => {
    const s = fly(straight, 60, 0.5)
    s.step(ballAt(0, { free: false }), 0.6, 1 / 60) // held by the server
    const serve: Path = (t) => [-3 + 6 * t, 1.2, 6 - 12 * t]
    fly((t) => serve(t - 1), 60, 1.3, {}, s)
    for (const p of points(s).out) expect(p[0]).toBeLessThan(-3 + 6 * 0.31)
  })
})

describe('the TEZUKA ZONE shows on the trail only where the server pulled', () => {
  it('no pull, or nobody named: none, whatever the curve', () => {
    expect(zoneOnBall({ steerX: 0, steerZ: 0, steerTarget: '' })).toBe(0)
    expect(zoneOnBall({ steerX: 8, steerZ: 0, steerTarget: '' })).toBe(0)
    expect(zoneOnBall({ steerX: 0, steerZ: 0, steerTarget: 'a' })).toBe(0)
    expect(zoneOnBall(null)).toBe(0)
  })

  it('a pull for someone: 0.55 to 1, stronger for a stronger pull', () => {
    const weak = zoneOnBall({ steerX: 1, steerZ: 0, steerTarget: 'a' })
    const full = zoneOnBall({ steerX: 12, steerZ: 0, steerTarget: 'a' })
    expect(weak).toBeGreaterThanOrEqual(0.55)
    expect(full).toBe(1)
    expect(full).toBeGreaterThan(weak)
  })

  it('each point keeps the pull of the moment the ball was there', () => {
    // Pulled from 0.3 s to 0.45 s only.
    const s = new TrailState()
    for (let t = 0; t <= 0.6 + 1e-9; t += 1 / 60) {
      const [x, y, z] = straight(t)
      s.step({ x, y, z, free: true, rally: true, zone: t >= 0.3 && t < 0.45 ? 1 : 0 }, t, 1 / 60)
    }
    const { zone } = points(s)
    // Point k was drawn at 0.6 - 0.36 k / 39 s.
    zone.forEach((z, k) => {
      const t = 0.6 - (0.36 * k) / 39
      if (t < 0.3 - 1 / 60 || t > 0.45 + 1 / 60) expect(z, `point ${k} at ${t}`).toBe(0)
      if (t > 0.3 + 1 / 60 && t < 0.45 - 1 / 60) expect(z, `point ${k} at ${t}`).toBe(1)
    })
  })
})

describe('the trail never covers the ball', () => {
  it('nothing over the ball and its rim; all of it a little way off', () => {
    for (const r of [3, 15, 80]) {
      for (let d = 0; d <= r * MASK_INNER; d += r / 20) expect(ballMask(d, r)).toBe(0)
      expect(ballMask(r * MASK_OUTER, r)).toBe(1)
      let last = 0
      for (let d = r; d <= r * 2; d += r / 50) {
        expect(ballMask(d, r)).toBeGreaterThanOrEqual(last)
        last = ballMask(d, r)
      }
    }
    expect(MASK_INNER).toBeGreaterThan(1)
    // A ball behind the camera (no disc) masks nothing.
    expect(ballMask(0, 0)).toBe(1)
  })

  it("the ball's disc on screen is where the camera draws it", () => {
    const cam = new PerspectiveCamera(50, 16 / 9, 0.1, 100)
    cam.position.set(0, 6, 14)
    cam.lookAt(0, 0, 0)
    cam.updateMatrixWorld()
    const height = 720
    const centre = new Vector3(1.5, 1, 2)
    const depth = -centre.clone().applyMatrix4(cam.matrixWorldInverse).z
    const r = screenRadius(0.063, depth, 50, height)
    // The ball's rim, seen across the view: one radius sideways from the centre.
    const right = new Vector3(1, 0, 0).applyQuaternion(cam.quaternion)
    const a = centre.clone().project(cam)
    const b = centre.clone().addScaledVector(right, 0.063).project(cam)
    const px = Math.hypot(((b.x - a.x) * height * cam.aspect) / 2, ((b.y - a.y) * height) / 2)
    expect(r).toBeCloseTo(px, 1)
    expect(screenRadius(0.063, -1, 50, height)).toBe(0)
  })
})

describe('quality and reduced motion', () => {
  it('less detail at each step, within the buffers made once', () => {
    const [h, m, l] = (['high', 'medium', 'low'] as const).map((t) => TRAIL_TIERS[t])
    expect(h!.points).toBe(MAX_TRAIL_POINTS)
    expect(h!.points).toBeGreaterThan(m!.points)
    expect(m!.points).toBeGreaterThan(l!.points)
    expect([h!.glow, h!.segments, m!.glow, m!.segments, l!.glow, l!.segments]).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
    ])
  })

  it('reduced motion: nothing travels along the trail at any step; the trail itself stays', () => {
    for (const t of ['high', 'medium', 'low'] as const) {
      const c = trailConfig(t, true)
      expect(c.flow).toBe(false)
      expect(c.points).toBe(TRAIL_TIERS[t].points)
    }
    expect(trailConfig('high', false).flow).toBe(true)
  })
})

describe('GPU resources', () => {
  it('fixed buffers written in place; one indexed draw of exactly the points given', () => {
    const r = createTrailResources(trailConfig('high', false))
    const g = r.geometry
    const arrays = Object.fromEntries(Object.entries(g.attributes).map(([k, a]) => [k, a.array]))
    expect(Object.keys(arrays).sort()).toEqual(['aDir', 'aSide', 'aU', 'aZone', 'position'])
    expect(g.attributes.position!.count).toBe(MAX_TRAIL_POINTS * 2)
    for (const k of [40, 16, 28, 2]) {
      for (let i = 0; i < k; i++) r.points.set([i * 0.1, 1, 0], i * 3)
      r.commit(k)
      expect(g.drawRange.count, `${k} points`).toBe((k - 1) * 6)
      // Both edges of each point sit on it; the shader widens them.
      expect(Array.from(g.attributes.position!.array.slice(0, 6))).toEqual([0, 1, 0, 0, 1, 0])
      expect(g.attributes.aU!.getX((k - 1) * 2)).toBe(1)
    }
    for (const [k, a] of Object.entries(g.attributes)) expect(a.array, k).toBe(arrays[k])
    r.commit(1)
    expect(g.drawRange.count).toBe(0)
    r.dispose()
  })

  it('the shader is rebuilt only when its variant changes', () => {
    const r = createTrailResources(trailConfig('high', false))
    const v = r.material.version
    r.configure(trailConfig('high', true)) // flow is not a shader variant
    expect(r.material.version).toBe(v)
    r.configure(trailConfig('low', false))
    expect(r.material.version).toBe(v + 1)
    expect(r.material.defines).toEqual({ GLOW: 0, SEGMENTS: 0 })
    r.dispose()
  })

  it('per-frame updates write uniforms in place', () => {
    const r = createTrailResources(trailConfig('high', false))
    const u = r.material.uniforms
    const ball = u.uBallPx!.value
    r.set(1, 0.4, 0.5, 0, 1)
    r.mask(100, 200, 12, 0.001)
    expect([u.uLevel!.value, u.uPhase!.value, u.uFire!.value, u.uBallRpx!.value]).toEqual([
      1, 0.4, 1, 12,
    ])
    expect(u.uBallPx!.value).toBe(ball)
    r.dispose()
  })

  it('dispose frees the geometry and the material', () => {
    const r = createTrailResources(trailConfig('medium', false))
    const freed: string[] = []
    r.geometry.addEventListener('dispose', () => freed.push('geometry'))
    r.material.addEventListener('dispose', () => freed.push('material'))
    r.dispose()
    expect(freed.sort()).toEqual(['geometry', 'material'])
  })
})
