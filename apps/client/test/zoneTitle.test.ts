/**
 * The TEZUKA ZONE title (Tezuka Phase D5, src/ui/zoneTitle): which server events become a
 * title (only the server's `zone` event for the court in focus), that each game start is
 * shown and announced once, at its moment, and leaves on time, early once the ball is in
 * play, quickly when the athlete is gone, and at once with the room, court or leaving.
 */
import type { FxMessage } from '@pickleball/shared'
import { describe, expect, it } from 'vitest'
import {
  MAX_WAIT,
  SETTLE_WAIT,
  STALE_SECONDS,
  TITLE,
  TITLE_SECONDS,
  type TitleContext,
  ZoneTitleState,
  PLACEMENT,
  titleLook,
  titlePlacement,
  titleSkip,
} from '../src/ui/zoneTitle/zoneTitleFx'

type Zone = Extract<FxMessage, { kind: 'zone' }>

/** A game start with the granted athlete `tz`, as the server sends it. */
const zone = (o: Partial<Zone> = {}): Zone => ({
  kind: 'zone',
  ids: ['tz'],
  tick: 120,
  court: 0,
  ...o,
})

function context(o: Partial<TitleContext> = {}): TitleContext {
  return {
    epoch: 1,
    inPlay: false,
    present: (id) => id === 'tz' || id === 't2',
    reduced: false,
    smooth: true,
    settled: true,
    ...o,
  }
}

/** Steps from `from` to `to` at `fps`, with `ctx` (changeable on the way by `each`). */
function run(
  s: ZoneTitleState,
  from: number,
  to: number,
  fps = 60,
  ctx = context(),
  each?: (t: number, c: TitleContext) => void,
) {
  let t = from
  for (; t <= to + 1e-9; t += 1 / fps) {
    each?.(t, ctx)
    s.step(t, ctx)
  }
  return t
}

describe('which events become a title', () => {
  it('only a well-formed zone event for the court in focus', () => {
    const hit = { kind: 'bounce', x: 0, z: 0, inBounds: true, tick: 1, court: 0 } as FxMessage
    expect(titleSkip(hit, 0)).toBe('not-zone')
    expect(titleSkip(zone(), 0)).toBeNull()
    expect(titleSkip(zone({ court: 2 }), 0)).toBe('other-court')
    expect(titleSkip(zone({ ids: [] }), 0)).toBe('invalid')
    expect(titleSkip(zone({ ids: [''] }), 0)).toBe('invalid')
    expect(titleSkip(zone({ ids: [42 as unknown as string] }), 0)).toBe('invalid')
    expect(titleSkip(zone({ ids: undefined as unknown as string[] }), 0)).toBe('invalid')
    expect(titleSkip(zone({ tick: 1.5 }), 0)).toBe('invalid')
  })

  it('other kinds are ignored quietly (no log line)', () => {
    const s = new ZoneTitleState()
    const net = { kind: 'net', x: 0, y: 1, z: 0, tick: 1, court: 0 } as FxMessage
    expect(s.receive(net, 0, 0, 1)).toBe('not-zone')
    expect([s.waiting, s.log.length]).toEqual([0, 0])
  })

  it('another court: never shown', () => {
    const s = new ZoneTitleState()
    expect(s.receive(zone({ court: 1 }), 1, 0, 1)).toBe('other-court')
    run(s, 1, 3)
    expect([s.shown, s.announced]).toEqual([0, 0])
  })
})

