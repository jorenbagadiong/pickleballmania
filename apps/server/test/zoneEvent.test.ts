/**
 * The TEZUKA ZONE title event (Phase D5, packages/shared protocol `kind: 'zone'`): sent
 * once per game start (`GameSimulation.startGame`), naming the seated, connected players
 * who hold the server's grant (`zoneIds`). Never on a new serve, a resume after a pause, a
 * drill change or a reconnect; again for a genuinely new game.
 *
 * The first part drives the simulation directly; the second boots the real server and
 * checks, over WebSockets, that the grant decided on join (developer key, room allowing
 * it) is what puts a player in the event, and that every client in the room gets it once.
 */
import { type Server } from '@colyseus/core'
import { Client, type Room } from '@colyseus/sdk'
import { ClientMsg, FIXED_DT, type FxEvent, ROOM_NAME, ServerMsg } from '@pickleball/shared'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createGameServer } from '../src/app'
import { GameSimulation } from '../src/simulation/GameSimulation'
import { COACH_ID, PracticeSimulation } from '../src/simulation/PracticeSimulation'

type Zone = Extract<FxEvent, { kind: 'zone' }>
const zones = <T extends FxEvent>(fx: T[]) => fx.filter((e): e is T & Zone => e.kind === 'zone')

function seeded(seed = 1): () => number {
  let s = seed
  return () => {
    s = (s * 16807) % 2147483647
    return (s - 1) / 2147483646
  }
}

/** Every event of `n` ticks, each stamped with the tick it was sent on. */
function run(sim: GameSimulation, n: number): (FxEvent & { tick: number })[] {
  const out: (FxEvent & { tick: number })[] = []
  for (let i = 0; i < n; i++) for (const e of sim.step(FIXED_DT)) out.push({ ...e, tick: sim.tick })
  return out
}

function stepUntil(sim: GameSimulation, done: () => boolean, max = 1200) {
  const out: (FxEvent & { tick: number })[] = []
  for (let i = 0; i < max; i++) {
    for (const e of sim.step(FIXED_DT)) out.push({ ...e, tick: sim.tick })
    if (done()) return out
  }
  throw new Error('condition not reached')
}

/** A seated 1v1 (or 2v2) court whose grant is set as the room sets it: before anyone readies. */
function court(names: string[], grant: string[], teamSize: 1 | 2 = 1) {
  const sim = new GameSimulation(teamSize, seeded())
  sim.zoneIds = new Set(grant)
  for (const n of names) sim.addPlayer(n, n)
  return sim
}
const readyAll = (sim: GameSimulation) => {
  for (const id of sim.players.keys()) sim.setReady(id, true)
}

/** Serves wide so the rally ends at once (a fault), and waits for the next serve. */
function playPoint(sim: GameSimulation) {
  const server = sim.serverId as string
  sim.requestServe(server, { ax: 9, az: sideOfServer(sim) * 9 })
  const out = stepUntil(sim, () => sim.phase === 'rally')
  out.push(...stepUntil(sim, () => sim.phase === 'serving'))
  return out
}
const sideOfServer = (sim: GameSimulation) =>
  (sim.players.get(sim.serverId as string)?.slot ?? 0) === 0 ? -1 : 1

