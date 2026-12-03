/**
 * The TEZUKA ZONE title (Tezuka Phase D5), as logic: which server events become a title,
 * when it shows, when it leaves, and what is announced. Purely presentation: the only
 * trigger is the server's `zone` event, sent once per game start
 * (`GameSimulation.startGame`) for the athletes holding the grant. Nothing is inferred
 * from names, looks or phases here.
 *
 * Nothing in this file touches the page or the session, so it can be tested on its own;
 * gameZoneTitle.ts feeds it the game, and the viewer feeds it previews.
 */
import type { FxMessage } from '@pickleball/shared'

type ZoneEvent = Extract<FxMessage, { kind: 'zone' }>
type HitEvent = Extract<FxMessage, { kind: 'hit' }>

/**
 * The title's beats, in seconds from its start (the reveal, then the hold):
 *
 * | Beat      | From | To   |
 * | --------- | ---- | ---- |
 * | line      | 0    | 0.18 |
 * | band      | 0.18 | 0.35 |
 * | letters   | 0.12 | 0.50 |
 * | hold      | 0.50 | 1.50 |
 * | exit      | 1.50 | 1.95 |
 *
 * The CSS (index.css, `.pb-zt*`) draws these; this only decides when the exit begins and
 * how long it takes.
 */
export const TITLE = {
  /** The planned exit, and how long it takes. */
  exitAt: 1.5,
  exit: 0.45,
  /** With reduced motion: a plain fade out. */
  reducedExit: 0.35,
  /**
   * The ball is put in play: the exit begins this soon after (s), but not before the
   * letters have finished revealing and been on screen a moment (`earliest`), and is quick.
   */
  ballDelay: 0.2,
  earliest: 0.6,
  ballExit: 0.25,
  /** The athlete is no longer there: a quick fade. */
  goneExit: 0.2,
  /**
   * Announced once it has been on this long (s): a title withdrawn on its first frames
   * (the ball turned out to be in play already) is never spoken.
   */
  announceAfter: 0.25,
} as const

/** The whole title when nothing cuts it short (s). */
export const TITLE_SECONDS = TITLE.exitAt + TITLE.exit
/**
 * A title waits for the page to draw smoothly before it begins (a game's first moments
 * can stall it while the scene is set up, which would swallow the reveal), but no longer
 * than this past its moment (s).
 */
export const MAX_WAIT = 1
/**
 * Past MAX_WAIT a title still waits for a frame after an unstalled one (the first frame
 * after a freeze can come before the page has handled what queued up during it), but no
 * longer than this past its moment (s): a page that never draws an unstalled frame still
 * gets its title then (unless the ball is in play by then).
 */
export const SETTLE_WAIT = 1.5
/** An event first seen this long past its moment (s) is dropped (the tab was hidden). */
export const STALE_SECONDS = 2
/**
 * Frames count as smooth after this many in a row without a stall (a frame longer than
 * CALM_FRAME, s). A steadily slow computer is not stalling: only hitches hold a title back.
 */
export const CALM_FRAMES = 3
export const CALM_FRAME = 0.1
/** Titles remembered for de-duplication, and events waiting, at most. */
const SEEN = 16
const PENDING = 4
const LOG = 32

/** What the screen reader is told, once per title. */
export const ANNOUNCEMENT = 'Tezuka Zone'

/** Why an event did not become a title (for the debug hook and tests). */
export type TitleSkip =
  | 'not-zone'
  | 'invalid'
  | 'other-court'
  | 'duplicate'
  | 'full'
  | 'stale'
  | 'not-player'
  | 'cleared'
  /** The ball was already in play when it could have begun: no longer a game's start. */
  | 'in-play'

/**
 * Why a title left (null: still on, or not yet). `in-play`: it began on a frame drawn
 * before the page had handled a serve that came first (after a stall), so it left at once.
 */
export type TitleEnd = 'time' | 'ball' | 'gone' | 'replaced' | 'cleared' | 'in-play'