describe('one title per game start', () => {
  it('shows at its moment, not before, once, and is announced once', () => {
    const s = new ZoneTitleState()
    expect(s.receive(zone(), 2, 0, 1)).toBeNull()
    s.step(1.99, context())
    expect(s.current).toBeNull()
    s.step(2.0, context())
    expect(s.current).toMatchObject({ key: '0:120', ids: ['tz'], start: 2, cut: null, out: false })
    run(s, 2, 2.4)
    expect([s.shown, s.announced]).toEqual([1, 1])
    run(s, 2.4, 5)
    expect([s.shown, s.announced, s.current]).toEqual([1, 1, null])
    expect(s.log).toHaveLength(1)
    expect(s.log[0]).toMatchObject({ key: '0:120', at: 2, shownAt: 2, skip: null, end: 'time' })
  })

  it('a repeated message is the same game start: never shown or announced again', () => {
    const s = new ZoneTitleState()
    s.receive(zone(), 1, 0, 1)
    expect(s.receive(zone(), 1, 0, 1)).toBe('duplicate')
    run(s, 1, 1.5)
    // While it shows, and after it has gone.
    expect(s.receive(zone(), 1.5, 0, 1)).toBe('duplicate')
    run(s, 1.5, 4)
    expect(s.receive(zone(), 4, 0, 1)).toBe('duplicate')
    run(s, 4, 6)
    expect([s.shown, s.announced, s.skipped.duplicate]).toEqual([1, 1, 3])
  })

  it('a new game start (a rematch) is a new title', () => {
    const s = new ZoneTitleState()
    s.receive(zone(), 1, 0, 1)
    run(s, 1, 4)
    s.receive(zone({ tick: 9000 }), 60, 0, 1)
    run(s, 60, 63)
    expect([s.shown, s.announced]).toEqual([2, 2])
    expect(s.log.map((r) => [r.key, r.end])).toEqual([
      ['0:120', 'time'],
      ['0:9000', 'time'],
    ])
  })

  it('two athletes in one event: one title', () => {
    const s = new ZoneTitleState()
    s.receive(zone({ ids: ['tz', 't2'] }), 1, 0, 1)
    run(s, 1, 4)
    expect([s.shown, s.announced]).toEqual([1, 1])
    expect(s.log[0]!.ids).toEqual(['tz', 't2'])
  })

  it('a newer game start while one shows replaces it', () => {
    const s = new ZoneTitleState()
    s.receive(zone(), 1, 0, 1)
    run(s, 1, 1.5)
    s.receive(zone({ tick: 200 }), 1.6, 0, 1)
    run(s, 1.5, 1.7)
    expect(s.current?.key).toBe('0:200')
    expect(s.log[0]!.end).toBe('replaced')
  })

  it('not for an athlete who is not on the court in focus (any longer)', () => {
    const s = new ZoneTitleState()
    s.receive(zone({ ids: ['ghost'] }), 1, 0, 1)
    run(s, 1, 3)
    expect([s.shown, s.announced, s.skipped['not-player']]).toEqual([0, 0, 1])
    // One of two still there is enough.
    s.receive(zone({ ids: ['ghost', 't2'], tick: 7 }), 3, 0, 1)
    run(s, 3, 3.1)
    expect(s.shown).toBe(1)
  })
})

