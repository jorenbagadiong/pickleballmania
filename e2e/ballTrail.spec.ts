/**
 * The ball's energy trail (Tezuka Phase D3, apps/client/src/ball/trail), read through the
 * `?e2e` debug hook (read-only):
 *
 * - **In a game:** the trail is compared with where the ball was actually drawn, frame by
 *   frame, as recorded by the debug hook independently of the trail (`ballPath()`).
 * - **In the viewer:** each control, curved and straight flights, the trail never drawn
 *   over the ball (pixels with and without it), D1 and D2 unaffected, quality steps,
 *   reduced motion, and freeing everything.
 * - **No private model needed:** the trail doesn't depend on the body.
 */
import { type Browser, type Page, expect, test } from '@playwright/test'
import { E2E_DEV_KEY } from '../playwright.config'

test.beforeEach(async ({ browser }) => {
  for (const context of browser.contexts()) await context.close()
})

interface Trail {
  id: string
  visible: boolean
  tier: string
  reducedMotion: boolean
  length: number
  speed: number
  span: number
  seconds: number
  points: number
  samples: number
  phase: number
  level: number
  zone: number
  draws: number
  clears: number
  lastEvent: string
  positions: number[]
  mask: { x: number; y: number; r: number }
}
interface TrailView {
  dotTrailAside: boolean
  trails: Trail[]
  mounted: number
  disposed: number
  ball: { x: number; y: number; z: number; visible: boolean } | null
  at: number
}
interface Sample extends TrailView {
  phase: string
  drawnTarget: string
}

async function open(
  browser: Browser,
  url: string,
  o: { tier?: 'high' | 'medium' | 'low'; reducedMotion?: 'reduce' | 'no-preference' } = {},
) {
  const context = await browser.newContext({ reducedMotion: o.reducedMotion ?? 'no-preference' })
  if (o.tier)
    await context.addInitScript((t) => {
      const q = { dpr: 1, shadows: t === 'high', crowd: t !== 'low', at: Date.now() }
      localStorage.setItem('pickleball.quality', JSON.stringify(q))
    }, o.tier)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await page.goto(url)
  return { context, page, errors }
}

const view = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __PB__: { ballTrail: () => TrailView } }).__PB__.ballTrail(),
  )

function sample(page: Page): Promise<Sample> {
  return page.evaluate(() => {
    const pb = (
      window as unknown as {
        __PB__: {
          ballTrail: () => TrailView
          ui: () => { phase: string }
          zoneFx: () => { drawn: { steerTarget: string } | null }
        }
      }
    ).__PB__
    return {
      ...pb.ballTrail(),
      phase: pb.ui().phase,
      drawnTarget: pb.zoneFx().drawn?.steerTarget ?? '',
    }
  })
}

type Pt = [number, number, number]
const pts = (t: Trail): Pt[] =>
  Array.from({ length: t.points }, (_, i) => t.positions.slice(i * 3, i * 3 + 3) as Pt)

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

/** The farthest the trail is from the straight line between its ends (m). */
function bulge(p: Pt[]): number {
  return Math.max(...p.map((q) => toSegment(q, p[0]!, p[p.length - 1]!)))
}

/** Points along the trail at each quality step. */
const POINTS: Record<string, number> = { high: 40, medium: 28, low: 16 }

/**
 * The trail's fade after a rally ends (0.15 s), with room for the frames on either side:
 * measured from the first drawn frame after the rally (not from when a sample saw it),
 * so a frame stall at the rally's end does not count against the trail.
 */
const END_FADE = 0.15 + 0.1

