/**
 * Paddle impact (Tezuka Phase D4, apps/client/src/ball/impact), through the `?e2e` debug
 * hook (read-only): every impact is checked against the server's own `hit` events as the
 * page received them (`fxLog()`, recorded independently of the effect), and the events'
 * launch velocity against the ball the server then replicated (`ballLog()`).
 *
 * - **Only a confirmed return by the granted athlete:** never a missed swing, the coach,
 *   an ordinary player or a serve.
 * - **No private model needed:** the effect doesn't depend on the body.
 */
import { type Browser, type Page, expect, test } from '@playwright/test'
import { createRequire } from 'node:module'
import path from 'node:path'
import { E2E_DEV_KEY } from '../playwright.config'

interface Room {
  sessionId: string
  roomId: string
  send(type: string, msg: unknown): void
  onMessage(type: string, cb: (m: unknown) => void): void
  leave(consented?: boolean): Promise<unknown>
}
/** Bots don't draw anything: they take the room's messages and do nothing with them. */
const quiet = (r: Room) => {
  for (const type of ['fx', 'cheats', 'zoneDebug']) r.onMessage(type, () => undefined)
  return r
}
const { Client } = createRequire(path.resolve('apps/client/package.json'))('@colyseus/sdk') as {
  Client: new (url: string) => {
    create(name: string, o: object): Promise<Room>
    joinById(code: string, o: object): Promise<Room>
  }
}

test.beforeEach(async ({ browser }) => {
  for (const context of browser.contexts()) await context.close()
})

interface RawHit {
  kind: string
  id: string
  tick: number
  court: number
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  serve: boolean
  zone: boolean
  at: number
}
interface Record_ {
  id: string
  court: number
  tick: number
  at: number
  shownAt: number | null
  skip: string | null
  x: number
  y: number
  z: number
  dx: number
  dy: number
  dz: number
}
interface ImpactView {
  impacts: {
    tier: string
    reducedMotion: boolean
    active: number
    shown: number
    draws: number
    particles: number
    skipped: Record<string, number>
    log: Record_[]
  }[]
  mounted: number
  disposed: number
  at: number
}
type PB = {
  fxLog(): RawHit[]
  paddleImpact(): ImpactView
  ballLog(): Record<string, { vx: number; vy: number; vz: number; visible: boolean; held: boolean }>
  state(): {
    phase: string
    tick: number
    lastHitSlot: number
    players: {
      id: string
      nickname: string
      slot: number
      x: number
      z: number
      swingSeq: number
    }[]
    ball: { x: number; y: number; z: number; bounced: boolean; mustBounce: boolean }
  } | null
  ui(): { sessionId: string; phase: string; serverId: string | null; receiverId: string | null }
  serverUrl: string
  camera(): { x: number; y: number; z: number } | null
  project(x: number, z: number): { x: number; y: number } | null
}
const pb = <T>(page: Page, fn: (p: PB) => T) =>
  page.evaluate(
    (src) => new Function('p', `return (${src})(p)`)((window as unknown as { __PB__: PB }).__PB__),
    fn.toString(),
  ) as Promise<T>

async function open(browser: Browser, url: string) {
  const context = await browser.newContext()
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await page.goto(url)
  return { context, page, errors }
}

/** Swings (Space) as a player would once the ball is in reach, as e2e/tezukaZone does. */
async function autoSwing(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __PB__: PB }
    let last = 0
    setInterval(() => {
      const st = w.__PB__.state()
      const me = st?.players.find((p) => p.id === w.__PB__.ui().sessionId)
      if (!st || !me || st.phase !== 'rally' || st.lastHitSlot === me.slot) return
      const legal = !st.ball.mustBounce || st.ball.bounced
      const near = Math.hypot(st.ball.x - me.x, st.ball.z - me.z) < 1.2 && st.ball.y < 2
      if (legal && near && performance.now() - last > 600) {
        last = performance.now()
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', cancelable: true }))
        window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', cancelable: true }))
      }
    }, 4)
  })
}

/** Points the mouse at a spot on the court once the camera has stopped moving. */
async function aimAt(page: Page, x: number, z: number) {
  await expect
    .poll(
      async () => {
        const a = await pb(page, (p) => p.camera())
        await page.waitForTimeout(100)
        const b = await pb(page, (p) => p.camera())
        return a && b ? Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) : 1
      },
      { timeout: 10_000 },
    )
    .toBeLessThan(0.005)
  const s = await page.evaluate(
    ([x, z]) => (window as unknown as { __PB__: PB }).__PB__.project(x!, z!),
    [x, z],
  )
  if (s) await page.mouse.move(s.x, s.y)
}

