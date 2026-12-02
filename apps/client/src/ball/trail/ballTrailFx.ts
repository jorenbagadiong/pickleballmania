/**
 * The ball's energy trail (Tezuka Phase D3), as logic: where the drawn ball has been, how
 * much of that is drawn, when it is forgotten, and how much detail it gets. Purely
 * visual: it records the ball exactly as it is drawn, frame by frame, and never predicts,
 * reconstructs or changes the flight.
 */
import { BALL_RADIUS } from '@pickleball/shared'
import { ballJumped, pullLevel } from '../../players/zone/zoneFx'

/** The ball as drawn (Ball.tsx draws it a bit larger than a real ball). */
export const BALL_VISUAL_RADIUS = BALL_RADIUS * 1.7

/** How far back the trail reaches at 100% length (s of flight). */
export const MAX_TRAIL_SECONDS = 0.36
/** The viewer's length (fraction of the above) and speed (of the energy segments) limits. */
export const LENGTH_RANGE = [0.1, 1] as const
export const SPEED_RANGE = [0.5, 2] as const
/** Energy segments travel along the trail this many times per second at 1× speed. */
export const FLOW_RATE = 2.2
/** After a rally ends, the trail fades over this long (s), then is forgotten. */
export const END_FADE_SECONDS = 0.15
/**
 * Samples kept: enough for the longest trail at 240 frames a second. Older samples are
 * overwritten, so the memory never grows.
 */
export const TRAIL_CAPACITY = 128
/** Points drawn along the trail at the highest detail. */
export const MAX_TRAIL_POINTS = 40

const STRIDE = 5 // x, y, z, t, zone

/**
 * The drawn ball's last positions, newest first, with the time each was drawn and how
 * strongly the server's TEZUKA ZONE pull was on it then (0: none). A fixed ring: pushing
 * never allocates.
 */
export class TrailHistory {
  private readonly buf = new Float64Array(TRAIL_CAPACITY * STRIDE)
  private head = -1
  private n = 0

  get size(): number {
    return this.n
  }

  clear(): void {
    this.head = -1
    this.n = 0
  }

  /** A new drawn position. A second one at the same time replaces the first. */
  push(x: number, y: number, z: number, t: number, zone: number): void {
    if (this.n > 0 && t <= this.buf[this.head * STRIDE + 3]!) {
      this.write(this.head, x, y, z, this.buf[this.head * STRIDE + 3]!, zone)
      return
    }
    this.head = (this.head + 1) % TRAIL_CAPACITY
    this.n = Math.min(this.n + 1, TRAIL_CAPACITY)
    this.write(this.head, x, y, z, t, zone)
  }

  private write(i: number, x: number, y: number, z: number, t: number, zone: number): void {
    const o = i * STRIDE
    this.buf[o] = x
    this.buf[o + 1] = y
    this.buf[o + 2] = z
    this.buf[o + 3] = t
    this.buf[o + 4] = zone
  }

  /** Field `f` (0 x, 1 y, 2 z, 3 t, 4 zone) of the sample `back` steps before the newest. */
  get(back: number, f: number): number {
    const i = (this.head - back + TRAIL_CAPACITY * 2) % TRAIL_CAPACITY
    return this.buf[i * STRIDE + f]!
  }

