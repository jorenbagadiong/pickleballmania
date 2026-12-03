/**
 * The TEZUKA ZONE title (Tezuka Phase D5, apps/client/src/ui/zoneTitle), through the
 * `?e2e` debug hook (read-only) and the page itself: every title is checked against the
 * server's own `zone` events as the page received them (`fxLog()`, recorded independently
 * of the title), and what the screen reader hears against a MutationObserver on the live
 * region.
 *
 * - **One title per game start, for everyone watching that court:** the athlete, the
 *   opponent and a spectator, together; never for a reconnect, a new serve or a drill
 *   change; again for a new game.
 * - **Never over the ball or a paddle:** measured from both players' cameras at every
 *   distance and every spectator view, at several screen sizes.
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

interface Box {
  x: number
  y: number
  w: number
  h: number
}
interface TitleRecord {
  key: string
  ids: string[]
  at: number
  shownAt: number | null
  endedAt: number | null
  skip: string | null
  end: string | null
  /** The planned exit (zoneTitleFx), which the ending frame follows, late under load. */
  exitAt: number | null
  exitFor: number | null
}

/**
 * A title's own timing, from its planned exit rather than the frame that happened to end
 * it (frames stall on a loaded computer): `exit` after `exitAt` seconds of showing (or no
 * later than `before`, and no sooner than `after`), and the end no sooner than planned.
 */
function checkTiming(
  who: string,
  r: TitleRecord,
  o: { exitFor: number; exitAt?: number; before?: number; after?: number },
) {
  const shown = r.exitAt! - r.shownAt!
  if (o.exitAt !== undefined) expect(shown, `${who}: exit begins`).toBeCloseTo(o.exitAt, 6)
  if (o.before !== undefined) expect(shown, `${who}: exit begins`).toBeLessThan(o.before)
  if (o.after !== undefined)
    expect(shown, `${who}: exit begins`).toBeGreaterThanOrEqual(o.after - 1e-6)
  expect(r.exitFor, `${who}: exit takes`).toBeCloseTo(o.exitFor, 6)
  const planned = r.exitAt! + r.exitFor!
  expect(r.endedAt!, `${who}: ended before its plan`).toBeGreaterThanOrEqual(planned - 1e-6)
  console.log(
    `${who}: ${r.end}, shown ${(planned - r.shownAt!).toFixed(2)} s as planned, ended ${((r.endedAt! - planned) * 1000).toFixed(0)} ms after it`,
  )
}
interface TitleView {
  current: {
    key: string
    ids: string[]
    start: number
    cut: string | null
    reduced: boolean
  } | null
  waiting: number
  shown: number
  announced: number
  skipped: Record<string, number>
  log: TitleRecord[]
  looping: boolean
  now: number
  dom: {
    key: string
    fit: boolean
    size: number
    hud: number | null
    state: string
    cut: string
    reduced: boolean
    tier: string
    stage: Box | null
    band: Box | null
    text: Box | null
    line: boolean
    glint: boolean
    sweep: boolean
    glow: boolean
    pointerEvents: string
    ariaHidden: string | null
  } | null
  announcer: string | null
  placements: Record<
    string,
    { fits: boolean; top: number; size: number; hudBottom: number; width: number; height: number }
  >
}
interface Point {
  x: number
  y: number
  front: boolean
}
interface Sightlines {
  ball: Point | null
  paddles: { id: string; face: Point; grip: Point }[]
  players: { id: string; head: Point; feet: Point }[]
  tags: { top: number; bottom: number; left: number; right: number }[]
  view: { w: number; h: number }
}
interface RawZone {
  kind: string
  ids: string[]
  tick: number
  court: number
  at: number
}
type PB = {
  fxLog(): RawZone[]
  zoneTitle(): TitleView
  sightlines(): Sightlines | null
  state(): { phase: string; players: { id: string; ready: boolean; connected: boolean }[] } | null
  ui(): {
    sessionId: string
    phase: string
    serverId: string | null
    mySlot: number | null
    shadows: boolean
    crowd: boolean
  }
  serverUrl: string
  camera(): { x: number; y: number; z: number } | null
}
const pb = <T>(page: Page, fn: (p: PB) => T) =>
  page.evaluate(
    (src) => new Function('p', `return (${src})(p)`)((window as unknown as { __PB__: PB }).__PB__),
    fn.toString(),
  ) as Promise<T>

async function open(
  browser: Browser,
  url: string,
  viewport = { width: 960, height: 540 },
  game = true,
) {
  const context = await browser.newContext({ viewport })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await page.goto(url)
  if (game) await listen(page)
  return { context, page, errors }
}

/**
 * From now on: every server event (`fxLog`), and every time the live region is given
 * something to say (a MutationObserver, independent of the title's own counters).
 */
async function listen(page: Page) {
  await expect(page.getByTestId('zone-title-announcer')).toBeAttached()
  await pb(page, (p) => (p.fxLog(), 0))
  await page.evaluate(() => {
    const w = window as unknown as { __said?: [number, string][] }
    if (w.__said) return
    const said: [number, string][] = []
    w.__said = said
    const el = document.querySelector('[data-testid="zone-title-announcer"]')!
    new MutationObserver(() => {
      const t = el.textContent ?? ''
      if (t) said.push([performance.now() / 1000, t])
    }).observe(el, { childList: true, characterData: true, subtree: true })
  })
}
const said = (page: Page) =>
  page.evaluate(() => (window as unknown as { __said: [number, string][] }).__said.map((s) => s[1]))
const zoneEvents = async (page: Page) =>
  (await pb(page, (p) => p.fxLog())).filter((e) => e.kind === 'zone')
const title = (page: Page) => pb(page, (p) => p.zoneTitle())
/** The page's clock origin (s since the epoch), to compare moments across pages. */
const origin = (page: Page) => page.evaluate(() => performance.timeOrigin / 1000)

/**
 * Each title shown in this view against the server's zone events it received: one per
 * event, keyed by its court and tick, naming its athletes; nothing else ever shown.
 */
