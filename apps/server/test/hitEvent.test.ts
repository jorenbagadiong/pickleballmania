/**
 * The `hit` event's D4 metadata (packages/shared protocol): the launch velocity the
 * server computed, whether it was a serve, and whether the hitter holds the TEZUKA
 * grant (`zoneIds`). Event data only: these tests also pin down that nothing is sent
 * for a swing that did not launch the ball.
 */
import { COURT, FIXED_DT, type FxEvent } from '@pickleball/shared'
import { describe, expect, it } from 'vitest'
import { GameSimulation, type SimPlayer } from '../src/simulation/GameSimulation'
import { COACH_ID, PracticeSimulation } from '../src/simulation/PracticeSimulation'

type Hit = Extract<FxEvent, { kind: 'hit' }>

function seeded(seed = 1): () => number {
  let s = seed
  return () => {
    s = (s * 16807) % 2147483647
    return (s - 1) / 2147483646
  }
}

/** A 1v1 match, ready to serve; `zone` are the granted athletes (as the room sets them). */
function match(zone: string[] = []) {
  const sim = new GameSimulation(1, seeded())
  const a = sim.addPlayer('a', 'Alice') as SimPlayer
  const b = sim.addPlayer('b', 'Bob') as SimPlayer
  sim.setReady('a', true)
  sim.setReady('b', true)
  const grant = new Set(zone)
  sim.zoneIds = grant
  return { sim, a, b, grant }
}

function stepUntil(sim: GameSimulation, done: (fx: FxEvent[]) => boolean, max = 600): FxEvent[] {
  const all: FxEvent[] = []
  for (let i = 0; i < max; i++) {
    const fx = sim.step(FIXED_DT)
    all.push(...fx)
    if (done(fx)) return all
  }
  throw new Error('condition not reached')
}

const hits = (fx: FxEvent[]) => fx.filter((e): e is Hit => e.kind === 'hit')

/** The ball's velocity right now. */
const velocity = (sim: GameSimulation) => ({ vx: sim.ball.vx, vy: sim.ball.vy, vz: sim.ball.vz })

interface Launch {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
}
/** Records every launch the simulation makes, exactly as `launch` is given it. */
function recordLaunches(sim: GameSimulation): Launch[] {
  const out: Launch[] = []
  const s = sim as unknown as { launch(from: Launch, v: { x: number; y: number; z: number }): void }
  const launch = s.launch.bind(sim)
  s.launch = (from, v) => {
    out.push({ x: from.x, y: from.y, z: from.z, vx: v.x, vy: v.y, vz: v.z })
    launch(from, v)
  }
  return out
}

/** Past the two-bounce stage, a ball floating toward Bob, unbounced (a legal volley at -4). */
function volleyChance(zone: string[], bobZ = -4, ball = { y: 1.4, dz: 0.8, vy: 0.5, vz: -2 }) {
  const m = match(zone)
  m.sim.requestServe('a', { ax: -1.5, az: -4.5 })
  stepUntil(m.sim, (fx) => fx.some((e) => e.kind === 'bounce'))
  const tracker = (m.sim as unknown as { rally: { onHit(s: 0 | 1): void } }).rally
  tracker.onHit(1)
  tracker.onHit(0)
  m.b.x = 0
  m.b.z = bobZ
  Object.assign(m.sim.ball, {
    x: 0.2,
    y: ball.y,
    z: bobZ + ball.dz,
    vx: 0,
    vy: ball.vy,
    vz: ball.vz,
  })
  ;(m.sim as unknown as { history: unknown[] }).history.length = 0
  return m
}

describe('the hit event carries what the server launched', () => {
  it('a return: exactly the launch the server made (velocity and contact), not a serve', () => {
    const { sim } = volleyChance([])
    const launches = recordLaunches(sim)
    sim.requestSwing('b', { ax: 0, az: 4, power: 0.35, viewTick: sim.tick })
    const fx = stepUntil(sim, () => sim.lastHitSlot === 1, 20)
    const [e, ...more] = hits(fx)
    expect(more).toEqual([])
    expect(launches).toHaveLength(1)
    const l = launches[0]!
    expect(e).toMatchObject({ id: 'b', slot: 1, serve: false, zone: false })
    expect([e!.vx, e!.vy, e!.vz, e!.x, e!.y, e!.z]).toEqual([l.vx, l.vy, l.vz, l.x, l.y, l.z])
    // A real shot back over the net (Bob is on -z).
    expect(e!.vz).toBeGreaterThan(0)
  })

  it('a serve: exactly the launch the server made, flagged as a serve', () => {
    const { sim } = match()
    const launches = recordLaunches(sim)
    sim.requestServe('a', { ax: -1.5, az: -4.5 })
    const launched = velocity(sim)
    const [e] = hits(sim.step(FIXED_DT))
    expect(e).toMatchObject({ id: 'a', serve: true, zone: false, ...launched })
    expect([e!.vx, e!.vy, e!.vz]).toEqual([launches[0]!.vx, launches[0]!.vy, launches[0]!.vz])
  })

  it('every hit and serve in a played rally has finite velocity and both flags', () => {
    const { sim } = match()
    sim.requestServe('a', { ax: -1.5, az: -4.5 })
    const fx = [...stepUntil(sim, () => sim.phase === 'pointOver', 600)]
    for (const e of hits(fx)) {
      for (const k of ['vx', 'vy', 'vz'] as const) expect(Number.isFinite(e[k])).toBe(true)
      expect(typeof e.serve).toBe('boolean')
      expect(typeof e.zone).toBe('boolean')
    }
  })
})