/** The title on screen. */
export interface TitleShow {
  /** `court:tick`: one title per game start on a court. */
  key: string
  court: number
  tick: number
  ids: string[]
  /** Local time it began, when its exit begins, and how long that takes (s). */
  start: number
  exitAt: number
  exitFor: number
  /** Why the exit was brought forward or the title ended (null: as planned). */
  cut: TitleEnd | null
  /** In its exit now. */
  out: boolean
  /** Told to the screen reader yet (see TITLE.announceAfter). */
  announced: boolean
  /** Decided when it began, so a title never changes style halfway. */
  reduced: boolean
}

interface Pending {
  key: string
  e: ZoneEvent
  at: number
}

/** What happened to each event (bounded, for the debug hook). */
export interface TitleRecord {
  key: string
  ids: string[]
  /** When it was due; when it began and ended (null: never, not yet, or cleared). */
  at: number
  shownAt: number | null
  endedAt: number | null
  skip: TitleSkip | null
  end: TitleEnd | null
  /**
   * When its exit was set to begin, and how long it was set to take (s), as it ended: the
   * plan, which the frame that ends it can only follow late (null: not shown, or cleared).
   */
  exitAt: number | null
  exitFor: number | null
}

/** What the game tells the title each step. */
export interface TitleContext {
  /** The session's effect epoch: it changes with the room, the court in focus, or leaving. */
  epoch: number
  /** The ball is in play on the court in focus (the server's phase is `rally`). */
  inPlay: boolean
  /** The player is seated on the court in focus and connected. */
  present: (id: string) => boolean
  /** Reduced motion asked for (read when a title begins). */
  reduced: boolean
  /** The page is drawing smoothly (see CALM_FRAMES): a title may begin. */
  smooth: boolean
  /**
   * The frame before this one was not a stall. Even past MAX_WAIT a title begins only
   * then: the first frame after a freeze can come before the page has handled the
   * messages queued during it (a serve, say).
   */
  settled: boolean
}

/** Whether a server event is a title, given the court in focus; why not, or null. */
export function titleSkip(e: FxMessage, focus: number): TitleSkip | null {
  if (e.kind !== 'zone') return 'not-zone'
  if (!Number.isInteger(e.tick) || !Number.isInteger(e.court)) return 'invalid'
  if (!Array.isArray(e.ids) || e.ids.length === 0) return 'invalid'
  if (e.ids.some((id) => typeof id !== 'string' || id === '')) return 'invalid'
  if (e.court !== focus) return 'other-court'
  return null
}

/**
 * The queue, the title on screen, and the announcements. `receive` once per server event,
 * `step` once per frame while `busy`. Bounded throughout; nothing is allocated per frame
 * while a title is merely showing.
 */