function checkTitles(who: string, raw: RawZone[], view: TitleView) {
  const shown = view.log.filter((r) => r.shownAt !== null)
  const keys = shown.map((r) => r.key)
  expect(new Set(keys).size, `${who}: a title shown twice`).toBe(keys.length)
  for (const r of shown) {
    const e = raw.find((x) => `${x.court}:${x.tick}` === r.key)
    expect(e, `${who}: a title with no server event: ${JSON.stringify(r)}`).toBeDefined()
    expect(r.ids, who).toEqual(e!.ids)
  }
  for (const e of raw)
    expect(
      shown.some((r) => r.key === `${e.court}:${e.tick}`),
      `${who}: event ${e.tick} not shown`,
    ).toBe(true)
  expect(view.announced, `${who}: announced`).toBe(shown.length)
  return shown
}

/** Waits for the title to show in every page; returns their views. */
async function allShowing(pages: Page[], n: number) {
  for (const [i, p] of pages.entries()) {
    let log = ''
    await expect
      .poll(
        async () => {
          const v = await title(p)
          log = JSON.stringify(v.log.slice(-3))
          return v.shown
        },
        { timeout: 20_000, intervals: [20], message: `page ${i}: titles ${log}` },
      )
      .toBe(n)
      .catch((e: Error) => {
        throw new Error(`page ${i} never showed title ${n}; its last records: ${log}\n${e.message}`)
      })
  }
}
async function allGone(pages: Page[]) {
  for (const p of pages)
    await expect.poll(async () => (await title(p)).current, { timeout: 10_000 }).toBeNull()
}

const inside = (b: Box, p: Point, m: number) =>
  p.front && p.x >= b.x - m && p.x <= b.x + b.w + m && p.y >= b.y - m && p.y <= b.y + b.h + m

/**
 * Nothing that matters under the title's band (its full box, `stage`: the band itself is
 * scaled while it opens and closes): the ball, each paddle, each player's head.
 */
function checkClear(who: string, band: Box, s: Sightlines) {
  if (s.ball) expect(inside(band, s.ball, 6), `${who}: the ball under the title`).toBe(false)
  for (const p of s.paddles) {
    expect(inside(band, p.face, 6), `${who}: a paddle under the title`).toBe(false)
    expect(inside(band, p.grip, 6), `${who}: a paddle under the title`).toBe(false)
  }
  for (const p of s.players)
    expect(inside(band, p.head, 0), `${who}: a player's head under the title`).toBe(false)
  // The name tags above the heads (20 px sprites): not touched either.
  for (const t of s.tags)
    expect(
      t.bottom >= band.y &&
        t.top <= band.y + band.h &&
        t.right >= band.x &&
        t.left <= band.x + band.w,
      `${who}: a name tag under the title (${JSON.stringify(t)} vs ${JSON.stringify(band)})`,
    ).toBe(false)
  return (s.ball ? 1 : 0) + s.paddles.length * 2 + s.players.length + s.tags.length
}

/** Waits for the camera to stop moving. */
async function settled(page: Page) {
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
    .toBeLessThan(0.002)
}

/** A casual room with developer abilities: Tezuka (with the key) and Bob play, Eve watches. */
async function casual(browser: Browser) {
  const t = await open(browser, '/?e2e=1')
  await t.page.getByTestId('nickname').fill('Tezuka')
  await t.page.getByTestId('dev-key').fill(E2E_DEV_KEY)
  await t.page.getByTestId('dev-room').check()
  await t.page.getByTestId('create-room').click()
  await expect(t.page.getByTestId('room-code')).toHaveText(/^[A-Z2-9]{5}$/)
  const code = (await t.page.getByTestId('room-code').textContent()) ?? ''
  const b = await open(browser, `/?room=${code}&e2e=1`)
  await b.page.getByTestId('nickname').fill('Bob')
  await b.page.getByTestId('join-room').click()
  await expect(b.page.getByTestId('ready')).toBeVisible()
  const e = await open(browser, `/?room=${code}&e2e=1`)
  await e.page.getByTestId('nickname').fill('Eve')
  await e.page.getByTestId('join-room').click()
  await expect.poll(async () => (await pb(e.page, (p) => p.ui())).mySlot).toBe(null)
  await expect.poll(async () => (await pb(e.page, (p) => p.ui())).sessionId).not.toBe('')
  return { t, b, e, code }
}

/** Everyone seated readies (whoever isn't already): a game starts. */
async function readyAll(players: Page[]) {
  for (const p of players) {
    const me = await pb(p, (q) => q.ui().sessionId)
    const ready = await pb(p, (q) => q.state()?.players.map((x) => [x.id, x.ready]) ?? [])
    if (!ready.some(([id, r]) => id === me && r)) await p.getByTestId('ready').click()
  }
}

/** Bob returns to the lobby and everyone readies again: a new game. */
async function newGame(bob: Page, players: Page[]) {
  await bob.getByTestId('back-to-lobby').click()
  await expect.poll(async () => (await pb(bob, (p) => p.ui())).phase).toBe('lobby')
  await readyAll(players)
}

/**
 * From the start screen: Tezuka creates a casual room with developer abilities, a bot
 * joins, both ready, and the game starts with Tezuka to serve, so nothing puts the ball in
 * play during the reveal. Returns the bot.
 */
async function tezukaGame(page: Page) {
  await page.getByTestId('nickname').fill('Tezuka')
  await page.getByTestId('dev-key').fill(E2E_DEV_KEY)
  await page.getByTestId('dev-room').check()
  await page.getByTestId('create-room').click()
  await expect(page.getByTestId('room-code')).toHaveText(/^[A-Z2-9]{5}$/)
  const code = (await page.getByTestId('room-code').textContent()) ?? ''
  const url = await pb(page, (p) => p.serverUrl)
  const bot = quiet(await new Client(url).joinById(code, { nickname: 'Bob' }))
  await page.getByTestId('ready').click()
  bot.send('ready', { ready: true })
  return bot
}