describe("zone: only the server's TEZUKA grant", () => {
  it("a granted athlete's return and serve carry zone; nobody else's does", () => {
    const r = volleyChance(['b'])
    r.sim.requestSwing('b', { ax: 0, az: 4, power: 0.35, viewTick: r.sim.tick })
    const rf = stepUntil(r.sim, () => r.sim.lastHitSlot === 1, 20)
    expect(hits(rf)[0]).toMatchObject({ id: 'b', zone: true, serve: false })

    const s = match(['a'])
    s.sim.requestServe('a', { ax: -1.5, az: -4.5 })
    expect(hits(s.sim.step(FIXED_DT))[0]).toMatchObject({ id: 'a', zone: true, serve: true })

    // Granted someone else: Bob's own return is not theirs.
    const o = volleyChance(['a'])
    o.sim.requestSwing('b', { ax: 0, az: 4, power: 0.35, viewTick: o.sim.tick })
    const of = stepUntil(o.sim, () => o.sim.lastHitSlot === 1, 20)
    expect(hits(of)[0]).toMatchObject({ id: 'b', zone: false })
  })

  it('follows the grant as the room keeps it: gone once it is revoked (a departure)', () => {
    const m = volleyChance(['b'])
    m.grant.delete('b')
    m.sim.requestSwing('b', { ax: 0, az: 4, power: 0.35, viewTick: m.sim.tick })
    const fx = stepUntil(m.sim, () => m.sim.lastHitSlot === 1, 20)
    expect(hits(fx)[0]).toMatchObject({ id: 'b', zone: false })
  })

  it('the name plays no part: a player called Tezuka without the grant gets no zone', () => {
    const sim = new GameSimulation(1, seeded())
    sim.addPlayer('a', 'Alice')
    sim.addPlayer('t', 'Tezuka')
    sim.setReady('a', true)
    sim.setReady('t', true)
    sim.requestServe('a', { ax: -1.5, az: -4.5 })
    const fx = stepUntil(sim, () => sim.phase === 'pointOver', 600)
    for (const e of hits(fx)) expect(e.zone).toBe(false)
  })
})

