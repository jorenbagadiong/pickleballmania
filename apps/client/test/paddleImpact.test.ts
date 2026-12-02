/**
 * Paddle impact (Tezuka Phase D4, src/ball/impact): which server events become an
 * impact (only a confirmed return by the granted athlete), that each is shown once, at
 * its moment, from the server's contact point along the server's launch velocity, how
 * big and bright, the bounded pool, quality and reduced motion, and the GPU resources.
 */
import type { FxMessage } from '@pickleball/shared'
import { describe, expect, it } from 'vitest'
import {
  IMPACT_SECONDS,
  IMPACT_SLOTS,
  IMPACT_TIERS,
  ImpactState,
  MAX_IMPACT_PARTICLES,
  STALE_SECONDS,
  impactConfig,
  impactLook,
  impactSkip,
  tidyImpacts,
} from '../src/ball/impact/impactFx'
import { createImpactResources } from '../src/ball/impact/impactResources'

type Hit = Extract<FxMessage, { kind: 'hit' }>

/** A return by the granted athlete `tz`, as the server sends it. */
function hit(o: Partial<Hit> = {}): Hit {
  return {
    kind: 'hit',
    slot: 0,
    id: 'tz',
    x: 0.4,
    y: 0.9,
    z: 5.2,
    power: 0.4,
    spin: 0,
    perfect: false,
    timing: 0.02,
    jump: false,
    vx: 1,
    vy: 4,
    vz: -12,
    serve: false,
    zone: true,
    tick: 100,
    court: 0,
    ...o,
  }
}
const players = new Set(['tz', 'tz2', 'bob', 'coach'])
const isPlayer = (id: string) => players.has(id)

describe('which events become an impact', () => {
  it('a confirmed return by the granted athlete: yes', () => {
    expect(impactSkip(hit(), isPlayer)).toBeNull()
  })

  it('anything else: no, and says why', () => {
    const cases: [Partial<Hit> | FxMessage, string][] = [
      [{ zone: false }, 'not-zone'], // an ordinary player
      [{ id: 'coach', zone: false }, 'not-zone'], // the coach (never granted)
      [{ serve: true }, 'serve'], // the athlete's own serve
      [{ vx: Number.NaN }, 'invalid'],
      [{ y: Infinity }, 'invalid'],
      [{ vx: 0, vy: 0, vz: 0.1 }, 'invalid'], // no launch to speak of
      [{ id: 'gone' }, 'not-player'],
    ]
    for (const [o, why] of cases)
      expect(impactSkip(hit(o as Partial<Hit>), isPlayer), why).toBe(why)
    const bounce: FxMessage = { kind: 'bounce', x: 0, z: 0, inBounds: true, tick: 1, court: 0 }
    expect(impactSkip(bounce, isPlayer)).toBe('not-hit')
    // An older server's event without the fields: never an impact.
    const old = { ...hit() } as Partial<Hit>
    delete old.zone
    delete old.serve
    expect(impactSkip(old as Hit, isPlayer)).toBe('not-zone')
  })
})