/** The card as drawn: both words, hidden from screen readers, never taking the mouse. */
async function checkCard(page: Page) {
  const on = await title(page)
  await expect(page.getByTestId('zone-title-text')).toHaveText('TEZUKAZONE')
  expect([on.dom!.ariaHidden, on.dom!.pointerEvents]).toEqual(['true', 'none'])
  const box = on.dom!.stage!
  const under = await page.evaluate(
    ([x, y]) => document.elementFromPoint(x!, y!)?.closest('[data-testid="zone-title"]') ?? null,
    [box.x + box.w / 2, box.y + box.h / 2],
  )
  expect(under, 'the title takes the mouse').toBeNull()
}

test('training as Tezuka: one title as it starts, announced once; none on a drill change', async ({
  browser,
}) => {
  test.setTimeout(120_000)
  const t = await open(browser, '/?e2e=1')
  const announcer = t.page.getByTestId('zone-title-announcer')
  await expect(announcer).toHaveAttribute('role', 'status')
  await expect(announcer).toHaveAttribute('aria-live', 'polite')
  await t.page.getByTestId('nickname').fill('Tezuka')
  await t.page.getByTestId('dev-key').fill(E2E_DEV_KEY)
  await t.page.getByTestId('practice').click()
  // Training feeds the first ball 1.3 s after it starts. The page usually begins the title
  // before that (and it leaves early for the feed); on a page still stalling from setting
  // up the scene until the feed, it is no introduction any more and is skipped.
  await expect
    .poll(async () => (await title(t.page)).log.length, { timeout: 20_000, intervals: [20] })
    .toBe(1)
  const me = await pb(t.page, (p) => p.ui().sessionId)
  if ((await title(t.page)).log[0]!.shownAt !== null && (await title(t.page)).dom?.fit)
    await checkCard(t.page)
  await allGone([t.page])
  await t.page.waitForTimeout(500)
  const raw = await zoneEvents(t.page)
  expect(raw.map((e) => e.ids)).toEqual([[me]])
  const r = (await title(t.page)).log[0]!
  const fx = await pb(t.page, (p) => p.fxLog())
  if (r.shownAt === null) {
    console.log('training: the feed came before the page could begin the title: skipped')
    expect(r.skip).toBe('in-play')
    const feed = fx.find((e) => e.kind === 'hit')
    expect(feed, 'skipped with no ball in play').toBeDefined()
    expect(feed!.tick).toBeGreaterThanOrEqual(raw[0]!.tick)
    expect(await said(t.page)).toEqual([])
  } else {
    checkTitles('Tezuka', raw, await title(t.page))
    expect(['time', 'ball']).toContain(r.end)
    // The full title, or out early for the feed.
    if (r.end === 'time') checkTiming('training', r, { exitAt: 1.5, exitFor: 0.45 })
    else checkTiming('training', r, { before: 1.5, after: 0.6, exitFor: 0.25 })
    expect(await said(t.page)).toEqual(['Tezuka Zone'])
    // Said, then emptied, so the next title is a change.
    await expect(announcer).toHaveText('', { timeout: 6_000 })
  }
  const spoken = (await said(t.page)).length

  // A drill change is not a new game: nothing.
  for (const drill of ['serve', 'rally', 'machine']) {
    await t.page.getByTestId(`drill-${drill}`).click()
    await t.page.waitForTimeout(1500)
  }
  const after = await title(t.page)
  expect([after.shown, after.announced, (await zoneEvents(t.page)).length]).toEqual([
    spoken,
    spoken,
    1,
  ])
  expect((await said(t.page)).length).toBe(spoken)
  // Idle: no frame loop running for the title.
  expect(after.looping).toBe(false)
  expect(t.errors, t.errors.join('\n')).toEqual([])
  await t.context.close()
})

test('leaving mid-title clears it at once; another room starts afresh', async ({ browser }) => {
  test.setTimeout(120_000)
  const t = await open(browser, '/?e2e=1')
  const train = async (nickname: string) => {
    await t.page.getByTestId('nickname').fill(nickname)
    await t.page.getByTestId('practice').click()
  }
  const bots = [await tezukaGame(t.page)]
  await expect
    .poll(async () => (await title(t.page)).dom?.state ?? '', { timeout: 20_000, intervals: [20] })
    .toBe('in')
  // Announced a moment in (TITLE.announceAfter), then left while it still shows.
  await expect.poll(async () => (await title(t.page)).announced, { intervals: [20] }).toBe(1)
  expect((await title(t.page)).current).not.toBeNull()
  await t.page.getByTestId('hud-leave').click()
  await expect(t.page.getByTestId('nickname')).toBeVisible({ timeout: 10_000 })
  await expect.poll(async () => (await title(t.page)).current).toBeNull()
  const left = await title(t.page)
  expect(left.dom).toBeNull()
  expect(left.log.at(-1)!.end).toBe('cleared')
  expect(left.looping).toBe(false)

  // Another room as an ordinary player: nothing. Then as Tezuka again: a new title, even
  // though the new room's game starts on the same tick number as the last one did.
  await train('Bob')
  await expect.poll(async () => (await pb(t.page, (p) => p.ui())).phase).toBe('rally')
  await t.page.waitForTimeout(1000)
  expect((await title(t.page)).shown).toBe(1)
  await t.page.getByTestId('hud-leave').click()
  await expect(t.page.getByTestId('nickname')).toBeVisible({ timeout: 10_000 })
  bots.push(await tezukaGame(t.page))
  await expect.poll(async () => (await title(t.page)).shown, { timeout: 20_000 }).toBe(2)
  await allGone([t.page])
  expect(await said(t.page)).toEqual(['Tezuka Zone', 'Tezuka Zone'])
  expect(t.errors, t.errors.join('\n')).toEqual([])
  for (const b of bots) await b.leave(true)
  await t.context.close()
})