describe('when it shows', () => {
  it('a stalling page: waits for smooth frames, at most MAX_WAIT', () => {
    const s = new ZoneTitleState()
    s.receive(zone(), 1, 0, 1)
    run(s, 1, 1 + MAX_WAIT - 0.05, 60, context({ smooth: false }))
    expect(s.current).toBeNull()
    s.step(1 + MAX_WAIT - 0.03, context({ smooth: true }))
    expect(s.current?.start).toBeCloseTo(1 + MAX_WAIT - 0.03, 9)
    // Never smooth: it begins anyway once MAX_WAIT has passed.
    const t = new ZoneTitleState()
    t.receive(zone(), 1, 0, 1)
    run(t, 1, 1 + MAX_WAIT + 0.02, 60, context({ smooth: false }))
    expect(t.current?.start).toBeGreaterThanOrEqual(1 + MAX_WAIT)
    expect(t.current!.start).toBeLessThan(1 + MAX_WAIT + 0.02)
  })

  it('an event first seen too late (the tab was hidden) is dropped', () => {
    const s = new ZoneTitleState()
    s.receive(zone(), 1, 0, 1)
    s.step(1 + STALE_SECONDS + 0.01, context())
    expect([s.shown, s.announced, s.skipped.stale]).toEqual([0, 0, 1])
  })

  it('takes TITLE_SECONDS, the same at 30, 60 and 144 frames a second', () => {
    expect(TITLE_SECONDS).toBeCloseTo(1.95, 9)
    for (const fps of [30, 60, 144]) {
      const s = new ZoneTitleState()
      s.receive(zone(), 1, 0, 1)
      const ends: number[] = []
      let out = -1
      run(s, 1, 4, fps, context(), (t) => {
        if (out < 0 && s.current?.out) out = t
        if (s.current === null && s.shown === 1 && ends.length === 0) ends.push(t)
      })
      expect(s.log[0]!.endedAt! - 1, `${fps} fps`).toBeGreaterThanOrEqual(TITLE_SECONDS - 1e-9)
      expect(s.log[0]!.endedAt! - 1, `${fps} fps`).toBeLessThan(TITLE_SECONDS + 1 / fps + 1e-9)
      expect(out - 1, `${fps} fps`).toBeLessThan(TITLE.exitAt + 2 / fps)
      expect(s.log[0]!.end).toBe('time')
      // The plan, as recorded for the browser tests.
      expect(s.log[0]!.exitAt! - s.log[0]!.shownAt!).toBeCloseTo(TITLE.exitAt, 9)
      expect(s.log[0]!.exitFor).toBe(TITLE.exit)
    }
  })

  it('the ball put in play: the exit comes early and quickly, after the reveal', () => {
    // A serve right at the start: gone by `earliest` + the quick exit.
    const s = new ZoneTitleState()
    s.receive(zone(), 1, 0, 1)
    run(s, 1, 3, 60, context(), (t, c) => (c.inPlay = t >= 1.1))
    expect(s.log[0]!.end).toBe('ball')
    expect(s.log[0]!.endedAt! - 1).toBeCloseTo(TITLE.earliest + TITLE.ballExit, 1)
    // Later in the hold: TITLE.ballDelay after it.
    const t = new ZoneTitleState()
    t.receive(zone(), 1, 0, 1)
    run(t, 1, 3, 60, context(), (time, c) => (c.inPlay = time >= 2))
    expect(t.log[0]!.endedAt! - 2).toBeCloseTo(TITLE.ballDelay + TITLE.ballExit, 1)
    expect(t.log[0]!.endedAt! - 1).toBeLessThan(TITLE_SECONDS)
    // Already leaving: no change.
    const u = new ZoneTitleState()
    u.receive(zone(), 1, 0, 1)
    run(u, 1, 3, 60, context(), (time, c) => (c.inPlay = time >= 1 + TITLE.exitAt + 0.05))
    expect(u.log[0]!.end).toBe('time')
  })

  it('the athlete gone (dropped or left): a quick fade at once', () => {
    const s = new ZoneTitleState()
    s.receive(zone(), 1, 0, 1)
    let here = true
    run(s, 1, 3, 60, context({ present: () => here }), (t) => (here = t < 1.3))
    expect(s.log[0]!.end).toBe('gone')
    expect(s.log[0]!.endedAt! - 1.3).toBeLessThan(TITLE.goneExit + 2 / 60)
  })

  it('another room or court, or leaving (a new epoch): everything goes at once', () => {
    const s = new ZoneTitleState()
    s.receive(zone(), 1, 0, 1)
    run(s, 1, 1.2)
    s.receive(zone({ tick: 300 }), 1.5, 0, 1)
    s.step(1.21, context({ epoch: 2 }))
    expect([s.current, s.waiting]).toEqual([null, 0])
    expect(s.log.map((r) => [r.key, r.end ?? r.skip])).toEqual([
      ['0:120', 'cleared'],
      ['0:300', 'cleared'],
    ])
    // A new room counts ticks afresh: the same tick there is a new game start.
    expect(s.receive(zone(), 5, 0, 3)).toBeNull()
    run(s, 5, 5.1, 60, context({ epoch: 3 }))
    expect(s.shown).toBe(2)
  })

  it('an event arriving with a new epoch clears the old one first', () => {
    const s = new ZoneTitleState()
    s.receive(zone(), 1, 0, 1)
    run(s, 1, 1.2)
    s.receive(zone({ tick: 5 }), 1.3, 0, 2)
    expect(s.current).toBeNull()
    expect(s.waiting).toBe(1)
  })
})