const same = (a: { court: number; tick: number; id: string }, b: typeof a) =>
  a.court === b.court && a.tick === b.tick && a.id === b.id

/**
 * The impacts drawn in one view against the server's hits that view received: each
 * impact is one confirmed return by a granted athlete, at its contact point, along its
 * launch velocity, shown once; every such return was shown; nothing else ever was.
 */
function checkImpacts(who: string, raw: RawHit[], view: ImpactView) {
  const hits = raw.filter((e) => e.kind === 'hit')
  const info = view.impacts[0]!
  const shown = info.log.filter((r) => r.shownAt !== null)
  for (const r of shown) {
    const e = hits.find((h) => same(h, r))
    expect(e, `${who}: an impact with no server hit: ${JSON.stringify(r)}`).toBeDefined()
    expect([e!.zone, e!.serve], `${who}: shown for a hit that isn't a granted return`).toEqual([
      true,
      false,
    ])
    expect([r.x, r.y, r.z], `${who}: not at the server's contact point`).toEqual([e!.x, e!.y, e!.z])
    const n = Math.hypot(e!.vx, e!.vy, e!.vz)
    expect(r.dx).toBeCloseTo(e!.vx / n, 9)
    expect(r.dy).toBeCloseTo(e!.vy / n, 9)
    expect(r.dz).toBeCloseTo(e!.vz / n, 9)
  }
  const keys = shown.map((r) => `${r.court}:${r.tick}:${r.id}`)
  expect(new Set(keys).size, `${who}: an impact shown twice`).toBe(keys.length)
  for (const e of hits) {
    const drawn = shown.some((r) => same(r, e))
    if (e.zone && !e.serve) {
      // Shown, once its moment has come (allow for the last one still waiting).
      if (e.at < view.at - 0.2) expect(drawn, `${who}: a granted return not shown`).toBe(true)
    } else
      expect(drawn, `${who}: shown for ${e.serve ? 'a serve' : 'an ungranted hit'}`).toBe(false)
  }
  return shown.length
}

/** The hit's launch velocity against the ball the server replicated right after it. */
function checkVelocity(
  who: string,
  hits: RawHit[],
  log: Record<string, { vx: number; vy: number; vz: number; visible: boolean; held: boolean }>,
) {
  let checked = 0
  for (const e of hits) {
    const after = Object.keys(log)
      .map(Number)
      .filter((t) => t >= e.tick && t <= e.tick + 4)
      .sort((a, b) => a - b)[0]
    if (after === undefined) continue
    const b = log[after]!
    const dt = (after - e.tick + 1) / 60
    // Up to one wire step (1 cm/s) apart, plus what gravity and the spin or zone pull
    // (under 6 m/s²) change over the ticks between.
    expect(Math.abs(b.vx - e.vx), `${who} vx tick ${e.tick}`).toBeLessThan(0.02 + 6 * dt)
    expect(Math.abs(b.vz - e.vz), `${who} vz tick ${e.tick}`).toBeLessThan(0.02 + 6 * dt)
    expect(Math.abs(b.vy - e.vy), `${who} vy tick ${e.tick}`).toBeLessThan(0.02 + 9.81 * dt)
    checked++
  }
  return checked
}

/** Particles at each quality step (impactFx.ts). */
const PARTICLES: Record<string, number> = { high: 24, medium: 14, low: 6 }