test('ordinary players and a keyless "Tezuka": no event, no title, nothing said', async ({
  browser,
}) => {
  test.setTimeout(120_000)
  for (const [nickname, key] of [
    ['Bob', ''],
    ['Tezuka', ''],
    ['Tezuka', 'not-the-key-at-all'],
  ] as const) {
    const t = await open(browser, '/?e2e=1')
    await t.page.getByTestId('nickname').fill(nickname)
    if (nickname === 'Tezuka') await t.page.getByTestId('dev-key').fill(key)
    await t.page.getByTestId('practice').click()
    await expect.poll(async () => (await pb(t.page, (p) => p.ui())).phase).toBe('rally')
    await t.page.waitForTimeout(800)
    const v = await title(t.page)
    expect([v.shown, v.announced, v.log.length], `${nickname} ${key ? 'wrong key' : ''}`).toEqual([
      0, 0, 0,
    ])
    expect(await zoneEvents(t.page)).toEqual([])
    expect(await said(t.page)).toEqual([])
    expect(t.errors, t.errors.join('\n')).toEqual([])
    await t.context.close()
  }
  // A casual room: "Tezuka" without the key plays Bob; the game starts, nothing.
  const first = await open(browser, '/?e2e=1')
  const url = await pb(first.page, (p) => p.serverUrl)
  await first.context.close()
  const bob = quiet(await new Client(url).create('pickleball', { nickname: 'Bob', devPerks: true }))
  const t = await open(browser, `/?room=${bob.roomId}&e2e=1`)
  await t.page.getByTestId('nickname').fill('Tezuka')
  await t.page.getByTestId('join-room').click()
  await t.page.getByTestId('ready').click()
  bob.send('ready', { ready: true })
  await expect.poll(async () => (await pb(t.page, (p) => p.ui())).phase).toBe('serving')
  await t.page.waitForTimeout(1500)
  expect((await title(t.page)).shown).toBe(0)
  expect(await zoneEvents(t.page)).toEqual([])
  await bob.leave(true)
  await t.context.close()
})

test('a 1v1 and a spectator: one reveal together; no replay on a reconnect; again for a new game; early out for the serve', async ({
  browser,
}) => {
  test.setTimeout(240_000)
  const { t, b, e } = await casual(browser)
  const all = [t, b, e]
  const pages = all.map((x) => x.page)
  const tid = await pb(t.page, (p) => p.ui().sessionId)

  // 1. The game starts: the same title, at the same moment, in all three views.
  await readyAll([t.page, b.page])
  await allShowing(pages, 1)
  const views = await Promise.all(pages.map(title))
  const keys = views.map((v) => v.current?.key ?? v.log[0]!.key)
  expect(new Set(keys).size).toBe(1)
  const starts = await Promise.all(
    pages.map(async (p, i) => (await origin(p)) + views[i]!.log[0]!.shownAt!),
  )
  const spread = Math.max(...starts) - Math.min(...starts)
  const dues = await Promise.all(
    pages.map(async (p, i) => (await origin(p)) + views[i]!.log[0]!.at),
  )
  console.log(
    `reveal start spread across the three views: ${(spread * 1000).toFixed(0)} ms; ` +
      `due ${dues.map((d) => ((d - Math.min(...dues)) * 1000).toFixed(0)).join('/')} ms, ` +
      `started ${starts.map((d) => ((d - Math.min(...dues)) * 1000).toFixed(0)).join('/')} ms (Tezuka/Bob/Eve)`,
  )
  // Every view puts the server's game start at the same moment (the display time of its
  // tick)...
  // (The game's display-time pipeline, which every effect uses: each page's interpolation
  // delay adapts between MIN_DELAY and MAX_DELAY, 60–150 ms, so one tick may be shown up to
  // 90 ms apart by design, plus each page's estimate of the server clock, which a page
  // stalling as the messages arrive skews. Measured 0–64 ms quiet, up to 251 ms with the
  // computer heavily loaded; this is a sanity bound, the values are logged above.)
  expect(Math.max(...dues) - Math.min(...dues)).toBeLessThan(0.5)
  // ...and begins it then, unless that page is stalling (several game windows share one
  // graphics card here): it then waits for smooth frames, at most MAX_WAIT (1 s).
  for (const [i, s] of starts.entries()) {
    expect(s - dues[i]!, `view ${i}: begun before its moment`).toBeGreaterThanOrEqual(-1e-3)
    // MAX_WAIT is checked on a frame, and a stalled frame here lasts up to ~0.45 s.
    expect(s - dues[i]!, `view ${i}: begun late`).toBeLessThan(1 + 0.5)
  }
  for (const [i, p] of pages.entries()) {
    const v = await title(p)
    if (v.dom?.state === 'in') {
      checkClear(`view ${i}`, v.dom.stage!, (await pb(p, (q) => q.sightlines()))!)
      await checkCard(p)
    }
  }
  await allGone(pages)
  for (const [i, p] of pages.entries()) {
    const raw = await zoneEvents(p)
    expect(
      raw.map((x) => x.ids),
      `view ${i}`,
    ).toEqual([[tid]])
    const [r] = checkTitles(`view ${i}`, raw, await title(p))
    // Nobody served: the full title.
    expect(r!.end).toBe('time')
    checkTiming(`view ${i}`, r!, { exitAt: 1.5, exitFor: 0.45 })
    expect(await said(p)).toEqual(['Tezuka Zone'])
  }

  // 2. Tezuka reloads (a reconnect, the same game): nothing is shown again, anywhere.
  await t.page.reload()
  await listen(t.page)
  await expect
    .poll(async () => (await pb(t.page, (p) => p.ui())).phase, { timeout: 20_000 })
    .toBe('serving')
  await expect.poll(async () => (await pb(b.page, (p) => p.ui())).phase).toBe('serving')
  await t.page.waitForTimeout(2000)
  expect((await title(t.page)).shown).toBe(0)
  expect(await zoneEvents(t.page)).toEqual([])
  for (const p of [b.page, e.page]) expect((await title(p)).shown).toBe(1)

  // 3. A new game (back to the lobby, ready again): a new title for everyone, cut short
  // when the server puts the ball in play during it.
  await newGame(b.page, [t.page, b.page])
  await allShowing([t.page], 1)
  await allShowing([b.page, e.page], 2)
  const server = await pb(b.page, (p) => p.ui().serverId)
  const serverPage = server === tid ? t.page : b.page
  await serverPage.waitForTimeout(200)
  await serverPage.keyboard.press('Space')
  await expect.poll(async () => (await pb(b.page, (p) => p.ui())).phase).toBe('rally')
  await allGone(pages)
  for (const [i, p] of pages.entries()) {
    const v = await title(p)
    const r = v.log.filter((x) => x.shownAt !== null).at(-1)!
    expect(r.end, `view ${i}`).toBe('ball')
    // Out early for the serve: its exit begun before the planned 1.5 s (but not before
    // 0.6 s, the letters in), and quick.
    expect(
      (await pb(p, (q) => q.fxLog())).some(
        (x) => x.kind === 'hit' && x.tick > Number(r.key.split(':')[1]),
      ),
      `view ${i}: the serve`,
    ).toBe(true)
    checkTiming(`view ${i}`, r, { before: 1.5, after: 0.6, exitFor: 0.25 })
    checkTitles(`view ${i}`, await zoneEvents(p), v)
  }
  expect(await said(b.page)).toEqual(['Tezuka Zone', 'Tezuka Zone'])
  expect(await said(e.page)).toEqual(['Tezuka Zone', 'Tezuka Zone'])
  expect(await said(t.page)).toEqual(['Tezuka Zone'])

  // 4. Another new game; Tezuka drops during the title: it fades out quickly for the
  // others (the athlete is gone), and comes back without a replay.
  await expect
    .poll(async () => (await pb(b.page, (p) => p.ui())).phase, { timeout: 30_000 })
    .not.toBe('rally')
  await newGame(b.page, [t.page, b.page])
  await allShowing([b.page, e.page], 3)
  await t.page.reload()
  for (const p of [b.page, e.page]) {
    await expect.poll(async () => (await title(p)).current, { timeout: 10_000 }).toBeNull()
    const r = (await title(p)).log.filter((x) => x.shownAt !== null).at(-1)!
    expect(r.end).toBe('gone')
    checkTiming('gone', r, { before: 1.5, exitFor: 0.2 })
  }
  await listen(t.page)
  await expect
    .poll(async () => (await pb(b.page, (p) => p.ui())).phase, { timeout: 20_000 })
    .toBe('serving')
  await t.page.waitForTimeout(2000)
  for (const p of [b.page, e.page]) expect((await title(p)).shown).toBe(3)
  expect((await title(t.page)).shown).toBe(0)

  for (const x of all) {
    expect(x.errors, x.errors.join('\n')).toEqual([])
    await x.context.close()
  }
})