describe('a late start: the ball already in play', () => {
  type Hit = Extract<FxMessage, { kind: 'hit' }>
  /** A serve (or the coach's feed) on court 0 at `tick`: the ball is put in play. */
  const serve = (tick: number): Hit => ({
    kind: 'hit',
    slot: 0,
    id: 'bob',
    x: 0,
    y: 1,
    z: 7,
    power: 0.3,
    spin: 0,
    perfect: false,
    timing: 0,
    jump: false,
    vx: 0,
    vy: 3,
    vz: -9,
    serve: true,
    zone: false,
    tick,
    court: 0,
  })

  it('the ball put in play during the stability wait (phase): never shown, never announced', () => {
    const s = new ZoneTitleState()
    s.receive(zone(), 1, 0, 1)
    // The page stalls; meanwhile the server's phase turns to a rally.
    run(s, 1, 1.5, 60, context({ smooth: false }), (t, c) => (c.inPlay = t > 1.3))
    expect(s.current).toBeNull()
    // Smooth again, the rally on: not a game-start reveal any more.
    run(s, 1.5, 3.5, 60, context({ inPlay: true }))
    expect([s.shown, s.announced]).toEqual([0, 0])
    expect(s.log.map((r) => r.skip)).toEqual(['in-play'])
  })

  it('the serve received during the stability wait (its event first): never shown, never announced', () => {
    const s = new ZoneTitleState()
    s.receive(zone(), 1, 0, 1)
    run(s, 1, 1.3, 60, context({ smooth: false }))
    s.play(serve(140), 1.25, 0, 1)
    // The phase change has not reached the page yet: the serve alone decides.
    run(s, 1.3, 3.5, 60, context({ smooth: true, inPlay: false }))
    expect([s.shown, s.announced, s.skipped['in-play']]).toEqual([0, 0, 1])
  })

  it('in play before the cap runs out: skipped then too', () => {
    const s = new ZoneTitleState()
    s.receive(zone(), 1, 0, 1)
    run(s, 1, 1 + MAX_WAIT + 0.1, 60, context({ smooth: false }), (t, c) => (c.inPlay = t > 1.5))
    expect([s.shown, s.announced, s.skipped['in-play']]).toEqual([0, 0, 1])
  })

  it('after a freeze, the first frame does not start it: the serve handled before the next is in time', () => {
    const s = new ZoneTitleState()
    s.receive(zone(), 1, 0, 1)
    // The first frame after a 1.2 s freeze (well past MAX_WAIT): not settled, so it waits...
    s.step(2.2, context({ smooth: false, settled: false }))
    expect(s.current).toBeNull()
    // ...the serve queued during the freeze is handled before the next frame...
    s.play(serve(140), 1.6, 0, 1)
    run(s, 2.217, 3.5, 60, context({ smooth: false, settled: true, inPlay: false }))
    // ...so it never begins.
    expect([s.shown, s.announced, s.skipped['in-play']]).toEqual([0, 0, 1])
  })

  it('a page that never settles: shown once SETTLE_WAIT has passed, unless the ball is in play', () => {
    const s = new ZoneTitleState()
    s.receive(zone(), 1, 0, 1)
    run(s, 1, 1 + SETTLE_WAIT - 0.05, 8, context({ smooth: false, settled: false }))
    expect(s.current).toBeNull()
    run(s, 1 + SETTLE_WAIT, 1 + SETTLE_WAIT + 0.2, 8, context({ smooth: false, settled: false }))
    expect(s.current?.start).toBeGreaterThanOrEqual(1 + SETTLE_WAIT)
    // The same page, the serve in by then: skipped.
    const t = new ZoneTitleState()
    t.receive(zone(), 1, 0, 1)
    t.play(serve(130), 1.8, 0, 1)
    run(t, 1, 1 + STALE_SECONDS + 0.2, 8, context({ smooth: false, settled: false }))
    expect([t.shown, t.skipped['in-play']]).toEqual([0, 1])
    // One freeze longer than STALE_SECONDS: dropped, as for a hidden tab.
    const u = new ZoneTitleState()
    u.receive(zone(), 1, 0, 1)
    u.step(1 + STALE_SECONDS + 0.1, context({ smooth: false, settled: false }))
    expect([u.shown, u.skipped.stale]).toEqual([0, 1])
  })

  it('a stall swallowing both events, the frame drawn before the serve is handled: out at once, unannounced', () => {
    const s = new ZoneTitleState()
    s.receive(zone(), 1, 0, 1)
    // The first frame after the stall starts the title (nothing says the ball is in play)...
    s.step(2.2, context())
    expect(s.current).not.toBeNull()
    // ...then the queued serve is handled: it was put in play before the title began.
    s.play(serve(140), 1.6, 0, 1)
    run(s, 2.21, 3.5, 60, context({ inPlay: true }))
    expect([s.shown, s.announced]).toEqual([1, 0])
    expect(s.log[0]).toMatchObject({ end: 'in-play' })
    expect(s.log[0]!.endedAt! - 2.2).toBeLessThan(TITLE.goneExit + 2 / 60)
  })

  it('the normal reveal is kept: a serve after the title began cuts it short as before, announced', () => {
    const s = new ZoneTitleState()
    s.receive(zone(), 1, 0, 1)
    run(s, 1, 1.4)
    s.play(serve(160), 1.45, 0, 1)
    run(s, 1.4, 3.5, 60, context(), (t, c) => (c.inPlay = t >= 1.35))
    expect([s.shown, s.announced]).toEqual([1, 1])
    expect(s.log[0]!.end).toBe('ball')
  })

  it("the previous game's hits, another court's, or an old epoch's change nothing", () => {
    const s = new ZoneTitleState()
    s.play(serve(100), 0.5, 0, 1) // before this game started
    s.play({ ...serve(130), court: 1 }, 0.9, 0, 1) // another court
    s.receive(zone(), 1, 0, 1)
    run(s, 1, 3.5)
    expect([s.shown, s.announced]).toEqual([1, 1])
    // A new room: the old room's last serve is forgotten.
    const t = new ZoneTitleState()
    t.play(serve(500), 0.5, 0, 1)
    t.receive(zone({ tick: 2 }), 1, 0, 2)
    run(t, 1, 3.5, 60, context({ epoch: 2 }))
    expect([t.shown, t.announced]).toEqual([1, 1])
  })

  it('announced once it has been on a moment, not on its first frame', () => {
    const s = new ZoneTitleState()
    s.receive(zone(), 1, 0, 1)
    s.step(1, context())
    expect([s.shown, s.announced]).toEqual([1, 0])
    run(s, 1, 1 + TITLE.announceAfter + 0.02)
    expect(s.announced).toBe(1)
  })
})

