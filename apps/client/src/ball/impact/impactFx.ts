/**
 * Paddle impact (Tezuka Phase D4), as logic: which server events become an impact, when
 * each is shown, how big and bright it is, and the bounded pool that shows it. Purely
 * visual: everything comes from the server's `hit` event, the contact point and the
 * launch velocity the server computed. Nothing is predicted or estimated.
 */
import type { FxMessage } from '@pickleball/shared'

type Hit = Extract<FxMessage, { kind: 'hit' }>

/** Impacts on screen at once; a new one replaces the oldest. */
export const IMPACT_SLOTS = 3
/** How long one impact lasts (s): burst, ring and particles all end by then. */
export const IMPACT_SECONDS = 0.45
/** An event shown this late (s) is dropped (the tab was hidden or stalled), as `Effects` does. */
export const STALE_SECONDS = 1
/** Events remembered for de-duplication. */
const SEEN = 32
/** Events waiting for their moment, at most (a few hits a second at the very most). */
const PENDING = 8
/** A launch slower than this (m/s) has no direction worth drawing; it can't be a return. */
const MIN_SPEED = 0.5

/** Why an event did not become an impact (for the debug hook and tests). */
export type ImpactSkip =
  | 'not-hit'
  | 'not-zone'
  | 'serve'
  | 'invalid'
  | 'not-player'
  | 'duplicate'
  | 'stale'
  | 'full'
  | 'previous-rally'

/**
 * Whether a server event is a TEZUKA paddle impact: a `hit` the server confirmed (it is
 * sent only when the paddle met the ball and the ball was launched), by the athlete the
 * server granted (`zone`), not a serve, with a real contact point and launch velocity.
 * Returns why not, or null when it is one.
 */
export function impactSkip(e: FxMessage, isPlayer: (id: string) => boolean): ImpactSkip | null {
  if (e.kind !== 'hit') return 'not-hit'
  if (e.zone !== true) return 'not-zone'
  if (e.serve !== false) return 'serve'
  const nums = [e.x, e.y, e.z, e.vx, e.vy, e.vz]
  if (nums.some((n) => typeof n !== 'number' || !Number.isFinite(n))) return 'invalid'
  if (Math.hypot(e.vx, e.vy, e.vz) < MIN_SPEED) return 'invalid'
  if (!isPlayer(e.id)) return 'not-player'
  return null
}

/** How big (1 = a plain return) and how bright (1 = plain, more for a perfect one). */
export function impactLook(e: Pick<Hit, 'power' | 'perfect' | 'jump'>): {
  size: number
  bright: number
} {
  const power = Math.min(1, Math.max(0, Number.isFinite(e.power) ? e.power : 0))
  return { size: (0.75 + 0.6 * power) * (e.jump ? 1.35 : 1), bright: e.perfect ? 1.6 : 1 }
}

/** One impact being shown: where, which way, how big and bright, and since when. */
export interface ImpactSlot {
  /** In use (false: free). */
  on: boolean
  start: number
  x: number
  y: number
  z: number
  /** The launch direction (unit). */
  dx: number
  dy: number
  dz: number
  size: number
  bright: number
  /** Who hit it, and the event (for the debug hook and tests). */
  id: string
  court: number
  tick: number
}

interface Pending {
  e: Hit
  at: number
}

/** What happened to the events seen so far (bounded log, for the debug hook). */
export interface ImpactRecord {
  id: string
  court: number
  tick: number
  /** When it was due, and when it was shown (or null: skipped). */
  at: number
  shownAt: number | null
  skip: ImpactSkip | null
  slot: number
  x: number
  y: number
  z: number
  dx: number
  dy: number
  dz: number
  vx: number
  vy: number
  vz: number
  size: number
  bright: number
}
const LOG = 64

/**
 * The queue and the pool. `receive` is called once per server event (any kind); `step`
 * once per frame. Nothing here allocates per frame: slots are made once and reused, and
 * the pending queue and logs are bounded.
 */