test('a start held back past the serve is no introduction: the stability wait, a full freeze; the normal reveal kept', async ({
  browser,
}) => {
  test.setTimeout(180_000)
  const first = await open(browser, '/?e2e=1')
  const url = await pb(first.page, (p) => p.serverUrl)
  await first.context.close()
  // Bob (a bot) takes the first seat, so he serves; Tezuka receives.
  const bob = quiet(await new Client(url).create('pickleball', { nickname: 'Bob', devPerks: true }))
  const t = await open(browser, `/?room=${bob.roomId}&e2e=1`)
  await t.page.getByTestId('nickname').fill('Tezuka')
  await t.page.getByTestId('dev-key').fill(E2E_DEV_KEY)
  await t.page.getByTestId('join-room').click()
  await expect(t.page.getByTestId('ready')).toBeVisible()
  const serve = () => bob.send('serve', { ax: -1.5, az: -4.5, spin: 0 })
  /** Frames slower than 100 ms between two moments (the page's own clock). */
  const stalls = () =>
    t.page.evaluate(() => (window as unknown as { __gaps?: number[] }).__gaps?.length ?? 0)
  await t.page.evaluate(() => {
    const w = window as unknown as { __gaps: number[] }
    w.__gaps = []
    let last = 0
    const f = (now: number) => {
      if (last && now - last > 100) w.__gaps.push(now - last)
      last = now
      requestAnimationFrame(f)
    }
    requestAnimationFrame(f)
  })
  const lastTitle = async () => (await title(t.page)).log.at(-1)!
  const toNewGame = async () => {
    await expect
      .poll(async () => (await pb(t.page, (p) => p.ui())).phase, { timeout: 30_000 })
      .not.toBe('rally')
    await t.page.getByTestId('back-to-lobby').click()
    await expect.poll(async () => (await pb(t.page, (p) => p.ui())).phase).toBe('lobby')
    await t.page.getByTestId('ready').click()
  }

  // A. The stability wait: from the moment the title is waiting, the page draws a frame
  // only every ~150 ms (not smooth) for 1.6 s; Bob serves meanwhile.
  await t.page.getByTestId('ready').click()
  await t.page.evaluate(() => {
    const w = window as unknown as { __PB__: PB }
    const watch = setInterval(() => {
      if (w.__PB__.zoneTitle().waiting === 0) return
      clearInterval(watch)
      const end = performance.now() + 1600
      const chunk = () => {
        const stop = performance.now() + 150
        while (performance.now() < stop) {
          /* busy: a slow frame */
        }
        if (performance.now() < end) setTimeout(chunk, 5)
      }
      chunk()
    }, 1)
  })
  bob.send('ready', { ready: true })
  await expect.poll(async () => (await title(t.page)).waiting, { intervals: [5] }).toBe(1)
  serve()
  await expect.poll(async () => (await pb(t.page, (p) => p.ui())).phase).toBe('rally')
  await expect.poll(async () => (await title(t.page)).waiting, { timeout: 10_000 }).toBe(0)
  await t.page.waitForTimeout(800)
  const a = await lastTitle()
  expect(await stalls(), 'the page really stalled').toBeGreaterThanOrEqual(3)
  expect(a, 'A: shown after the serve').toMatchObject({ shownAt: null, skip: 'in-play' })
  expect((await title(t.page)).announced).toBe(0)
  expect(await said(t.page)).toEqual([])
  const raw = await pb(t.page, (p) => p.fxLog())
  const zoneA = raw.find((e) => e.kind === 'zone' && `${e.court}:${e.tick}` === a.key)!
  expect(
    raw.some((e) => e.kind === 'hit' && e.tick >= zoneA.tick),
    'A: the serve',
  ).toBe(true)

  // B. A full freeze across the game start and the serve: both are handled after it.
  await toNewGame()
  const frozen = t.page.evaluate(() => {
    const stop = performance.now() + 1500
    while (performance.now() < stop) {
      /* frozen */
    }
  })
  bob.send('ready', { ready: true })
  await new Promise((r) => setTimeout(r, 400))
  serve()
  await frozen
  await expect.poll(async () => (await title(t.page)).log.length, { timeout: 10_000 }).toBe(2)
  await expect.poll(async () => (await title(t.page)).current, { timeout: 10_000 }).toBeNull()
  const b = await lastTitle()
  console.log(`B (freeze): ${JSON.stringify(b)}`)
  // Skipped, or (the first frame drawn before the serve was handled) gone at once.
  if (b.shownAt === null) expect(b.skip).toBe('in-play')
  else {
    expect(b.end).toBe('in-play')
    checkTiming('B', b, { exitAt: 0, exitFor: 0.2 })
  }
  expect((await title(t.page)).announced).toBe(0)
  expect(await said(t.page)).toEqual([])

  // C. The scene ready on time: the normal reveal, announced once.
  await toNewGame()
  bob.send('ready', { ready: true })
  await allShowing([t.page], (b.shownAt === null ? 0 : 1) + 1)
  await allGone([t.page])
  const c = await lastTitle()
  expect(c).toMatchObject({ skip: null, end: 'time' })
  checkTiming('C', c, { exitAt: 1.5, exitFor: 0.45 })
  expect(await said(t.page)).toEqual(['Tezuka Zone'])
  checkTitles(
    'Tezuka',
    (await zoneEvents(t.page)).filter((e) => `${e.court}:${e.tick}` === c.key),
    {
      ...(await title(t.page)),
      log: [c],
      announced: 1,
    },
  )
  expect(t.errors, t.errors.join('\n')).toEqual([])
  await bob.leave(true)
  await t.context.close()
})