test('in a game: the trail is the drawn flight, forgotten at every reset and rally end', async ({
  browser,
}) => {
  test.setTimeout(120_000)
  const t = await open(browser, '/?e2e=1')
  await t.page.getByTestId('nickname').fill('Tezuka')
  await t.page.getByTestId('dev-key').fill(E2E_DEV_KEY)
  await t.page.getByTestId('practice').click()
  await expect.poll(async () => (await view(t.page)).trails.length, { timeout: 20_000 }).toBe(1)
  // Start recording the drawn ball, frame by frame.
  await t.page.evaluate(() =>
    (window as unknown as { __PB__: { ballPath: () => unknown } }).__PB__.ballPath(),
  )

  const samples: Sample[] = []
  const done = () => {
    const shown = samples.filter((s) => s.trails[0]?.visible)
    const resets = samples.filter(
      (s, j) => j > 0 && samples[j - 1]!.trails[0]?.visible && s.trails[0]!.samples === 0,
    )
    return shown.length >= 40 && resets.length >= 3
  }
  for (let i = 0; i < 1200 && !done(); i++) {
    samples.push(await sample(t.page))
    await t.page.waitForTimeout(30)
  }
  const path = await t.page.evaluate(() =>
    (window as unknown as { __PB__: { ballPath: () => number[][] } }).__PB__.ballPath(),
  )
  const trace = samples
    .map((s) => `${s.phase[0]}${s.trails[0]?.visible ? s.trails[0].points : '-'}`)
    .join(' ')
  expect(done(), `not enough flights seen: ${trace}`).toBe(true)

  let checked = 0
  let headChecks = 0
  /** How long after the rally each trail drawn after one ended had been fading (s). */
  const fades: number[] = []
  samples.forEach((s, j) => {
    const tr = s.trails[0]!
    if (!tr.visible) return
    const where = `sample ${j}`
    // 1. One draw, at the detail of the quality step this computer is on.
    expect([tr.draws, tr.points], where).toEqual([1, POINTS[tr.tier]])
    // 2. During the rally it starts at the ball exactly where the ball is drawn on this
    //    frame. (Once the rally is over it only fades: nothing is added as the ball
    //    flies on, so it stays where the rally's flight ended.)
    const p = pts(tr)
    expect(s.ball, where).not.toBeNull()
    const head = Math.hypot(p[0]![0] - s.ball!.x, p[0]![1] - s.ball!.y, p[0]![2] - s.ball!.z)
    if (tr.level === 1) {
      expect(head, `${where}: head off the ball`).toBeLessThan(1e-3)
      headChecks++
    } else expect(tr.level, `${where}: fading in a rally`).toBeLessThan(1)
    // 3. Every point is on the ball's drawn path within this flight: since the ball was
    //    last held for a serve, and no longer ago than the trail reaches.
    // Recorded from just before the first sample: a trail reaching back further than the
    // recording has nothing to be compared with.
    if (s.at - tr.seconds - 0.05 < path[0]![0]!) return
    const until = path.findLastIndex((e) => e[0]! <= s.at + 1e-6)
    let from = until
    // Down to the last frame at or before the trail's start: frames may stall, and the
    // trail then runs straight across the gap, as the drawn ball did.
    //    While fading after a rally, its newest point is up to the fade's length old.
    const start = s.at - tr.seconds - (tr.level < 1 ? END_FADE : 0) - 0.02
    while (from > 0 && path[from - 1]![4] === 1 && path[from]![0]! > start) from--
    // Recorded entries are [t, x, y, z, inPlay, rally]: positions only.
    const segs = path.slice(from, until + 1).map((e) => e.slice(1, 4))
    if (segs.length < 2) return // recorded frames missed (ball off screen): nothing to compare
    for (const q of p) {
      const near = Math.min(...segs.slice(1).map((b, k) => toSegment(q, segs[k]!, b)))
      expect(near, `${where}: point off the drawn flight: ${trace}`).toBeLessThan(0.01)
    }
    // 4. Gone soon after the rally ends: measured from the first frame drawn without the
    //    rally (as recorded frame by frame), to the frame this sample saw.
    if (path[until]![5] === 0) {
      let end = until
      while (end > 0 && path[end - 1]![5] === 0) end--
      if (end > 0) {
        const fading = s.at - path[end]![0]!
        fades.push(fading)
        expect(fading, `${where}: trail long after the rally: ${trace}`).toBeLessThan(END_FADE)
      }
    }
    // 5. Zone colours only where the server pulled the drawn ball, within the trail's reach.
    if (tr.zone > 0) {
      const recent = samples.filter((r) => r.at <= s.at && r.at >= s.at - tr.seconds - 0.1)
      expect(
        recent.some((r) => r.drawnTarget !== ''),
        `${where}: zone colour with no pull`,
      ).toBe(true)
    }
    checked++
  })
  expect(checked).toBeGreaterThanOrEqual(30)
  expect(headChecks).toBeGreaterThanOrEqual(30)
  // The fade itself was seen (not just its absence), and how long it lasted.
  expect(fades.length, `no trail seen fading: ${trace}`).toBeGreaterThanOrEqual(1)
  console.log(`[ball trail] fading after rallies (s): ${fades.map((f) => f.toFixed(3)).join(' ')}`)

  // Leaving the match removes the trail and frees what it held.
  await t.page.getByTestId('hud-leave').click()
  await expect(t.page.getByTestId('nickname')).toBeVisible({ timeout: 10_000 })
  const after = await view(t.page)
  expect(after.trails).toEqual([])
  expect(after.mounted).toBeGreaterThan(0)
  expect(after.disposed).toBe(after.mounted)
  expect(t.errors, t.errors.join('\n')).toEqual([])
  await t.context.close()
})