describe('no hit event without a launch', () => {
  it('a swing with nothing in reach', () => {
    const { sim, b } = volleyChance(['b'])
    b.x = 2.5 // the ball floats down the middle, out of reach
    sim.requestSwing('b', { ax: 0, az: 4, power: 0.35, viewTick: sim.tick })
    const fx = stepUntil(sim, () => sim.phase === 'pointOver', 400)
    expect(hits(fx).filter((e) => e.id === 'b')).toEqual([])
  })

  it('a late swing, once the ball has gone', () => {
    const { sim, b } = match(['b'])
    sim.requestServe('a', { ax: -1.5, az: -4.5 })
    stepUntil(sim, (fx) => fx.some((e) => e.kind === 'bounce'))
    b.x = sim.ball.x + sim.ball.vx * 0.1
    b.z = sim.ball.z + sim.ball.vz * 0.1
    stepUntil(sim, () => Math.hypot(sim.ball.x - b.x, sim.ball.z - b.z) > 1.9 && sim.ball.z < b.z)
    for (let i = 0; i < 20; i++) sim.step(FIXED_DT)
    sim.requestSwing('b', { ax: 0, az: 4, power: 0.35 })
    const fx = sim.phase === 'rally' ? stepUntil(sim, () => sim.phase !== 'rally', 400) : []
    expect(hits(fx).filter((e) => e.id === 'b')).toEqual([])
    expect(sim.lastHitSlot).toBe(0)
  })

  it('a kitchen fault: the point ends, and no hit is sent', () => {
    const { sim } = volleyChance(['b'], -1.5)
    sim.requestSwing('b', { ax: 0, az: 4, power: 0.35, viewTick: sim.tick })
    const fx = stepUntil(sim, () => sim.phase === 'pointOver', 20)
    expect(sim.lastRally?.reason).toBe('Kitchen fault')
    expect(hits(fx)).toEqual([])
  })

  it('waiting for the bounce: nothing until the ball is actually hit, then exactly one', () => {
    const { sim } = volleyChance(['b'], -1.8, { y: 0.3, dz: 0.5, vy: -2, vz: -0.5 })
    sim.requestSwing('b', { ax: 0, az: 4, power: 0.35, viewTick: sim.tick })
    const before = velocity(sim)
    const waited = sim.step(FIXED_DT)
    expect(hits(waited)).toEqual([]) // still waiting
    expect(sim.ball.vz).toBeCloseTo(before.vz, 6) // and the ball was not launched
    const fx = stepUntil(sim, () => sim.lastHitSlot === 1, 30)
    expect(hits(fx)).toHaveLength(1)
  })

  it('a two-bounce wait on a serve: no hit event', () => {
    const { sim, b } = match(['b'])
    sim.requestServe('a', { ax: -1.5, az: -4.5 })
    stepUntil(sim, () => sim.ball.z < -2.5 && sim.ball.y < 1.2)
    b.x = sim.ball.x
    b.z = sim.ball.z - 0.8
    sim.requestSwing('b', { ax: 0, az: 4, power: 0.35, viewTick: sim.tick })
    expect(hits(sim.step(FIXED_DT))).toEqual([])
  })

  it('a second click in the same swing does not send a second hit', () => {
    const { sim } = volleyChance(['b'])
    sim.requestSwing('b', { ax: 0, az: 4, power: 0.35, viewTick: sim.tick })
    sim.requestSwing('b', { ax: 0, az: 4, power: 0.35, viewTick: sim.tick })
    const fx = stepUntil(sim, () => sim.lastHitSlot === 1, 20)
    for (let i = 0; i < 20; i++) fx.push(...sim.step(FIXED_DT))
    expect(hits(fx).filter((e) => e.id === 'b')).toHaveLength(1)
  })
})

describe('training: the coach never carries zone', () => {
  function training(drill: 'machine' | 'rally') {
    const sim = new PracticeSimulation(seeded())
    sim.addPlayer('me', 'Tezuka')
    // As the room does in training: the trainee holds the grant.
    sim.zoneIds = new Set(['me'])
    sim.step(FIXED_DT)
    sim.setDrill({ drill, level: 'easy' })
    sim.step(FIXED_DT)
    return sim
  }

  it("the machine's feed: its launch velocity, not a serve, not zone", () => {
    const sim = training('machine')
    const fx = stepUntil(sim, (f) => f.some((e) => e.kind === 'hit'), 400)
    const feed = hits(fx).find((e) => e.id === COACH_ID)!
    expect(feed).toMatchObject({ serve: false, zone: false })
    // Launched from the coach's side toward the trainee (+z).
    expect(feed.vz).toBeGreaterThan(0)
    expect(Number.isFinite(feed.vx + feed.vy + feed.vz)).toBe(true)
  })

  it('the coach on court (rally drill): its serves and returns carry no zone', () => {
    const sim = training('rally')
    const me = sim.players.get('me')!
    const fx: FxEvent[] = []
    const enough = () =>
      hits(fx).some((e) => e.id === COACH_ID && e.serve) &&
      hits(fx).filter((e) => e.id === COACH_ID && !e.serve).length >= 2
    for (let t = 0; t < 60 && !enough(); t += FIXED_DT) {
      if (sim.phase === 'serving' && sim.serverId === 'me')
        sim.requestServe('me', { ax: -Math.sign(me.x) * 2, az: -4.6, spin: 0 })
      if (sim.phase === 'rally' && sim.lastHitSlot === 1) {
        me.x += Math.max(-0.1, Math.min(0.1, sim.ball.x - me.x))
        me.z = COURT.halfLength - 0.5
        // Once the coach has returned twice, let the ball go: the rally ends and the coach
        // serves the next one (the serving side alternates in this drill).
        const returned = hits(fx).filter((e) => e.id === COACH_ID && !e.serve).length
        if (returned < 2 && sim.ballBounced && sim.ball.z > 5.2)
          sim.requestSwing('me', { ax: 0, az: -4.5, power: 0.35, spin: 0, viewTick: sim.tick })
      }
      fx.push(...sim.step(FIXED_DT))
    }
    const coach = hits(fx).filter((e) => e.id === COACH_ID)
    expect(enough()).toBe(true)
    for (const e of coach) expect(e.zone).toBe(false)
    // The trainee's own returns do carry it (the grant is theirs).
    for (const e of hits(fx).filter((h) => h.id === 'me' && !h.serve)) expect(e.zone).toBe(true)
  })
})