describe('when and where each is shown', () => {
  it('at its moment, once, from the server contact point along the server launch', () => {
    const s = new ImpactState()
    expect(s.receive(hit(), 10, isPlayer)).toBeNull()
    expect(s.step(9.99)).toBe(0) // not yet
    expect(s.step(10)).toBe(1)
    const slot = s.slots.find((x) => x.on)!
    expect([slot.x, slot.y, slot.z]).toEqual([0.4, 0.9, 5.2])
    const n = Math.hypot(1, 4, -12)
    expect(slot.dx).toBeCloseTo(1 / n, 12)
    expect(slot.dy).toBeCloseTo(4 / n, 12)
    expect(slot.dz).toBeCloseTo(-12 / n, 12)
    expect(s.shown).toBe(1)
    // Over after IMPACT_SECONDS, and not shown again.
    expect(s.step(10 + IMPACT_SECONDS - 0.01)).toBe(1)
    expect(s.step(10 + IMPACT_SECONDS + 1e-9)).toBe(0)
    expect(s.step(20)).toBe(0)
    expect(s.shown).toBe(1)
  })

  it('the same hit twice (court, tick, hitter): shown once', () => {
    const s = new ImpactState()
    s.receive(hit(), 10, isPlayer)
    expect(s.receive(hit(), 10, isPlayer)).toBe('duplicate')
    s.step(10)
    expect(s.shown).toBe(1)
    expect(s.skipped.duplicate).toBe(1)
    // Another tick, or another hitter on the same tick, is another hit.
    expect(s.receive(hit({ tick: 101 }), 10.1, isPlayer)).toBeNull()
    expect(s.receive(hit({ id: 'tz2' }), 10.1, isPlayer)).toBeNull()
    expect(s.receive(hit({ court: 1 }), 10.1, isPlayer)).toBeNull()
  })

  it("too late (a hidden or stalled tab): dropped, as the game's other hit effects are", () => {
    const s = new ImpactState()
    s.receive(hit(), 10, isPlayer)
    expect(s.step(10 + STALE_SECONDS + 0.01)).toBe(0)
    expect([s.shown, s.skipped.stale]).toEqual([0, 1])
  })

  it('bounded: at most IMPACT_SLOTS showing, the oldest replaced; the queue too', () => {
    const s = new ImpactState()
    for (let i = 0; i < IMPACT_SLOTS + 2; i++) s.receive(hit({ tick: i }), 10, isPlayer)
    expect(s.step(10)).toBe(IMPACT_SLOTS)
    expect(s.slots).toHaveLength(IMPACT_SLOTS)
    // The newest are the ones showing.
    expect(s.slots.map((x) => x.tick).sort()).toEqual([2, 3, 4])
    for (let i = 0; i < 20; i++) s.receive(hit({ tick: 100 + i }), 50, isPlayer)
    expect(s.waiting).toBeLessThanOrEqual(8)
    expect(s.skipped.full).toBeGreaterThan(0)
    // Logs are bounded.
    for (let i = 0; i < 200; i++) s.receive(hit({ tick: 1000 + i, zone: false }), 60, isPlayer)
    expect(s.log.length).toBeLessThanOrEqual(64)
  })

  it('clear: nothing waiting or showing (another room or court; leaving)', () => {
    const s = new ImpactState()
    s.receive(hit(), 10, isPlayer)
    s.receive(hit({ tick: 101 }), 11, isPlayer)
    s.step(10)
    s.clear()
    expect([s.waiting, s.step(11)]).toEqual([0, 0])
  })

  it('a player gone: their impacts go with them, others stay', () => {
    const s = new ImpactState()
    s.receive(hit(), 10, isPlayer)
    s.receive(hit({ id: 'tz2', tick: 101 }), 10, isPlayer)
    s.receive(hit({ id: 'tz2', tick: 102 }), 12, isPlayer)
    s.step(10)
    s.dropPlayer((id) => id !== 'tz2')
    expect(s.slots.filter((x) => x.on).map((x) => x.id)).toEqual(['tz'])
    expect(s.waiting).toBe(0)
  })

  it("two athletes: each impact is the hitter's own, at their own contact", () => {
    const s = new ImpactState()
    s.receive(hit({ id: 'tz', x: -2, tick: 1 }), 10, isPlayer)
    s.receive(hit({ id: 'tz2', x: 2, tick: 2 }), 10, isPlayer)
    s.step(10)
    const by = Object.fromEntries(s.slots.filter((x) => x.on).map((x) => [x.id, x.x]))
    expect(by).toEqual({ tz: -2, tz2: 2 })
  })
})