test('an ordinary game: no energy trail, the ball keeps its usual trail', async ({ browser }) => {
  test.setTimeout(60_000)
  // Training as an ordinary player: the same flights, without the secret athlete.
  const t = await open(browser, '/?e2e=1')
  await t.page.getByTestId('nickname').fill('Bob')
  await t.page.getByTestId('practice').click()
  const seen: { trails: number; aside: boolean; ball: boolean }[] = []
  for (let i = 0; i < 150 && seen.filter((s) => s.ball).length < 40; i++) {
    const v = await view(t.page)
    seen.push({ trails: v.trails.length, aside: v.dotTrailAside, ball: !!v.ball?.visible })
    await t.page.waitForTimeout(40)
  }
  expect(seen.filter((s) => s.ball).length, 'the ball was never drawn').toBeGreaterThanOrEqual(40)
  expect(seen.every((s) => s.trails === 0 && !s.aside)).toBe(true)
  const counts = await view(t.page)
  expect([counts.mounted, counts.disposed]).toEqual([0, 0])
  expect(t.errors, t.errors.join('\n')).toEqual([])
  await t.context.close()

  // The secret athlete's training, for contrast: there the dot trail does stand aside.
  const z = await open(browser, '/?e2e=1')
  await z.page.getByTestId('nickname').fill('Tezuka')
  await z.page.getByTestId('dev-key').fill(E2E_DEV_KEY)
  await z.page.getByTestId('practice').click()
  await expect
    .poll(async () => {
      const v = await view(z.page)
      return [v.trails.length, v.dotTrailAside]
    })
    .toEqual([1, true])
  await z.context.close()
})

test('in a game: quality steps and reduced motion change only the detail', async ({ browser }) => {
  test.setTimeout(150_000)
  const cases = [
    { tier: 'high', reduced: false, points: 40 },
    { tier: 'medium', reduced: false, points: 28 },
    { tier: 'low', reduced: false, points: 16 },
    { tier: 'high', reduced: true, points: 40 },
  ] as const
  for (const c of cases) {
    const t = await open(browser, '/?e2e=1', {
      tier: c.tier,
      reducedMotion: c.reduced ? 'reduce' : 'no-preference',
    })
    await t.page.getByTestId('nickname').fill('Tezuka')
    await t.page.getByTestId('dev-key').fill(E2E_DEV_KEY)
    await t.page.getByTestId('practice').click()
    const name = `${c.tier}${c.reduced ? ' reduced' : ''}`
    let seen: Trail | null = null
    await expect(async () => {
      const tr = (await view(t.page)).trails[0]
      if (tr?.visible) seen = tr
      expect(seen, `${name}: no trail drawn yet`).not.toBeNull()
    }).toPass({ timeout: 45_000, intervals: [30] })
    const tr = seen as unknown as Trail
    expect([tr.tier, tr.reducedMotion, tr.points, tr.draws], name).toEqual([
      c.tier,
      c.reduced,
      c.points,
      1,
    ])
    // Reduced motion: the energy segments stay put while the trail is drawn.
    if (c.reduced) {
      const phases: number[] = []
      for (let i = 0; i < 40 && phases.length < 5; i++) {
        const now = (await view(t.page)).trails[0]!
        if (now.visible) phases.push(now.phase)
        await t.page.waitForTimeout(40)
      }
      expect(new Set(phases).size, name).toBe(1)
    }
    expect(t.errors, t.errors.join('\n')).toEqual([])
    await t.context.close()
  }
})

/** The viewer, with the trail's ball flying in. */
async function viewer(browser: Browser) {
  const v = await open(browser, '/?viewer&e2e&model=m1')
  await expect
    .poll(
      () =>
        v.page.evaluate(
          () =>
            (window as unknown as { __VIEWER__?: { ready(): boolean } }).__VIEWER__?.ready() ??
            false,
        ),
      { timeout: 30_000 },
    )
    .toBe(true)
  const set = (o: object) =>
    v.page.evaluate(
      (o) => (window as unknown as { __VIEWER__: { set(o: object): void } }).__VIEWER__.set(o),
      o,
    )
  return { ...v, set }
}

/**
 * Moves a slider as a person does: React only hears of a new value set through the
 * element's own setter, followed by an input event.
 */
async function slide(page: Page, testId: string, value: number) {
  await page.getByTestId(testId).evaluate((el, v) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    set.call(el, String(v))
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }, value)
}