  /**
   * `m` points evenly spaced in time, from the newest sample (point 0) back `duration`
   * seconds, or to the oldest sample when the history is shorter. Positions go to `pos`
   * (x, y, z per point) and the pull to `zone`. Between two samples the ball is taken to
   * have moved in a straight line: every point lies on the path the ball was drawn along.
   * Returns the time the points span (0: nothing to draw).
   */
  resample(duration: number, m: number, pos: Float32Array, zone: Float32Array): number {
    if (this.n < 2 || m < 2) return 0
    const newest = this.get(0, 3)
    const span = Math.min(duration, newest - this.get(this.n - 1, 3))
    if (!(span > 0)) return 0
    let back = 0
    for (let k = 0; k < m; k++) {
      const t = newest - (span * k) / (m - 1)
      // Walk back to the two samples around t (time only goes back as k grows).
      while (back < this.n - 2 && this.get(back + 1, 3) > t) back++
      const t0 = this.get(back + 1, 3)
      const t1 = this.get(back, 3)
      const a = t1 > t0 ? Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) : 1
      for (let f = 0; f < 3; f++) pos[k * 3 + f] = lerp(this.get(back + 1, f), this.get(back, f), a)
      zone[k] = lerp(this.get(back + 1, 4), this.get(back, 4), a)
    }
    return span
  }

  /** How fast the drawn ball has been moving over about the last `window` s (m/s). */
  speed(window = 0.05): number {
    if (this.n < 2) return 0
    const t0 = this.get(0, 3)
    let i = 1
    while (i < this.n - 1 && t0 - this.get(i, 3) < window) i++
    const dt = t0 - this.get(i, 3)
    if (!(dt > 0)) return 0
    const d = Math.hypot(
      this.get(0, 0) - this.get(i, 0),
      this.get(0, 1) - this.get(i, 1),
      this.get(0, 2) - this.get(i, 2),
    )
    return d / dt
  }
}

function lerp(a: number, b: number, k: number): number {
  return a + (b - a) * k
}

/** The ball as the trail sees it this frame. */
export interface TrailBall {
  /** Where it is drawn this frame (world m). */
  x: number
  y: number
  z: number
  /** In play: neither held for a serve nor hidden. */
  free: boolean
  /** A rally is on (the trail ends with it). */
  rally: boolean
  /** 0..1: how strongly the server's TEZUKA ZONE pull is on the drawn ball (0: none). */
  zone: number
}

/** What happened to the trail this frame (for the debug hook). */
export type TrailEvent = 'none' | 'reset' | 'jump' | 'ended'

/**
 * The trail's memory and fade. Each frame: forget everything when the ball is not in play
 * (held for a serve, hidden, gone) or was teleported; fade out and then forget when the
 * rally ends; otherwise remember where the ball is drawn now.
 */
export class TrailState {
  readonly history = new TrailHistory()
  /** 0..1: how strongly the trail shows (it fades only when a rally ends). */
  level = 0
  last: TrailEvent = 'none'
  /** How many times the trail was forgotten (resets, jumps and ended rallies). */
  clears = 0
  /** Where the ball was drawn last frame (a reset is a jump from there). */
  private seen = false
  private lx = 0
  private ly = 0
  private lz = 0

  step(ball: TrailBall | null, t: number, dt: number): TrailState {
    const h = this.history
    this.last = 'none'
    if (!ball || !ball.free) {
      if (h.size > 0) this.forget('reset')
      this.level = 0
      this.seen = false
      return this
    }
    // Against last frame, not the last point kept: after a rally the ball flies on.
    const moved = Math.hypot(ball.x - this.lx, ball.y - this.ly, ball.z - this.lz)
    const jumped = this.seen && ballJumped(moved, dt)
    this.seen = true
    this.lx = ball.x
    this.ly = ball.y
    this.lz = ball.z
    if (jumped && h.size > 0) this.forget('jump')
    if (!ball.rally) {
      // The rally is over: the flight so far fades, and nothing new is added to it.
      if (h.size === 0) {
        this.level = 0
        return this
      }
      this.level = Math.max(0, this.level - (dt > 0 ? dt : 0) / END_FADE_SECONDS)
      if (this.level === 0) this.forget('ended')
      return this
    }
    h.push(ball.x, ball.y, ball.z, t, ball.zone)
    this.level = 1
    return this
  }

  private forget(why: TrailEvent): void {
    this.history.clear()
    this.last = why
    this.clears += 1
  }
}

export type TrailTier = 'high' | 'medium' | 'low'

export interface TrailConfig {
  /** Points along the trail (its smoothness). */
  points: number
  /** The wide soft glow around the core (off: a narrower, plainer ribbon). */
  glow: boolean
  /** Faint energy segments along the trail. */
  segments: boolean
  /** The segments travel along the trail (off: they stay put, relative to the ball). */
  flow: boolean
}