export class ImpactState {
  readonly slots: ImpactSlot[] = Array.from({ length: IMPACT_SLOTS }, () => ({
    on: false,
    start: 0,
    x: 0,
    y: 0,
    z: 0,
    dx: 0,
    dy: 0,
    dz: 1,
    size: 1,
    bright: 1,
    id: '',
    court: 0,
    tick: 0,
  }))
  private readonly pending: Pending[] = []
  private readonly seen: { court: number; tick: number; id: string }[] = []
  readonly log: ImpactRecord[] = []
  readonly skipped: Record<ImpactSkip, number> = {
    'not-hit': 0,
    'not-zone': 0,
    serve: 0,
    invalid: 0,
    'not-player': 0,
    duplicate: 0,
    stale: 0,
    full: 0,
    'previous-rally': 0,
  }
  shown = 0
  private next = 0
  /** Hits before this server tick belong to an earlier rally: never shown. */
  private rallyFrom = -Infinity

  /** A server event and the local time it is to be shown at. */
  receive(e: FxMessage, at: number, isPlayer: (id: string) => boolean): ImpactSkip | null {
    const skip = impactSkip(e, isPlayer)
    if (skip === 'not-hit') return skip // bounces and net cords: not worth a log line
    if (skip) return this.skip(skip, e as Hit, at)
    const h = e as Hit
    // From a rally that is already over (it arrived after the next one began).
    if (h.tick < this.rallyFrom) return this.skip('previous-rally', h, at)
    // The same hit twice (a duplicate message): the server sends one per launch, so a
    // court, tick and hitter seen before is the same hit.
    if (this.seen.some((s) => s.court === h.court && s.tick === h.tick && s.id === h.id))
      return this.skip('duplicate', h, at)
    this.seen.push({ court: h.court, tick: h.tick, id: h.id })
    if (this.seen.length > SEEN) this.seen.shift()
    if (this.pending.length >= PENDING) return this.skip('full', h, at)
    this.pending.push({ e: h, at })
    return null
  }

  private skip(why: ImpactSkip, e: Hit, at: number): ImpactSkip {
    this.skipped[why] += 1
    this.record(e, at, null, why, -1)
    return why
  }

  /** Shows what is due and retires what is over. Returns how many slots are in use. */
  step(now: number): number {
    for (let i = 0; i < this.pending.length;) {
      const p = this.pending[i]!
      if (p.at > now) {
        i++
        continue
      }
      this.pending.splice(i, 1)
      if (now - p.at > STALE_SECONDS) {
        this.skip('stale', p.e, p.at)
        continue
      }
      this.show(p.e, p.at, now)
    }
    let on = 0
    for (const s of this.slots) {
      if (s.on && now - s.start >= IMPACT_SECONDS) s.on = false
      if (s.on) on++
    }
    return on
  }

  private show(e: Hit, at: number, now: number): void {
    // A free slot, or else the one shown longest ago.
    let k = this.slots.findIndex((s) => !s.on)
    if (k < 0) {
      k = this.next
      this.next = (this.next + 1) % IMPACT_SLOTS
    }
    const s = this.slots[k]!
    const speed = Math.hypot(e.vx, e.vy, e.vz)
    const look = impactLook(e)
    s.on = true
    s.start = now
    s.x = e.x
    s.y = e.y
    s.z = e.z
    s.dx = e.vx / speed
    s.dy = e.vy / speed
    s.dz = e.vz / speed
    s.size = look.size
    s.bright = look.bright
    s.id = e.id
    s.court = e.court
    s.tick = e.tick
    this.shown += 1
    this.record(e, at, now, null, k)
  }

  private record(
    e: Hit,
    at: number,
    shownAt: number | null,
    skip: ImpactSkip | null,
    slot: number,
  ) {
    const speed = Math.hypot(e.vx, e.vy, e.vz) || 1
    const look = impactLook(e)
    this.log.push({
      id: e.id,
      court: e.court,
      tick: e.tick,
      at,
      shownAt,
      skip,
      slot,
      x: e.x,
      y: e.y,
      z: e.z,
      dx: e.vx / speed,
      dy: e.vy / speed,
      dz: e.vz / speed,
      vx: e.vx,
      vy: e.vy,
      vz: e.vz,
      size: look.size,
      bright: look.bright,
    })
    if (this.log.length > LOG) this.log.shift()
  }