/** The trail once it reaches its full length (the ball's loop restarts every 1.8 s). */
async function full(page: Page): Promise<Trail> {
  let got: Trail | null = null
  await expect(async () => {
    const tr = (await view(page)).trails.find((x) => x.id === 'viewer')
    got = tr && tr.visible && tr.span >= tr.seconds * 0.98 ? tr : null
    expect(got).not.toBeNull()
  }).toPass({ timeout: 10_000, intervals: [20] })
  return got as unknown as Trail
}

test('viewer: on and off, length, speed, curved and straight flights', async ({ browser }) => {
  test.setTimeout(120_000)
  const v = await viewer(browser)
  await v.set({ view: 'wide', ball: { moving: true, angle: 60 } })
  // Off by default (D1 and D2 previews are unchanged); the button turns it on at once.
  expect((await view(v.page)).trails).toEqual([])
  await v.page.getByTestId('trail-toggle').click()
  const on = await full(v.page)
  expect([on.visible, on.points, on.draws, on.length, on.speed]).toEqual([true, 40, 1, 1, 1])
  expect(on.seconds).toBeCloseTo(0.36, 6)

  // Length, from the slider itself: the reach follows at once.
  for (const [value, seconds] of [
    [0.5, 0.18],
    [0.1, 0.036],
    [1, 0.36],
  ] as const) {
    await slide(v.page, 'trail-length', value)
    // At once: the next frame drawn already has the new length.
    await v.page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    )
    const now = (await view(v.page)).trails[0]!
    expect(now.length).toBeCloseTo(value, 6)
    const tr = await full(v.page)
    expect(tr.length).toBeCloseTo(value, 6)
    expect(tr.seconds).toBeCloseTo(seconds, 6)
    expect(tr.span).toBeLessThanOrEqual(seconds + 1e-6)
  }

  // Speed: the energy segments travel twice as fast at 2× as at 1×.
  const rate = async (speed: number) => {
    await slide(v.page, 'trail-speed', speed)
    return v.page.evaluate(async () => {
      const pb = (window as unknown as { __PB__: { ballTrail: () => TrailView } }).__PB__
      const at = () => pb.ballTrail().trails.find((x) => x.id === 'viewer')!
      // Measured over visible stretches only (the phase stops while the trail is hidden).
      let moved = 0
      let time = 0
      let last = at()
      let lastT = performance.now()
      while (time < 1500) {
        await new Promise((r) => requestAnimationFrame(r))
        const now = at()
        const t = performance.now()
        if (now.visible && last.visible && now.phase >= last.phase) {
          moved += now.phase - last.phase
          time += t - lastT
        }
        last = now
        lastT = t
      }
      return moved / (time / 1000)
    })
  }
  const r1 = await rate(1)
  const r2 = await rate(2)
  const rHalf = await rate(0.5)
  expect(r1).toBeGreaterThan(1.5)
  expect(r2 / r1).toBeGreaterThan(1.75)
  expect(r2 / r1).toBeLessThan(2.25)
  expect(rHalf / r1).toBeGreaterThan(0.4)
  expect(rHalf / r1).toBeLessThan(0.6)

  // A bending flight leaves a curved trail; a straight one, a straight trail.
  const bends: number[] = []
  for (let i = 0; i < 4; i++) bends.push(bulge(pts(await full(v.page))))
  await v.set({ ball: { straight: true } })
  await v.page.waitForTimeout(2000)
  const straights: number[] = []
  for (let i = 0; i < 4; i++) straights.push(bulge(pts(await full(v.page))))
  expect(Math.min(...bends), `bends ${bends}`).toBeGreaterThan(0.02)
  expect(Math.max(...straights), `straights ${straights}`).toBeLessThan(0.002)

  // Off: gone, and freed.
  await v.page.getByTestId('trail-toggle').click()
  await expect.poll(async () => (await view(v.page)).trails.length).toBe(0)
  const off = await view(v.page)
  expect(off.disposed).toBe(off.mounted)
  expect(v.errors, v.errors.join('\n')).toEqual([])
  await v.context.close()
})