export const TRAIL_TIERS: Record<TrailTier, TrailConfig> = {
  high: { points: MAX_TRAIL_POINTS, glow: true, segments: true, flow: true },
  medium: { points: 28, glow: true, segments: true, flow: true },
  low: { points: 16, glow: false, segments: false, flow: false },
}

/** With reduced motion asked for, nothing travels along the trail. */
export function trailConfig(tier: TrailTier, reducedMotion: boolean): TrailConfig {
  const c = TRAIL_TIERS[tier]
  return reducedMotion ? { ...c, flow: false } : c
}

/** The viewer's length and speed, kept within their ranges. */
export function clampLength(x: number): number {
  return Math.min(LENGTH_RANGE[1], Math.max(LENGTH_RANGE[0], Number.isFinite(x) ? x : 1))
}
export function clampSpeed(x: number): number {
  return Math.min(SPEED_RANGE[1], Math.max(SPEED_RANGE[0], Number.isFinite(x) ? x : 1))
}

/**
 * Where the energy segments are after `dt` more seconds (cycles): they travel at `speed`
 * × FLOW_RATE, and not at all when the trail is still (reduced motion, lowest step).
 */
export function advancePhase(phase: number, dt: number, speed: number, flow: boolean): number {
  if (!flow || !(dt > 0)) return phase
  return (phase + dt * FLOW_RATE * clampSpeed(speed)) % 1000
}

/** How far back the trail reaches at this length (s). */
export function trailSeconds(length: number): number {
  return MAX_TRAIL_SECONDS * clampLength(length)
}

/**
 * How much of the trail shows at a pixel `d` px from the ball's centre on screen, the ball
 * being `r` px in radius there: none over the ball and its rim, all of it a little beyond.
 * The shader does the same (keep the two in step).
 */
export const MASK_INNER = 1.15
export const MASK_OUTER = 1.7
export function ballMask(d: number, r: number): number {
  if (!(r > 0)) return 1
  const a = r * MASK_INNER
  const b = r * MASK_OUTER
  const k = Math.min(1, Math.max(0, (d - a) / (b - a)))
  return k * k * (3 - 2 * k)
}

/** The ball's radius on screen (px): `r` m at `depth` m in front of a camera of `fovDeg`. */
export function screenRadius(r: number, depth: number, fovDeg: number, heightPx: number): number {
  if (!(depth > 0)) return 0
  return (r * heightPx) / (2 * Math.tan((fovDeg * Math.PI) / 360) * depth)
}

/**
 * 0..1: how strongly the trail shows the server's pull (scaled as D1 and D2 scale it).
 * Only while the drawn ball carries a pull the server computed for someone: an ordinary
 * curved shot shows none.
 */
export function zoneOnBall(
  b: { steerX: number; steerZ: number; steerTarget: string } | null | undefined,
): number {
  if (!b || b.steerTarget === '') return 0
  return pullLevel(Math.hypot(b.steerX, b.steerZ))
}

/** What each drawn trail is doing, for the `?e2e` debug hook and measurements. */
export interface TrailInfo {
  /** Who draws it: 'game' or 'viewer'. */
  id: string
  visible: boolean
  tier: TrailTier
  reducedMotion: boolean
  /** Viewer controls: length (0.1..1) and speed (0.5..2). */
  length: number
  speed: number
  /** How far back the trail reaches now (s), and how far it may (length × maximum). */
  span: number
  seconds: number
  /** Points drawn along it (0 when hidden) and samples remembered. */
  points: number
  samples: number
  /** Where the energy segments are (cycles; grows at speed × FLOW_RATE per second). */
  phase: number
  /** How strongly it shows (fades when a rally ends), and the most pull along it. */
  level: number
  zone: number
  /** Draw calls this frame. */
  draws: number
  /** Times the history was forgotten, and why last. */
  clears: number
  lastEvent: TrailEvent
  /** The drawn points (world m, newest first; the live buffer: copy before keeping). */
  positions: Float32Array
  /** The ball's centre and radius on screen as masked this frame (drawing-buffer px). */
  mask: { x: number; y: number; r: number }
}

export const ballTrails = new Map<string, TrailInfo>()
export const trailCounts = { mounted: 0, disposed: 0 }