describe('reduced motion and quality', () => {
  it('reduced motion: a plain fade out, decided when it begins', () => {
    const s = new ZoneTitleState()
    s.receive(zone(), 1, 0, 1)
    s.step(1, context({ reduced: true }))
    expect(s.current).toMatchObject({ reduced: true, exitFor: TITLE.reducedExit })
    run(s, 1, 1.4, 60, context({ reduced: false }))
    expect(s.current!.reduced).toBe(true)
  })

  it('what each step draws', () => {
    expect(titleLook('high', false)).toEqual({ glow: true, sweep: true, motion: true })
    expect(titleLook('medium', false)).toEqual({ glow: true, sweep: true, motion: true })
    expect(titleLook('low', false)).toEqual({ glow: false, sweep: false, motion: true })
    for (const tier of ['high', 'medium', 'low'] as const)
      expect(titleLook(tier, true)).toMatchObject({ sweep: false, motion: false })
  })
})

describe('placement: between the HUD and the name tags (measured)', () => {
  /** The band's box for a placement. */
  const box = (p: { top: number; size: number }) => ({
    top: p.top - (p.size * PLACEMENT.band) / 2,
    bottom: p.top + (p.size * PLACEMENT.band) / 2,
  })
  // Measured: the HUD's top stack ends at 96 px (singles) or 104 px (doubles; 124 px in a
  // 960 px wide window); the highest name tag is at 25.4% of the height or lower.
  for (const [w, h, hud] of [
    [960, 540, 96],
    [1280, 720, 96],
    [1280, 720, 104],
    [1366, 768, 104],
    [1440, 900, 96],
    [1920, 1080, 104],
    [1280, 1024, 96],
  ] as const)
    it(`${w}x${h}, HUD ending at ${hud}px: fits, clear of the HUD and every tag`, () => {
      const p = titlePlacement({ width: w, height: h, hudBottom: hud, rem: 16 })
      expect(p.fits).toBe(true)
      const b = box(p)
      expect(b.top).toBeGreaterThanOrEqual(hud + PLACEMENT.hudMargin - 1e-9)
      expect(b.bottom).toBeLessThanOrEqual(0.254 * h - PLACEMENT.tagMargin + 1e-9)
      expect(p.size).toBeGreaterThanOrEqual(PLACEMENT.minSize)
      expect(p.size).toBeLessThanOrEqual(Math.min(0.033 * w, 2.9 * 16) + 1e-9)
    })

  it('the singles minimum (960x540): smaller, but legible', () => {
    const p = titlePlacement({ width: 960, height: 540, hudBottom: 96, rem: 16 })
    expect(p.size).toBeGreaterThan(22)
    expect(p.size).toBeLessThan(24)
  })

  it('no room for a legible title (doubles in a 960x540 window): not drawn', () => {
    expect(titlePlacement({ width: 960, height: 540, hudBottom: 124, rem: 16 }).fits).toBe(false)
  })

  it('large windows: the full size, as before', () => {
    expect(titlePlacement({ width: 1920, height: 1080, hudBottom: 96, rem: 16 }).size).toBeCloseTo(
      46.4,
      9,
    )
  })
})