test('training: one impact per confirmed return, from the server hit; none for a miss or the coach', async ({
  browser,
}) => {
  test.setTimeout(150_000)
  const t = await open(browser, '/?e2e=1')
  await t.page.getByTestId('nickname').fill('Tezuka')
  await t.page.getByTestId('dev-key').fill(E2E_DEV_KEY)
  await t.page.getByTestId('practice').click()
  await expect.poll(async () => (await pb(t.page, (p) => p.paddleImpact())).impacts.length).toBe(1)
  await pb(t.page, (p) => (p.fxLog(), p.ballLog(), 0))
  const me = await pb(t.page, (p) => p.ui().sessionId)

  // Missed swings: with the ball nowhere near, the server sees the swings (the swing
  // count goes up) and sends no hit, and nothing is drawn.
  const seq0 = await pb(t.page, (p) => p.state()!.players.find((q) => q.slot === 0)!.swingSeq)
  for (let i = 0; i < 3; i++) {
    await expect
      .poll(async () =>
        pb(t.page, (p) => {
          const s = p.state()!
          const m = s.players.find((q) => q.slot === 0)!
          return Math.hypot(s.ball.x - m.x, s.ball.z - m.z) > 4
        }),
      )
      .toBe(true)
    await t.page.keyboard.press('Space')
    await t.page.waitForTimeout(700)
  }
  const seq1 = await pb(t.page, (p) => p.state()!.players.find((q) => q.slot === 0)!.swingSeq)
  expect(seq1, 'the swings reached the server').not.toBe(seq0)
  const early = await pb(t.page, (p) => p.fxLog())
  expect(early.filter((e) => e.kind === 'hit' && e.id === me)).toEqual([])
  expect((await pb(t.page, (p) => p.paddleImpact())).impacts[0]!.shown).toBe(0)

  // Now returns: swing as the ball comes.
  await autoSwing(t.page)
  let sawDraw: { draws: number; particles: number; tier: string } | null = null
  for (let i = 0; i < 1500; i++) {
    const v = await pb(t.page, (p) => p.paddleImpact())
    const i0 = v.impacts[0]!
    if (i0.active > 0) sawDraw = { draws: i0.draws, particles: i0.particles, tier: i0.tier }
    if (i0.shown >= 4 && sawDraw) break
    await t.page.waitForTimeout(30)
  }
  await t.page.waitForTimeout(1300) // the last one's moment
  const raw = await pb(t.page, (p) => p.fxLog())
  const view = await pb(t.page, (p) => p.paddleImpact())
  const mine = raw.filter((e) => e.kind === 'hit' && e.id === me)
  const coach = raw.filter((e) => e.kind === 'hit' && e.id !== me)
  expect(mine.length, 'no returns made').toBeGreaterThanOrEqual(4)
  expect(coach.length).toBeGreaterThanOrEqual(1)
  // The server's flags: the athlete's returns carry the grant; the coach's hits never do.
  for (const e of mine) expect([e.zone, e.serve]).toEqual([true, false])
  for (const e of coach) expect(e.zone).toBe(false)
  expect(checkImpacts('Tezuka', raw, view)).toBe(mine.length)
  // Each of the coach's hits was turned away for the reason it should be.
  for (const e of coach) {
    const r = view.impacts[0]!.log.find((x) => same(x, e))
    expect(r?.skip, `coach hit at tick ${e.tick}`).toBe('not-zone')
  }
  // Drawn while showing: two draws, the step's particles.
  expect(sawDraw).not.toBeNull()
  expect([sawDraw!.draws, sawDraw!.particles]).toEqual([2, PARTICLES[sawDraw!.tier]])
  // The launch velocity is the ball's: as the server then replicated it.
  const log = await pb(t.page, (p) => p.ballLog())
  expect(checkVelocity('Tezuka', mine, log)).toBeGreaterThanOrEqual(2)

  // Leaving frees everything.
  await t.page.getByTestId('hud-leave').click()
  await expect(t.page.getByTestId('nickname')).toBeVisible({ timeout: 10_000 })
  const after = await pb(t.page, (p) => p.paddleImpact())
  expect(after.impacts).toEqual([])
  expect(after.mounted).toBeGreaterThan(0)
  expect(after.disposed).toBe(after.mounted)
  expect(t.errors, t.errors.join('\n')).toEqual([])
  await t.context.close()
})

test('an ordinary player: hits as ever, no impact at all', async ({ browser }) => {
  test.setTimeout(90_000)
  const t = await open(browser, '/?e2e=1')
  await t.page.getByTestId('nickname').fill('Bob')
  await t.page.getByTestId('practice').click()
  await expect.poll(async () => (await pb(t.page, (p) => p.state()))?.phase ?? '').not.toBe('')
  await pb(t.page, (p) => (p.fxLog(), 0))
  const me = await pb(t.page, (p) => p.ui().sessionId)
  await autoSwing(t.page)
  await expect
    .poll(
      async () =>
        (await pb(t.page, (p) => p.fxLog())).filter((e) => e.kind === 'hit' && e.id === me).length,
      { timeout: 60_000 },
    )
    .toBeGreaterThanOrEqual(2)
  const raw = await pb(t.page, (p) => p.fxLog())
  for (const e of raw.filter((h) => h.kind === 'hit')) expect(e.zone).toBe(false)
  const v = await pb(t.page, (p) => p.paddleImpact())
  expect([v.impacts.length, v.mounted, v.disposed]).toEqual([0, 0, 0])
  expect(t.errors, t.errors.join('\n')).toEqual([])
  await t.context.close()
})