  /**
   * A new rally begins at server tick `tick`: what is waiting from before it is dropped,
   * and anything from before it that still arrives is refused. Impacts already showing
   * finish their animation.
   */
  newRally(tick: number): void {
    this.rallyFrom = tick
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const p = this.pending[i]!
      if (p.e.tick < tick) {
        this.pending.splice(i, 1)
        this.skip('previous-rally', p.e, p.at)
      }
    }
  }

  /**
   * Forgets everything waiting and showing: another room or court, or leaving. Server
   * ticks start again in another room, so the rally boundary is forgotten too.
   */
  clear(): void {
    this.pending.length = 0
    for (const s of this.slots) s.on = false
    this.rallyFrom = -Infinity
  }

  /** Drops what waits for, or shows, a player no longer on the court in focus. */
  dropPlayer(keep: (id: string) => boolean): void {
    for (let i = this.pending.length - 1; i >= 0; i--)
      if (!keep(this.pending[i]!.e.id)) this.pending.splice(i, 1)
    for (const s of this.slots) if (s.on && !keep(s.id)) s.on = false
  }

  get waiting(): number {
    return this.pending.length
  }
}

/** What the game tidy-up remembers between frames. */
export interface ImpactWatch {
  epoch: number
  serving: boolean
}

/**
 * The game's once-a-frame tidy-up, given what the session and the room say now:
 *
 * - **Another room or court, or leaving** (`epoch` changed): everything goes.
 * - **A new serve** (the phase turns to serving, at server tick `tick`): the previous
 *   rally's waiting impacts go; the ones showing finish.
 * - **A player gone:** their impacts go with them.
 */
export function tidyImpacts(
  s: ImpactState,
  watch: ImpactWatch,
  now: { epoch: number; serving: boolean; tick: number },
  keep: (id: string) => boolean,
): void {
  if (now.epoch !== watch.epoch) {
    watch.epoch = now.epoch
    s.clear()
  }
  if (now.serving && !watch.serving) s.newRally(now.tick)
  watch.serving = now.serving
  if (s.waiting > 0 || s.slots.some((x) => x.on)) s.dropPlayer(keep)
}

export type ImpactTier = 'high' | 'medium' | 'low'

export interface ImpactConfig {
  /** Particles per impact (0: no particle draw at all). */
  particles: number
  /** Particles fly out along the return (off: none drawn; reduced motion). */
  motion: boolean
  /** The ring expands (off: it only fades in place; reduced motion). */
  expand: boolean
}

export const MAX_IMPACT_PARTICLES = 24

export const IMPACT_TIERS: Record<ImpactTier, ImpactConfig> = {
  high: { particles: MAX_IMPACT_PARTICLES, motion: true, expand: true },
  medium: { particles: 14, motion: true, expand: true },
  low: { particles: 6, motion: true, expand: true },
}

/** With reduced motion asked for, nothing flies or expands: a short flash and a still ring. */
export function impactConfig(tier: ImpactTier, reducedMotion: boolean): ImpactConfig {
  const c = IMPACT_TIERS[tier]
  return reducedMotion ? { particles: 0, motion: false, expand: false } : c
}

/** What the drawn impacts are doing, for the `?e2e` debug hook and measurements. */
export interface ImpactInfo {
  id: string
  tier: ImpactTier
  reducedMotion: boolean
  /** Slots showing this frame, events waiting, and impacts shown so far. */
  active: number
  waiting: number
  shown: number
  /** Draw calls this frame (0 while nothing is showing). */
  draws: number
  particles: number
  skipped: Record<ImpactSkip, number>
  log: ImpactRecord[]
  slots: ImpactSlot[]
  /** The ball on screen as masked this frame (drawing-buffer px). */
  mask: { x: number; y: number; r: number }
}

export const paddleImpacts = new Map<string, ImpactInfo>()
export const impactCounts = { mounted: 0, disposed: 0 }