describe('the zone event in the simulation', () => {
  it('is sent once when a game starts, naming the granted athlete', () => {
    const sim = court(['tz', 'bob'], ['tz'])
    expect(run(sim, 30).filter((e) => e.kind === 'zone')).toEqual([])
    readyAll(sim)
    expect(sim.phase).toBe('serving')
    const fx = run(sim, 5)
    expect(zones(fx)).toEqual([{ kind: 'zone', ids: ['tz'], tick: 1 + 30 }])
    // Nothing more through several points (each a new serve).
    const later = [...playPoint(sim), ...playPoint(sim), ...playPoint(sim), ...run(sim, 120)]
    expect(zones(later)).toEqual([])
  })

  it('is never sent without a granted athlete seated', () => {
    for (const grant of [[], ['ghost'], ['spectator']]) {
      const sim = court(['tz', 'bob'], grant)
      readyAll(sim)
      const fx = [...run(sim, 5), ...playPoint(sim)]
      expect(zones(fx), JSON.stringify(grant)).toEqual([])
    }
  })

  it('two granted athletes share one event (doubles), in seat order', () => {
    // Join order fills the teams in turn: a (team 0), t1 (team 1), b (team 0), t2 (team 1).
    const sim = court(['a', 't1', 'b', 't2'], ['t2', 't1'], 2)
    readyAll(sim)
    const fx = run(sim, 3)
    expect(zones(fx)).toHaveLength(1)
    expect(zones(fx)[0]!.ids).toEqual(['t1', 't2'])
    // On opposite teams: still one.
    const other = court(['t1', 't2', 'a', 'b'], ['t1', 't2'], 2)
    readyAll(other)
    expect(zones(run(other, 3)).map((e) => e.ids)).toEqual([['t1', 't2']])
  })

  it('not on a pause and resume (a reconnect), nor on the serves after it', () => {
    const sim = court(['tz', 'bob'], ['tz'])
    readyAll(sim)
    run(sim, 3)
    sim.setConnected('tz', false)
    expect(sim.phase).toBe('paused')
    const paused = run(sim, 30)
    sim.setConnected('tz', true)
    expect(sim.phase).toBe('serving')
    expect(zones([...paused, ...run(sim, 30), ...playPoint(sim)])).toEqual([])
  })

  it('again for a genuinely new game: back from the lobby, and a rematch', () => {
    const sim = court(['tz', 'bob'], ['tz'])
    readyAll(sim)
    const first = zones(run(sim, 3))
    // Bob returns to the lobby, then readies again: a new game.
    sim.setReady('bob', false)
    expect(sim.phase).toBe('lobby')
    expect(zones(run(sim, 10))).toEqual([])
    sim.setReady('bob', true)
    const second = zones(run(sim, 3))
    // The game is won, then everyone wants a rematch.
    const s = sim as unknown as { gameWinner: number | null; enterGameOver(): void }
    s.gameWinner = 0
    s.enterGameOver()
    expect(sim.phase).toBe('gameOver')
    sim.setReady('tz', true)
    expect(zones(run(sim, 10))).toEqual([]) // not everyone yet
    sim.setReady('bob', true)
    const third = zones(run(sim, 3))
    const all = [...first, ...second, ...third]
    expect(all.map((e) => e.ids)).toEqual([['tz'], ['tz'], ['tz']])
    expect(new Set(all.map((e) => e.tick)).size).toBe(3)
  })

  it('names only connected athletes (the next game of a match starting with one dropped)', () => {
    const sim = court(['t1', 'a', 't2', 'b'], ['t1', 't2'], 2)
    readyAll(sim)
    run(sim, 3)
    const s = sim as unknown as { gameWinner: number | null; enterGameOver(): void }
    s.gameWinner = 1
    s.enterGameOver()
    sim.setConnected('t2', false)
    sim.nextGame()
    expect(zones(run(sim, 3)).map((e) => e.ids)).toEqual([['t1']])
  })

  it('training: once when it starts, never for the coach, nor on a drill change', () => {
    const sim = new PracticeSimulation(seeded())
    sim.zoneIds = new Set(['tz'])
    sim.addPlayer('tz', 'Tezuka')
    expect(sim.phase).toBe('serving')
    const fx = run(sim, 240)
    expect(zones(fx).map((e) => e.ids)).toEqual([['tz']])
    for (const drill of ['serve', 'rally', 'machine']) {
      sim.setDrill({ drill, level: 'medium' })
      expect(zones(run(sim, 200)), drill).toEqual([])
    }
    expect(zones(fx)[0]!.ids).not.toContain(COACH_ID)
  })

  it('training as an ordinary player: none', () => {
    const sim = new PracticeSimulation(seeded())
    sim.addPlayer('bob', 'Bob')
    expect(zones(run(sim, 240))).toEqual([])
  })
})

// ------------------------------------------------------------------ real network

const PORT = 26070 + Math.floor(Math.random() * 200)
const URL = `http://127.0.0.1:${PORT}`
const KEY = 'test-dev-key-0123456789'
let server: Server
const before = process.env.PICKLEBALL_DEV_KEY

beforeAll(async () => {
  process.env.PICKLEBALL_DEV_KEY = KEY
  server = createGameServer({ allowedOrigins: [] })
  await server.listen(PORT, '127.0.0.1')
})
afterAll(async () => {
  await server.gracefullyShutdown(false)
  if (before === undefined) delete process.env.PICKLEBALL_DEV_KEY
  else process.env.PICKLEBALL_DEV_KEY = before
})