export class ZoneTitleState {
  current: TitleShow | null = null
  private readonly pending: Pending[] = []
  private seen: string[] = []
  readonly log: TitleRecord[] = []
  readonly skipped: Record<TitleSkip, number> = {
    'not-zone': 0,
    invalid: 0,
    'other-court': 0,
    duplicate: 0,
    full: 0,
    stale: 0,
    'not-player': 0,
    'in-play': 0,
    cleared: 0,
  }
  /** Titles shown, and announcements made (one per title). */
  shown = 0
  announced = 0
  /** Goes up with every change worth drawing (for the overlay). */
  version = 0
  /** The epoch the queue belongs to (null: none yet). */
  private epoch: number | null = null
  /** The latest hit (a serve or a feed puts the ball in play) on the court in focus. */
  private lastHit: { tick: number; at: number } | null = null
  private readonly listeners = new Set<() => void>()

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }
  getVersion = (): number => this.version

  private changed(): void {
    this.version += 1
    for (const cb of this.listeners) cb()
  }

  /** A server event, the local time it is to be shown at, the court in focus and the epoch. */
  receive(e: FxMessage, at: number, focus: number, epoch: number): TitleSkip | null {
    this.adopt(epoch)
    const skip = titleSkip(e, focus)
    if (skip === 'not-zone') return skip // hits, bounces and net cords: not worth a line
    const z = e as ZoneEvent
    const key = `${z.court}:${z.tick}`
    if (skip) return this.skip(skip, key, z, at)
    // The same game start twice (a repeated message): one court, one tick, one title.
    if (this.seen.includes(key) || this.current?.key === key)
      return this.skip('duplicate', key, z, at)
    this.seen.push(key)
    if (this.seen.length > SEEN) this.seen.shift()
    if (this.pending.length >= PENDING) return this.skip('full', key, z, at)
    this.pending.push({ key, e: z, at })
    return null
  }

  /**
   * A `hit` on the court in focus (a serve, the coach's feed, a return): the ball is in
   * play. A title waiting for a game start at or before its tick will not begin; one that
   * began on a frame drawn before this hit's moment had been handled leaves at once.
   */
  play(e: HitEvent, at: number, focus: number, epoch: number): void {
    this.adopt(epoch)
    if (e.court !== focus || !Number.isInteger(e.tick)) return
    if (!this.lastHit || e.tick >= this.lastHit.tick) this.lastHit = { tick: e.tick, at }
    const c = this.current
    if (c && !c.out && e.tick >= c.tick && at <= c.start) {
      c.exitAt = c.start
      c.exitFor = Math.min(c.exitFor, TITLE.goneExit)
      c.cut = 'in-play'
      this.changed()
    }
  }

  /** Whether the ball has been put in play since the game start at `tick`. */
  private playedSince(tick: number): boolean {
    return this.lastHit !== null && this.lastHit.tick >= tick
  }

  /** Whether `step` needs calling (something waits or shows). */
  get busy(): boolean {
    return this.pending.length > 0 || this.current !== null
  }

  get waiting(): number {
    return this.pending.length
  }

  /**
   * Shows what is due, brings the exit forward when it should, and ends what is over.
   * Returns `busy`.
   */
  step(now: number, ctx: TitleContext): boolean {
    this.adopt(ctx.epoch)
    for (let i = 0; i < this.pending.length;) {
      const p = this.pending[i]!
      if (p.at > now) {
        i++
        continue
      }
      const late = now - p.at
      const unsettled = !ctx.settled && late < SETTLE_WAIT
      if (late <= STALE_SECONDS && (unsettled || (!ctx.smooth && late < MAX_WAIT))) {
        i++ // a moment's patience: the page is stalling
        continue
      }
      this.pending.splice(i, 1)
      if (late > STALE_SECONDS) this.skip('stale', p.key, p.e, p.at)
      else if (!p.e.ids.some(ctx.present)) this.skip('not-player', p.key, p.e, p.at)
      // A start held back past the serve (a stalling page) is no introduction any more.
      else if (ctx.inPlay || this.playedSince(p.e.tick)) this.skip('in-play', p.key, p.e, p.at)
      else this.show(p, now, ctx.reduced)
    }
    const c = this.current
    if (!c) return this.busy
    const cutAt = (when: number, exitFor: number, why: TitleEnd) => {
      if (when >= c.exitAt) return
      c.exitAt = Math.max(when, c.start)
      c.exitFor = Math.min(c.exitFor, exitFor)
      c.cut = why
      this.changed()
    }
    // The athlete has gone (dropped or left): a quick fade, at once.
    if (!c.ids.some(ctx.present)) cutAt(now, TITLE.goneExit, 'gone')
    // The ball is in play: gameplay first.
    else if (ctx.inPlay)
      cutAt(Math.max(now + TITLE.ballDelay, c.start + TITLE.earliest), TITLE.ballExit, 'ball')
    // Spoken once it has been on a moment, unless it is already leaving.
    if (!c.announced && now < c.exitAt && now >= c.start + TITLE.announceAfter) {
      c.announced = true
      this.announced += 1
      this.changed()
    }
    if (!c.out && now >= c.exitAt) {
      c.out = true
      this.changed()
    }
    if (now >= c.exitAt + c.exitFor) this.end(now, c.cut ?? 'time')
    return this.busy
  }

  private show(p: Pending, now: number, reduced: boolean): void {
    if (this.current) this.end(now, 'replaced')
    this.current = {
      key: p.key,
      court: p.e.court,
      tick: p.e.tick,
      ids: p.e.ids.slice(),
      start: now,
      exitAt: now + TITLE.exitAt,
      exitFor: reduced ? TITLE.reducedExit : TITLE.exit,
      cut: null,
      out: false,
      announced: false,
      reduced,
    }
    this.shown += 1
    this.record(p.key, p.e.ids, p.at, now, null)
    this.changed()
  }

  private end(now: number | null, why: TitleEnd): void {
    const c = this.current
    if (!c) return
    this.current = null
    const r = this.findRecord(c.key)
    if (r) {
      r.endedAt = now
      r.end = why
      if (now !== null) {
        r.exitAt = c.exitAt
        r.exitFor = c.exitFor
      }
    }
    this.changed()
  }

  /**
   * Forgets everything waiting and showing at once: another room or court, or leaving.
   * Server ticks start again in another room, so what was seen is forgotten too.
   */
  clear(): void {
    for (const p of this.pending) this.skip('cleared', p.key, p.e, p.at)
    this.pending.length = 0
    this.seen = []
    this.lastHit = null
    if (this.current) this.end(null, 'cleared')
  }

  /** A new epoch (room, court, leaving) clears what belonged to the old one. */
  private adopt(epoch: number): void {
    if (this.epoch === epoch) return
    if (this.epoch !== null) this.clear()
    this.epoch = epoch
  }

  private skip(why: TitleSkip, key: string, e: ZoneEvent, at: number): TitleSkip {
    this.skipped[why] += 1
    const ids = Array.isArray(e.ids) ? e.ids.filter((x) => typeof x === 'string') : []
    this.record(key, ids, at, null, why)
    return why
  }

  private record(
    key: string,
    ids: string[],
    at: number,
    shownAt: number | null,
    skip: TitleSkip | null,
  ) {
    this.log.push({
      key,
      ids: ids.slice(),
      at,
      shownAt,
      endedAt: null,
      skip,
      end: null,
      exitAt: null,
      exitFor: null,
    })
    if (this.log.length > LOG) this.log.shift()
  }

  private findRecord(key: string): TitleRecord | undefined {
    for (let i = this.log.length - 1; i >= 0; i--) {
      const r = this.log[i]!
      if (r.key === key && r.shownAt !== null) return r
    }
    return undefined
  }
}

