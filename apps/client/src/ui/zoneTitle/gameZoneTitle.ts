/**
 * The TEZUKA ZONE title in a game (Phase D5): one title state for the whole page, fed the
 * server's events for the court in focus. It lives outside React, so a remount never
 * replays a title or its announcement, and it is listening before a room is even joined
 * (training sends its event right as it starts).
 *
 * Nothing runs per frame while idle: a frame loop runs only while a title waits or shows.
 */
import { focusCourt, fxEpoch, nowSeconds, onFx } from '../../net/session'
import { useUi } from '../../state/store'
import { CALM_FRAME, CALM_FRAMES, type TitleContext, ZoneTitleState } from './zoneTitleFx'

export const gameZoneTitle = new ZoneTitleState()

const REDUCED = '(prefers-reduced-motion: reduce)'

/** Seated on the court in focus and connected. */
function present(id: string): boolean {
  for (const p of useUi.getState().players) if (p.id === id) return p.connected
  return false
}

/** Written in place each step: nothing is allocated per frame. */
const ctx: TitleContext = {
  epoch: 0,
  inPlay: false,
  present,
  reduced: false,
  smooth: false,
  settled: false,
}
function context(): TitleContext {
  ctx.epoch = fxEpoch()
  ctx.inPlay = useUi.getState().phase === 'rally'
  ctx.reduced = typeof window !== 'undefined' && !!window.matchMedia?.(REDUCED).matches
  return ctx
}

/**
 * Runs `state.step` on each animation frame while it is busy, and stops when it isn't.
 * It also tells the title whether frames are coming smoothly (CALM_FRAMES in a row).
 */
export function titleLoop(state: ZoneTitleState, read: () => TitleContext, clock: () => number) {
  let raf = 0
  let last = -1
  let calm = 0
  const frame = (t: number) => {
    raf = 0
    const s = t / 1000
    calm = last >= 0 && s - last < CALM_FRAME ? calm + 1 : 0
    last = s
    const c = read()
    c.smooth = calm >= CALM_FRAMES
    c.settled = calm >= 1
    if (state.step(clock(), c)) raf = requestAnimationFrame(frame)
  }
  return {
    wake() {
      if (raf || !state.busy) return
      last = -1
      calm = 0
      raf = requestAnimationFrame(frame)
    },
    stop() {
      if (raf) cancelAnimationFrame(raf)
      raf = 0
    },
    get running() {
      return raf !== 0
    },
  }
}

const loop = titleLoop(gameZoneTitle, context, nowSeconds)
let unsubscribe: (() => void) | null = null

/**
 * Starts listening (idempotent). Returns a stop for React's effect cleanup; the state is
 * kept either way, so nothing already seen is shown again.
 */
export function bindGameZoneTitle(): () => void {
  if (!unsubscribe) {
    unsubscribe = onFx((e, at) => {
      // A hit puts the ball in play: a title held back past it never begins.
      if (e.kind === 'hit') gameZoneTitle.play(e, at, focusCourt(), fxEpoch())
      if (e.kind !== 'zone') return
      gameZoneTitle.receive(e, at, focusCourt(), fxEpoch())
      loop.wake()
    })
    loop.wake() // bound again (React's StrictMode) with something still on
  }
  // Leaving, or another room or court, while a title shows: the loop is still running
  // then, and the next frame sees the new epoch and clears it.
  return () => {
    unsubscribe?.()
    unsubscribe = null
    loop.stop()
  }
}

/** For the debug hook: whether a frame loop is running now. */
export function titleLoopRunning(): boolean {
  return loop.running
}