test('the zone event is not a ball event: no net-cord sound (Effects), and the spy hears a real hit', async ({
  browser,
}) => {
  test.setTimeout(120_000)
  const first = await open(browser, '/?e2e=1')
  const url = await pb(first.page, (p) => p.serverUrl)
  await first.context.close()
  const context = await browser.newContext({ viewport: { width: 960, height: 540 } })
  // Every synthesized sound (sfx.ts): its wave and starting pitch, as it starts.
  await context.addInitScript(() => {
    const w = window as unknown as { __sounds: [number, string, number][] }
    w.__sounds = []
    const last = new WeakMap<AudioParam, number>()
    const set = AudioParam.prototype.setValueAtTime
    AudioParam.prototype.setValueAtTime = function (this: AudioParam, v: number, t: number) {
      last.set(this, v)
      return set.call(this, v, t)
    }
    const start = OscillatorNode.prototype.start
    OscillatorNode.prototype.start = function (this: OscillatorNode, when?: number) {
      w.__sounds.push([performance.now() / 1000, this.type, last.get(this.frequency) ?? -1])
      return start.call(this, when)
    }
  })
  const page = await context.newPage()
  await page.goto('/?e2e=1')
  await listen(page)
  await page.getByTestId('nickname').fill('Tezuka')
  await page.getByTestId('dev-key').fill(E2E_DEV_KEY)
  await page.getByTestId('dev-room').check()
  await page.getByTestId('create-room').click() // a click: sound is allowed from here on
  await expect(page.getByTestId('room-code')).toHaveText(/^[A-Z2-9]{5}$/)
  const code = (await page.getByTestId('room-code').textContent()) ?? ''
  const bob = quiet(await new Client(url).joinById(code, { nickname: 'Bob' }))
  await page.getByTestId('ready').click()
  bob.send('ready', { ready: true })
  await allShowing([page], 1)
  await allGone([page])
  const sounds = () =>
    page.evaluate(() => (window as unknown as { __sounds: [number, string, number][] }).__sounds)
  const net = (list: [number, string, number][]) =>
    list.filter(([, type, f]) => type === 'sawtooth' && f === 180)
  // The game start brought a zone event and nothing else for the ball.
  const raw = await pb(page, (p) => p.fxLog())
  expect(raw.map((e) => e.kind)).toEqual(['zone'])
  expect(net(await sounds()), 'a net-cord sound for the zone event').toEqual([])
  // The spy works and sound is on: the athlete's serve is heard as a hit.
  const me = await pb(page, (p) => p.ui().sessionId)
  await expect.poll(async () => (await pb(page, (p) => p.ui())).serverId).toBe(me)
  await page.waitForTimeout(300)
  await page.keyboard.press('Space')
  await expect
    .poll(
      async () => (await sounds()).filter(([, type, f]) => type === 'triangle' && f >= 950).length,
    )
    .toBeGreaterThanOrEqual(1)
  const kinds = (await pb(page, (p) => p.fxLog())).map((e) => e.kind)
  if (!kinds.includes('net')) expect(net(await sounds())).toEqual([])
  await bob.leave(true)
  await context.close()
})