/**
 * Where the card goes, measured (docs/tezuka-zone-fx.md): between the bottom of the HUD's
 * top stack (scoreboard and message) and the players' name tags, the highest of which is
 * never above 25.4% of the window's height from any camera (heads 28.6%, ball and paddles
 * 32.5%). The card is fitted into that gap; where the gap is too small for a legible title
 * (doubles in a window under about 640 px tall), it is not drawn at all (still announced).
 */
export const PLACEMENT = {
  /** Every name tag is below this share of the window's height. */
  tagLine: 0.25,
  /** Kept clear above the tags and below the HUD (px). */
  tagMargin: 3,
  hudMargin: 4,
  /** The band's height, in font sizes. */
  band: 1.4,
  /** Largest: 3.3% of the window's width, at most 2.9rem. Smallest legible (px). */
  widthShare: 0.033,
  maxRem: 2.9,
  minSize: 18,
} as const

export interface TitlePlacement {
  fits: boolean
  /** The band's middle, from the window's top (px), and the font size (px). */
  top: number
  size: number
}

/** The card's place and size for a window, the HUD's bottom (px) and the root font size. */
export function titlePlacement(o: {
  width: number
  height: number
  hudBottom: number
  rem: number
}): TitlePlacement {
  const from = o.hudBottom + PLACEMENT.hudMargin
  const to = Math.floor(o.height * PLACEMENT.tagLine) - PLACEMENT.tagMargin
  const size = Math.min(
    o.width * PLACEMENT.widthShare,
    PLACEMENT.maxRem * o.rem,
    (to - from) / PLACEMENT.band,
  )
  return { fits: size >= PLACEMENT.minSize, top: (from + to) / 2, size: Math.max(0, size) }
}

export type TitleTier = 'high' | 'medium' | 'low'

/** What each quality step draws: low drops the glow and the highlight sweep. */
export function titleLook(tier: TitleTier, reduced: boolean) {
  return {
    glow: tier !== 'low',
    sweep: tier !== 'low' && !reduced,
    /** The opening line, the glint, scaling and drifting: none with reduced motion. */
    motion: !reduced,
  }
}