describe('a new rally', () => {
  it('an impact already showing survives a new serve and completes normally', () => {
    const s = new ImpactState()
    s.receive(hit({ tick: 100 }), 10, isPlayer)
    expect(s.step(10)).toBe(1)
    // The next serve begins at tick 150, 0.1 s into the impact.
    s.newRally(150)
    for (const t of [10.1, 10.2, 10.3, 10 + IMPACT_SECONDS - 0.01])
      expect(s.step(t), `${t}`).toBe(1)
    const slot = s.slots.find((x) => x.on)!
    expect([slot.tick, slot.start]).toEqual([100, 10]) // the same one, not restarted
    expect(s.step(10 + IMPACT_SECONDS + 1e-9)).toBe(0) // and over at its own time
    expect([s.shown, s.skipped['previous-rally']]).toEqual([1, 0])
  })

  it("the previous rally's waiting impacts are dropped, never shown", () => {
    const s = new ImpactState()
    s.receive(hit({ tick: 100 }), 10.5, isPlayer) // due after the new serve below
    s.receive(hit({ tick: 160 }), 10.6, isPlayer) // the new rally's: kept
    s.step(10)
    s.newRally(150)
    expect(s.waiting).toBe(1)
    for (let t = 10; t <= 12; t += 0.05) s.step(t)
    const shown = s.log.filter((r) => r.shownAt !== null).map((r) => r.tick)
    expect(shown).toEqual([160])
    expect(s.skipped['previous-rally']).toBe(1)
    expect(s.log.find((r) => r.tick === 100)?.skip).toBe('previous-rally')
  })

  it('a previous-rally hit that arrives after the new rally began is refused', () => {
    const s = new ImpactState()
    s.newRally(150)
    expect(s.receive(hit({ tick: 149 }), 10, isPlayer)).toBe('previous-rally')
    expect(s.receive(hit({ tick: 150 }), 10, isPlayer)).toBeNull()
    s.step(10)
    expect(s.shown).toBe(1)
  })

  it('another room or court still drops everything, and forgets the old boundary', () => {
    const s = new ImpactState()
    s.receive(hit({ tick: 100 }), 10, isPlayer)
    s.step(10)
    s.newRally(5000)
    s.clear() // another room: its ticks start again
    expect(s.step(10.1)).toBe(0)
    expect(s.receive(hit({ tick: 7 }), 11, isPlayer)).toBeNull()
  })

  it('the game tidy-up: a serve keeps what shows, a new room or court clears all', () => {
    const s = new ImpactState()
    const watch = { epoch: 1, serving: false }
    const now = { epoch: 1, serving: false, tick: 0 }
    s.receive(hit({ tick: 100 }), 10, isPlayer)
    s.receive(hit({ tick: 101, id: 'tz2' }), 10.3, isPlayer)
    s.step(10)
    // The phase turns to serving at tick 140: tz's impact keeps showing, tz2's waits no more.
    Object.assign(now, { serving: true, tick: 140 })
    tidyImpacts(s, watch, now, isPlayer)
    expect([s.step(10.31), s.waiting]).toEqual([1, 0])
    // Still serving next frame: nothing more happens (only the change of phase counts).
    tidyImpacts(s, watch, now, isPlayer)
    expect(s.step(10.32)).toBe(1)
    // Another room or court (the session's epoch): everything goes at once.
    now.epoch = 2
    tidyImpacts(s, watch, now, isPlayer)
    expect(s.step(10.33)).toBe(0)
  })
})

describe('how it looks', () => {
  it('power sets the size; a jump smash adds to it; a perfect return is brighter', () => {
    const plain = impactLook({ power: 0.3, perfect: false, jump: false })
    const hard = impactLook({ power: 1, perfect: false, jump: false })
    const jump = impactLook({ power: 1, perfect: false, jump: true })
    const perfect = impactLook({ power: 0.3, perfect: true, jump: false })
    expect(hard.size).toBeGreaterThan(plain.size)
    expect(jump.size).toBeGreaterThan(hard.size)
    expect(perfect.bright).toBeGreaterThan(plain.bright)
    expect(perfect.size).toBe(plain.size)
    expect(impactLook({ power: Number.NaN, perfect: false, jump: false }).size).toBe(
      impactLook({ power: 0, perfect: false, jump: false }).size,
    )
  })
})

describe('quality and reduced motion', () => {
  it('fewer particles at each step, within the buffer made once', () => {
    expect(IMPACT_TIERS.high.particles).toBe(MAX_IMPACT_PARTICLES)
    expect(IMPACT_TIERS.high.particles).toBeGreaterThan(IMPACT_TIERS.medium.particles)
    expect(IMPACT_TIERS.medium.particles).toBeGreaterThan(IMPACT_TIERS.low.particles)
  })

  it('reduced motion: nothing flies or expands, at any step', () => {
    for (const t of ['high', 'medium', 'low'] as const)
      expect(impactConfig(t, true)).toEqual({ particles: 0, motion: false, expand: false })
    expect(impactConfig('high', false).expand).toBe(true)
  })
})

describe('GPU resources', () => {
  it('fixed buffers, uniforms written in place, all freed', () => {
    const r = createImpactResources(impactConfig('high', false))
    expect(r.quadGeometry.instanceCount).toBe(IMPACT_SLOTS * 2)
    expect(r.pointGeometry.attributes.aSeed!.count).toBe(IMPACT_SLOTS * MAX_IMPACT_PARTICLES)
    const u = r.quads.uniforms
    expect(r.points.uniforms).toBe(u) // one set for both
    const slot0 = u.uSlot!.value[0]
    const s = new ImpactState()
    s.receive(hit(), 1, isPlayer)
    s.step(1)
    r.set(s.slots, 1.1, 700)
    expect(u.uSlot!.value[0]).toBe(slot0)
    expect(u.uTime!.value).toBe(1.1)
    r.configure(impactConfig('low', true))
    expect([u.uCount!.value, u.uExpand!.value]).toEqual([0, 0])
    const freed: string[] = []
    for (const [k, o] of Object.entries({
      qg: r.quadGeometry,
      q: r.quads,
      pg: r.pointGeometry,
      p: r.points,
    }))
      o.addEventListener('dispose', () => freed.push(k))
    r.dispose()
    expect(freed.sort()).toEqual(['p', 'pg', 'q', 'qg'])
  })
})