test('doubles, two secret athletes: one shared title, announced once', async ({ browser }) => {
  test.setTimeout(180_000)
  const first = await open(browser, '/?e2e=1')
  const url = await pb(first.page, (p) => p.serverUrl)
  await first.context.close()
  const ann = quiet(
    await new Client(url).create('pickleball', { nickname: 'Ann', mode: '2v2', devPerks: true }),
  )
  const code = ann.roomId
  const pages: Awaited<ReturnType<typeof open>>[] = []
  const join = async (nickname: string) => {
    const p = await open(browser, `/?room=${code}&e2e=1`, { width: 1280, height: 720 })
    await p.page.getByTestId('nickname').fill(nickname)
    await p.page.getByTestId('dev-key').fill(E2E_DEV_KEY)
    await p.page.getByTestId('join-room').click()
    await expect(p.page.getByTestId('ready')).toBeVisible()
    pages.push(p)
  }
  await join('Tezuka')
  const bob = quiet(await new Client(url).joinById(code, { nickname: 'Bob' }))
  await join('TEZUKA')
  const ids = await Promise.all(pages.map((p) => pb(p.page, (q) => q.ui().sessionId)))
  for (const p of pages) await p.page.getByTestId('ready').click()
  ann.send('ready', { ready: true })
  bob.send('ready', { ready: true })
  await allShowing(
    pages.map((p) => p.page),
    1,
  )
  // 1280x720: the card fits between the doubles HUD (two rows a team) and the far tags.
  for (const [i, p] of pages.entries()) {
    await expect.poll(async () => (await title(p.page)).dom?.state ?? '').toBe('in')
    const v = await title(p.page)
    expect(v.dom!.fit, `view ${i}`).toBe(true)
    expect(v.dom!.hud ?? 0).toBeLessThanOrEqual(v.dom!.stage!.y)
    checkClear(`doubles view ${i}`, v.dom!.stage!, (await pb(p.page, (q) => q.sightlines()))!)
  }
  await allGone(pages.map((p) => p.page))

  // 960x540: the doubles HUD reaches almost to the far tags; the card is drawn only if a
  // legible one fits between them (PLACEMENT), and is announced either way.
  for (const p of pages) await p.page.setViewportSize({ width: 960, height: 540 })
  await pages[0]!.page.getByTestId('back-to-lobby').click()
  await expect.poll(async () => (await pb(pages[0]!.page, (q) => q.ui())).phase).toBe('lobby')
  await readyAll(pages.map((p) => p.page))
  await allShowing(
    pages.map((p) => p.page),
    2,
  )
  for (const [i, p] of pages.entries()) {
    // The place it was given when it began (recorded, so a title over by now still counts).
    const v = await title(p.page)
    const key = v.log.filter((r) => r.shownAt !== null).at(-1)!.key
    const at = v.placements[key]!
    expect([at.width, at.height]).toEqual([960, 540])
    const room = (Math.floor(540 * 0.25) - 3 - (at.hudBottom + 4)) / 1.4
    console.log(
      `doubles 960x540 view ${i}: HUD ends at ${at.hudBottom.toFixed(0)} px, room for ${room.toFixed(1)} px type: ${at.fits ? 'drawn' : 'not drawn'}`,
    )
    expect(at.fits, `view ${i}`).toBe(room >= 18)
    if (at.fits && v.dom?.state === 'in')
      checkClear(`doubles 960 view ${i}`, v.dom.stage!, (await pb(p.page, (q) => q.sightlines()))!)
    if (!at.fits) await expect(p.page.getByTestId('zone-title-stage')).toHaveCount(0)
  }
  await allGone(pages.map((p) => p.page))
  await pages[0]!.page.waitForTimeout(1000)
  for (const [i, p] of pages.entries()) {
    const raw = await zoneEvents(p.page)
    expect(raw, `view ${i}`).toHaveLength(2)
    for (const e of raw) expect([...e.ids].sort()).toEqual([...ids].sort())
    const v = await title(p.page)
    expect([v.shown, v.announced], `view ${i}`).toEqual([2, 2])
    checkTitles(`view ${i}`, raw, v)
    // Announced for both, drawn or not.
    expect(await said(p.page)).toEqual(['Tezuka Zone', 'Tezuka Zone'])
    expect(p.errors, p.errors.join('\n')).toEqual([])
    await p.context.close()
  }
  await ann.leave(true)
  await bob.leave(true)
})

test('never over the ball or a paddle: both players at every camera distance, every spectator view, four screen sizes', async ({
  browser,
}) => {
  test.setTimeout(420_000)
  const { t, b, e } = await casual(browser)
  const players = [t.page, b.page]
  let n = 0
  let checked = 0
  for (const [w, h] of [
    [960, 540],
    [1280, 720],
    [1920, 1080],
    [1280, 1024],
  ] as const) {
    for (const p of [t.page, b.page, e.page]) await p.setViewportSize({ width: w, height: h })
    n += 1
    if (n === 1) await readyAll(players)
    else await newGame(b.page, players)
    await allShowing([b.page, e.page], n)
    // The band as drawn at this size (it depends on the window only), with the default
    // cameras live during the reveal.
    const bands: Box[] = []
    for (const [i, p] of [t.page, b.page, e.page].entries()) {
      await expect.poll(async () => (await title(p)).dom?.state ?? '').toBe('in')
      const v = await title(p)
      bands.push(v.dom!.stage!)
      checked += checkClear(
        `${w}x${h} view ${i}`,
        v.dom!.stage!,
        (await pb(p, (q) => q.sightlines()))!,
      )
      // Inside the window, below the HUD's top stack (scoreboard and message).
      expect(v.dom!.stage!.y).toBeGreaterThan(0)
      expect(v.dom!.hud ?? 0, `${w}x${h} view ${i}: over the HUD`).toBeLessThanOrEqual(
        v.dom!.stage!.y,
      )
    }
    expect(
      bands.every((x) => Math.abs(x.y - bands[0]!.y) < 1 && Math.abs(x.h - bands[0]!.h) < 1),
    ).toBe(true)
    const band = bands[0]!
    console.log(
      `${w}x${h}: band ${band.x.toFixed(0)},${band.y.toFixed(0)} ${band.w.toFixed(0)}x${band.h.toFixed(0)} (${((band.y / h) * 100).toFixed(1)}%–${(((band.y + band.h) / h) * 100).toFixed(1)}% of the height)`,
    )
    await allGone([t.page, b.page, e.page])
    // Every other camera, as the game holds for the serve.
    for (const [who, p] of [
      ['Tezuka', t.page],
      ['Bob', b.page],
    ] as const) {
      for (const d of ['close', 'normal', 'far']) {
        await p.getByTestId(`camera-${d}`).click()
        await settled(p)
        checked += checkClear(`${w}x${h} ${who} ${d}`, band, (await pb(p, (q) => q.sightlines()))!)
      }
      await p.getByTestId('camera-normal').click()
    }
    for (let v = 0; v < 3; v++) {
      await settled(e.page)
      checked += checkClear(
        `${w}x${h} spectator ${v}`,
        band,
        (await pb(e.page, (q) => q.sightlines()))!,
      )
      await e.page.getByTestId('camera-view').click()
    }
  }
  console.log(`points checked clear of the title: ${checked}`)
  for (const x of [t, b, e]) {
    expect(x.errors, x.errors.join('\n')).toEqual([])
    await x.context.close()
  }
})