type ZoneMsg = Zone & { tick: number; court: number }
/** Joins and records every zone event this client receives, from the moment it joins. */
async function listen(join: Promise<Room>) {
  const room = await join
  const got: ZoneMsg[] = []
  room.onMessage(ServerMsg.fx, (e: FxEvent & { tick: number; court: number }) => {
    if (e.kind === 'zone') got.push(e as ZoneMsg)
  })
  for (const t of [ServerMsg.cheats, ServerMsg.zoneDebug]) room.onMessage(t, () => undefined)
  return { room, got }
}
async function waitFor(check: () => boolean, label: string, timeoutMs = 5000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for: ${label}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}
const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms))
const phaseOf = (room: Room) => (room.state as unknown as { phase: string }).phase

describe('the zone event over the network', () => {
  it('reaches the athlete, the opponent and a spectator once, the same event; not on a reconnect; again after the lobby', async () => {
    const tClient = new Client(URL)
    const t = await listen(
      tClient.create(ROOM_NAME, { nickname: 'Tezuka', devPerks: true, devKey: KEY }),
    )
    const bob = await listen(new Client(URL).joinById(t.room.roomId, { nickname: 'Bob' }))
    const eve = await listen(new Client(URL).joinById(t.room.roomId, { nickname: 'Eve' }))
    t.room.send(ClientMsg.ready, { ready: true })
    bob.room.send(ClientMsg.ready, { ready: true })
    await waitFor(() => [t, bob, eve].every((c) => c.got.length === 1), 'everyone told')
    const [e] = t.got
    expect(e).toMatchObject({ kind: 'zone', ids: [t.room.sessionId], court: 0 })
    for (const c of [bob, eve]) expect(c.got).toEqual(t.got)

    // A reconnect mid-game: the game resumes, nothing is sent again.
    const token = t.room.reconnectionToken
    t.room.reconnection.enabled = false
    t.room.connection.close()
    await waitFor(() => phaseOf(bob.room) === 'paused', 'paused')
    const back = await listen(tClient.reconnect(token))
    await waitFor(() => phaseOf(bob.room) === 'serving', 'resumed')
    await settle()
    expect([back.got.length, bob.got.length, eve.got.length]).toEqual([0, 1, 1])

    // Back to the lobby and ready again: a new game, a new event.
    bob.room.send(ClientMsg.ready, { ready: false })
    await waitFor(() => phaseOf(bob.room) === 'lobby', 'lobby')
    bob.room.send(ClientMsg.ready, { ready: true })
    back.room.send(ClientMsg.ready, { ready: true })
    await waitFor(() => bob.got.length === 2 && eve.got.length === 2, 'told again')
    expect(bob.got[1]!.tick).toBeGreaterThan(bob.got[0]!.tick)
    expect(bob.got[1]!.ids).toEqual([back.room.sessionId])
    expect(back.got).toEqual([bob.got[1]])
    for (const r of [back.room, bob.room, eve.room]) await r.leave(true)
  }, 30000)

  it('no event without the grant: the name alone, a wrong key, or a room not allowing it', async () => {
    for (const options of [
      { nickname: 'Tezuka', devPerks: true },
      { nickname: 'Tezuka', devPerks: true, devKey: `${KEY}x` },
      { nickname: 'Tezuka', devKey: KEY },
    ]) {
      const t = await listen(new Client(URL).create(ROOM_NAME, options))
      const bob = await listen(new Client(URL).joinById(t.room.roomId, { nickname: 'Bob' }))
      t.room.send(ClientMsg.ready, { ready: true })
      bob.room.send(ClientMsg.ready, { ready: true })
      await waitFor(() => phaseOf(bob.room) === 'serving', 'game started')
      await settle()
      expect([t.got, bob.got], JSON.stringify({ ...options, devKey: '…' })).toEqual([[], []])
      for (const r of [t.room, bob.room]) await r.leave(true)
    }
  }, 30000)

  it('training with the key: the trainee is told as it starts; without it, never', async () => {
    const t = await listen(
      new Client(URL).create(ROOM_NAME, { nickname: 'Tezuka', practice: true, devKey: KEY }),
    )
    await waitFor(() => t.got.length === 1, 'told in training')
    expect(t.got[0]!.ids).toEqual([t.room.sessionId])
    t.room.send(ClientMsg.practice, { drill: 'serve', level: 'easy' })
    await settle(800)
    expect(t.got).toHaveLength(1)
    const bob = await listen(new Client(URL).create(ROOM_NAME, { nickname: 'Bob', practice: true }))
    await waitFor(() => phaseOf(bob.room) === 'rally', 'training runs')
    expect(bob.got).toEqual([])
    for (const r of [t.room, bob.room]) await r.leave(true)
  }, 20000)
})