test("the athlete's own serve: a granted hit, but a serve, so no impact", async ({ browser }) => {
  test.setTimeout(90_000)
  const t = await open(browser, '/?e2e=1')
  await t.page.getByTestId('nickname').fill('Tezuka')
  await t.page.getByTestId('dev-key').fill(E2E_DEV_KEY)
  await t.page.getByTestId('dev-room').check()
  await t.page.getByTestId('create-room').click()
  await expect(t.page.getByTestId('room-code')).toHaveText(/^[A-Z2-9]{5}$/)
  const code = (await t.page.getByTestId('room-code').textContent()) ?? ''
  const url = await pb(t.page, (p) => p.serverUrl)
  const bob = quiet(await new Client(url).joinById(code, { nickname: 'Bob' }))
  await t.page.getByTestId('ready').click()
  bob.send('ready', { ready: true })
  const me = await pb(t.page, (p) => p.ui().sessionId)
  await expect
    .poll(async () => pb(t.page, (p) => [p.ui().phase, p.ui().serverId]), { timeout: 20_000 })
    .toEqual(['serving', me])
  await pb(t.page, (p) => (p.fxLog(), 0))
  await t.page.waitForTimeout(400)
  await t.page.keyboard.press('Space')
  await expect
    .poll(async () => (await pb(t.page, (p) => p.fxLog())).filter((e) => e.kind === 'hit').length)
    .toBeGreaterThanOrEqual(1)
  await t.page.waitForTimeout(1300)
  const serve = (await pb(t.page, (p) => p.fxLog())).find((e) => e.kind === 'hit')!
  expect([serve.id, serve.zone, serve.serve]).toEqual([me, true, true])
  const v = await pb(t.page, (p) => p.paddleImpact())
  expect(v.impacts[0]!.shown).toBe(0)
  expect(v.impacts[0]!.skipped.serve).toBe(1)
  checkImpacts('Tezuka', await pb(t.page, (p) => p.fxLog()), v)
  expect(t.errors, t.errors.join('\n')).toEqual([])
  await bob.leave(true)
  await t.context.close()
})

test('doubles, two secret athletes: each return is its hitter’s own impact, in both views', async ({
  browser,
}) => {
  test.setTimeout(300_000)
  const first = await open(browser, '/?e2e=1')
  const url = await pb(first.page, (p) => p.serverUrl)
  await first.context.close()
  // Seats alternate teams in join order: Ann (serving team), Tezuka, Bob, TEZUKA: the two
  // secret athletes receive together.
  const ann = quiet(
    await new Client(url).create('pickleball', {
      nickname: 'Ann',
      mode: '2v2',
      devPerks: true,
    }),
  )
  const code = ann.roomId
  const pages: Awaited<ReturnType<typeof open>>[] = []
  const join = async (nickname: string) => {
    const p = await open(browser, `/?room=${code}&e2e=1`)
    await p.page.getByTestId('nickname').fill(nickname)
    await p.page.getByTestId('dev-key').fill(E2E_DEV_KEY)
    await p.page.getByTestId('join-room').click()
    await expect
      .poll(async () => (await pb(p.page, (q) => q.paddleImpact())).impacts.length, {
        timeout: 20_000,
      })
      .toBe(1)
    pages.push(p)
  }
  await join('Tezuka')
  const bob = quiet(await new Client(url).joinById(code, { nickname: 'Bob' }))
  await join('TEZUKA')
  const ids = await Promise.all(pages.map((p) => pb(p.page, (q) => q.ui().sessionId)))
  for (const p of pages) await pb(p.page, (q) => (q.fxLog(), 0))
  for (const p of pages) await p.page.getByTestId('ready').click()
  ann.send('ready', { ready: true })
  bob.send('ready', { ready: true })
  for (const p of pages) await autoSwing(p.page)

  const bots: Record<string, Room> = { [ann.sessionId]: ann, [bob.sessionId]: bob }
  const shownBy = async () => {
    const out: string[][] = []
    for (const p of pages) {
      const v = await pb(p.page, (q) => q.paddleImpact())
      out.push(v.impacts[0]!.log.filter((r) => r.shownAt !== null).map((r) => r.id))
    }
    return out
  }
  const done = async () => (await shownBy()).every((v) => ids.every((id) => v.includes(id)))
  for (let serve = 0; serve < 16 && !(await done()); serve++) {
    const watch = pages[0]!.page
    await expect
      .poll(async () => pb(watch, (q) => q.ui().phase), { timeout: 20_000 })
      .toBe('serving')
    await watch.waitForTimeout(300)
    const u = await pb(watch, (q) => q.ui())
    const s = (await pb(watch, (q) => q.state()))!
    // Both athletes aim wide, out past the far sideline: their returns are good hits but
    // land out, so the serve stays with Ann's team and the receiver alternates.
    for (const p of pages) await aimAt(p.page, 4.4, 5)
    const bot = u.serverId ? bots[u.serverId] : undefined
    if (bot) {
      const r = s.players.find((q) => q.id === u.receiverId)!
      // Into the receiver's box (the -z half, across the centre line), near them.
      const sx = -Math.sign(s.players.find((q) => q.id === u.serverId)!.x || 1)
      const aimX = sx * Math.min(2.4, Math.max(0.6, Math.abs(r.x)))
      bot.send('serve', { ax: aimX, az: Math.max(-5.6, Math.min(-2.9, r.z + 0.6)), spin: 0 })
    } else {
      // An athlete serving (a return landed in): a serve, never an impact.
      const server = pages[ids.indexOf(u.serverId ?? '')]
      await server?.page.keyboard.press('Space')
    }
    await expect
      .poll(async () => pb(watch, (q) => q.ui().phase), { timeout: 15_000 })
      .not.toBe('rally')
  }
  await pages[0]!.page.waitForTimeout(1300)
  const by = await shownBy()
  for (const [n, p] of pages.entries()) {
    const who = `view ${n}`
    const raw = await pb(p.page, (q) => q.fxLog())
    const view = await pb(p.page, (q) => q.paddleImpact())
    checkImpacts(who, raw, view)
    // Each athlete's own returns, attributed to them (and so drawn at their contacts).
    for (const id of ids)
      expect(by[n], `${who}: no impact for ${id}: ${JSON.stringify(by)}`).toContain(id)
    for (const r of view.impacts[0]!.log.filter((x) => x.shownAt !== null))
      expect(ids).toContain(r.id)
  }
  for (const p of pages) {
    expect(p.errors, p.errors.join('\n')).toEqual([])
    await p.context.close()
  }
  await ann.leave(true)
  await bob.leave(true)
})