test('reduced motion: a plain fade; low quality: no glow and no sweep', async ({ browser }) => {
  test.setTimeout(150_000)
  // Reduced motion, asked for by the system.
  const r = await open(browser, '/?e2e=1')
  await r.page.emulateMedia({ reducedMotion: 'reduce' })
  const bots = [await tezukaGame(r.page)]
  await expect
    .poll(async () => (await title(r.page)).dom?.state ?? '', { timeout: 20_000, intervals: [20] })
    .toBe('in')
  const rv = await title(r.page)
  expect(rv.dom).toMatchObject({ reduced: true, line: false, glint: false, sweep: false })
  const anim = await r.page.evaluate(() => {
    const name = (sel: string) => {
      const el = document.querySelector(sel)
      return el ? getComputedStyle(el).animationName : null
    }
    return {
      stage: name('[data-testid="zone-title-stage"]'),
      band: name('[data-testid="zone-title-band"]'),
      text: name('[data-testid="zone-title-text"]'),
      letter: name('.pb-zt-letter'),
    }
  })
  // Only the opacity fade: no scaling, no sliding letters, no opening flash.
  expect(anim).toEqual({ stage: 'pb-zt-fade', band: 'none', text: 'none', letter: 'none' })
  await allGone([r.page])
  expect(await said(r.page)).toEqual(['Tezuka Zone'])
  await r.context.close()

  // Low quality (remembered from an earlier visit, as the game does on a slow computer).
  const lowContext = await browser.newContext({ viewport: { width: 960, height: 540 } })
  await lowContext.addInitScript(() => {
    localStorage.setItem(
      'pickleball.quality',
      JSON.stringify({ dpr: 1, shadows: false, crowd: false, at: Date.now() }),
    )
  })
  const low = await lowContext.newPage()
  await low.goto('/?e2e=1')
  await listen(low)
  bots.push(await tezukaGame(low))
  await expect
    .poll(async () => (await title(low)).dom?.state ?? '', { timeout: 20_000, intervals: [20] })
    .toBe('in')
  const lv = await title(low)
  expect(lv.dom).toMatchObject({
    tier: 'low',
    reduced: false,
    glow: false,
    sweep: false,
    glint: true,
    line: true,
  })
  const shadow = await low.evaluate(
    () => getComputedStyle(document.querySelector('[data-testid="zone-title-text"]')!).textShadow,
  )
  expect(shadow).not.toContain('36, 86, 255') // no blue glow, only the dark legibility shadow
  await lowContext.close()

  // Full quality, for comparison: the glow and the sweep are there.
  const hi = await open(browser, '/?e2e=1')
  bots.push(await tezukaGame(hi.page))
  await expect
    .poll(async () => (await title(hi.page)).dom?.state ?? '', { timeout: 20_000, intervals: [20] })
    .toBe('in')
  const hv = await title(hi.page)
  if (hv.dom!.tier !== 'low')
    expect(hv.dom).toMatchObject({ glow: true, sweep: true, glint: true, line: true })
  await hi.context.close()
  for (const b of bots) await b.leave(true)
})

test('viewer: the preview title, cut short by the ball, reduced motion and low quality', async ({
  browser,
}) => {
  test.setTimeout(90_000)
  const v = await open(browser, '/?viewer&e2e&model=m1', undefined, false)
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
  type Preview = {
    current: { cut: string | null } | null
    shown: number
    log: TitleRecord[]
    looping: boolean
  }
  const state = () => viewer('title') as Promise<Preview>
  await expect(v.page.getByTestId('title-preview')).toBeVisible()
  await v.page.getByTestId('title-fire').click()
  await expect(v.page.getByTestId('zone-title-stage')).toBeVisible()
  await expect(v.page.getByTestId('zone-title')).toHaveAttribute('data-tier', 'high')
  await expect(v.page.getByTestId('zone-title-stage')).toBeHidden({ timeout: 5_000 })
  expect((await state()).log.at(-1)!.end).toBe('time')
  // The ball in play: out early.
  await viewer('fireTitle')
  await v.page.waitForTimeout(300)
  await v.page.getByTestId('title-ball').click()
  await expect(v.page.getByTestId('zone-title-stage')).toBeHidden({ timeout: 2_000 })
  const cut = (await state()).log.at(-1)!
  expect(cut.end).toBe('ball')
  checkTiming('viewer', cut, { before: 1.5, after: 0.6, exitFor: 0.25 })
  // Reduced motion and low quality, as the zone row sets them.
  await viewer('set', { zoneTier: 'low', zoneReduced: true })
  await v.page.waitForTimeout(100)
  await viewer('fireTitle')
  await expect(v.page.getByTestId('zone-title')).toHaveAttribute('data-reduced', 'true')
  await expect(v.page.getByTestId('zone-title')).toHaveAttribute('data-tier', 'low')
  await expect(v.page.getByTestId('zone-title-sweep')).toHaveCount(0)
  await expect(v.page.getByTestId('zone-title-stage')).toBeHidden({ timeout: 5_000 })
  const end = await state()
  expect([end.shown, end.current, end.looping]).toEqual([3, null, false])
  expect(v.errors, v.errors.join('\n')).toEqual([])
  await v.context.close()
})