describe('bounded, and quiet between changes', () => {
  it('pending, de-duplication memory and the log stay bounded', () => {
    const s = new ZoneTitleState()
    for (let i = 0; i < 10; i++) s.receive(zone({ tick: i }), 100, 0, 1)
    expect(s.waiting).toBe(4)
    expect(s.skipped.full).toBe(6)
    for (let i = 0; i < 100; i++) s.receive(zone({ tick: 1000 + i }), 0, 0, 1)
    run(s, 0, 0.1)
    expect(s.log.length).toBeLessThanOrEqual(32)
    // Forgotten after 16 others: in practice never repeated that late.
    expect(s.receive(zone({ tick: 1099 }), 0, 0, 1)).toBe('duplicate')
  })

  it('tells its listeners only when something changes: begin, announce, exit, end', () => {
    const s = new ZoneTitleState()
    const seen: string[] = []
    const off = s.subscribe(() =>
      seen.push(
        !s.current ? 'end' : s.current.out ? 'exit' : s.current.announced ? 'announce' : 'begin',
      ),
    )
    s.receive(zone(), 1, 0, 1)
    run(s, 1, 4)
    expect(seen).toEqual(['begin', 'announce', 'exit', 'end'])
    off()
    expect(s.busy).toBe(false)
  })
})