test('viewer: quality steps, reduced motion, brightness and size; freed when turned off', async ({
  browser,
}) => {
  test.setTimeout(90_000)
  const v = await open(browser, '/?viewer&e2e&model=m1')
  await expect
    .poll(() =>
      v.page.evaluate(
        () =>
          (window as unknown as { __VIEWER__?: { ready(): boolean } }).__VIEWER__?.ready() ?? false,
      ),
    )
    .toBe(true)
  const viewer = (fn: string, arg?: unknown) =>
    v.page.evaluate(
      ([fn, arg]) =>
        (window as unknown as { __VIEWER__: Record<string, (a?: unknown) => unknown> }).__VIEWER__[
          fn as string
        ]!(arg),
      [fn, arg] as const,
    )
  // Off by default: the D1-D3 previews are as they were.
  expect((await pb(v.page, (p) => p.paddleImpact())).impacts).toEqual([])
  await v.page.getByTestId('impact-toggle').click()
  await expect.poll(async () => (await pb(v.page, (p) => p.paddleImpact())).impacts.length).toBe(1)

  /** Shows one impact and reports what is drawn a moment later. */
  const fire = async () => {
    expect(await viewer('fireImpact')).toBe(true)
    await v.page.waitForTimeout(80)
    const i = (await pb(v.page, (p) => p.paddleImpact())).impacts[0]!
    return { draws: i.draws, particles: i.particles, active: i.active, last: i.log.at(-1)! }
  }
  for (const [tier, particles] of [
    ['high', 24],
    ['medium', 14],
    ['low', 6],
  ] as const) {
    await viewer('set', { zoneTier: tier, zoneReduced: false })
    await v.page.waitForTimeout(100)
    expect(await fire(), tier).toMatchObject({ draws: 2, particles, active: 1 })
    await v.page.waitForTimeout(600)
  }
  // Reduced motion: the flash and a still ring only (one draw, no particles).
  await viewer('set', { zoneTier: 'high', zoneReduced: true })
  await v.page.waitForTimeout(100)
  expect(await fire()).toMatchObject({ draws: 1, particles: 0, active: 1 })
  await viewer('set', { zoneReduced: false })
  await v.page.waitForTimeout(600)
  // Gone once its time is up: nothing drawn at all.
  expect((await pb(v.page, (p) => p.paddleImpact())).impacts[0]!.draws).toBe(0)

  // Turned off: unmounted and freed.
  await v.page.getByTestId('impact-toggle').click()
  await expect.poll(async () => (await pb(v.page, (p) => p.paddleImpact())).impacts.length).toBe(0)
  const end = await pb(v.page, (p) => p.paddleImpact())
  expect(end.disposed).toBe(end.mounted)
  expect(v.errors, v.errors.join('\n')).toEqual([])
  await v.context.close()
})