test('viewer: the trail is never drawn over the ball, from any side', async ({ browser }) => {
  test.setTimeout(90_000)
  const v = await viewer(browser)
  await v.set({ trail: true, ball: { moving: true, angle: 45 } })
  let disc = 0
  let ring = 0
  let checks = 0
  const perView: Record<string, number> = {}
  // Flying in from behind the camera and away from it (the trail between camera and
  // ball), and across the view.
  for (const [view, angle] of [
    ['three-quarter', 45],
    ['wide', 60],
    ['front', 0],
    ['side', 90],
  ] as const) {
    await v.set({ view, ball: { angle } })
    perView[view] = 0
    // Three loops of the ball's flight.
    const end = Date.now() + 5400
    while (Date.now() < end) {
      const m = await v.page.evaluate(() =>
        (
          window as unknown as {
            __VIEWER__: {
              trailMask: () => { disc: number; discPixels: number; ring: number } | null
            }
          }
        ).__VIEWER__.trailMask(),
      )
      if (m && m.discPixels > 20) {
        checks++
        perView[view]++
        disc = Math.max(disc, m.disc)
        ring = Math.max(ring, m.ring)
      }
      await v.page.waitForTimeout(50)
    }
  }
  expect(checks, JSON.stringify(perView)).toBeGreaterThanOrEqual(20)
  // Not one pixel of the ball's disc changes with the trail drawn...
  expect(disc).toBe(0)
  // ...while the trail does show right round it.
  expect(ring).toBeGreaterThan(40)
  expect(v.errors, v.errors.join('\n')).toEqual([])
  await v.context.close()
})

test('viewer: D1, D2 and D3 each work alone and together; quality and reduced motion', async ({
  browser,
}) => {
  test.setTimeout(120_000)
  const v = await viewer(browser)
  const zone = () =>
    v.page.evaluate(() => {
      const fx = (
        window as unknown as {
          __PB__: {
            zoneFx: () => {
              fields: {
                id: string
                state: string
                draws: number
                ribbons: number
                visible: boolean
              }[]
            }
          }
        }
      ).__PB__.zoneFx()
      const f = fx.fields.find((x) => x.id === 'viewer')
      return f ? { state: f.state, draws: f.draws, ribbons: f.ribbons, visible: f.visible } : null
    })
  await v.set({
    view: 'wide',
    zone: 'attracting',
    zoneIntensity: 1,
    ball: { moving: true, angle: 60 },
  })
  await expect
    .poll(zone, { timeout: 10_000 })
    .toEqual({ state: 'attracting', draws: 4, ribbons: 3, visible: true })
  // D3 on: D1 and D2 exactly as they were; the trail takes the zone's colours (it is
  // attracting here).
  await v.set({ trail: true })
  const both = await full(v.page)
  expect(both.zone).toBeGreaterThan(0.5)
  expect(await zone()).toEqual({ state: 'attracting', draws: 4, ribbons: 3, visible: true })
  // D2 off: D1 and D3 unchanged.
  await v.set({ zoneRibbons: false })
  await expect.poll(zone).toEqual({ state: 'attracting', draws: 2, ribbons: 0, visible: true })
  expect((await full(v.page)).points).toBe(40)
  // The zone available but not attracting: the trail keeps its own colours.
  await v.set({ zone: 'available', zoneRibbons: true })
  await expect.poll(async () => (await full(v.page)).zone, { timeout: 5_000 }).toBe(0)
  // The zone off: D3 alone.
  await v.set({ zone: 'off' })
  await expect.poll(zone).toBeNull()
  expect((await full(v.page)).visible).toBe(true)
  // D3 off, D1 back: the field alone.
  await v.set({ trail: false, zone: 'available' })
  await expect.poll(zone).toEqual({ state: 'available', draws: 2, ribbons: 0, visible: true })
  expect((await view(v.page)).trails).toEqual([])

  // Quality steps (shared with the zone) and reduced motion.
  await v.set({ trail: true, zone: 'off' })
  for (const [tier, points] of [
    ['medium', 28],
    ['low', 16],
    ['high', 40],
  ] as const) {
    await v.set({ zoneTier: tier })
    await expect.poll(async () => (await full(v.page)).points).toBe(points)
    expect((await full(v.page)).draws).toBe(1)
  }
  await v.set({ zoneReduced: true })
  await expect.poll(async () => (await full(v.page)).reducedMotion).toBe(true)
  const a = (await full(v.page)).phase
  await v.page.waitForTimeout(500)
  expect((await full(v.page)).phase).toBe(a)
  await v.set({ zoneReduced: false })
  await expect.poll(async () => (await full(v.page)).phase, { timeout: 5_000 }).not.toBe(a)

  // Leaving the viewer's previews frees everything they made.
  await v.set({ trail: false, zone: 'off' })
  // Unmounted on React's next commit, not within the call that asked for it.
  await expect.poll(async () => (await view(v.page)).trails.length).toBe(0)
  const end = await view(v.page)
  expect(end.disposed).toBe(end.mounted)
  expect(v.errors, v.errors.join('\n')).toEqual([])
  await v.context.close()
})
