import { type CSSProperties, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { zoneTier } from '../../players/zone/zoneFx'
import { nowSeconds } from '../../net/session'
import { useUi } from '../../state/store'
import { gameZoneTitle } from './gameZoneTitle'
import {
  ANNOUNCEMENT,
  type TitlePlacement,
  type TitleTier,
  type ZoneTitleState,
  titleLook,
  titlePlacement,
} from './zoneTitleFx'

/** The last few titles' places, by title key, with what they were measured from (debug hook). */
export const titlePlacements = new Map<
  string,
  TitlePlacement & { hudBottom: number; width: number; height: number }
>()

/** The card's place, measured once when a title begins (one layout read per title). */
function measure(key: string): TitlePlacement {
  const hud = document.querySelector('[data-testid="hud-center"]')?.getBoundingClientRect()
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  const o = {
    width: window.innerWidth,
    height: window.innerHeight,
    hudBottom: hud && hud.height > 0 ? hud.bottom : 0,
    rem,
  }
  const at = titlePlacement(o)
  titlePlacements.delete(key)
  titlePlacements.set(key, { ...at, hudBottom: o.hudBottom, width: o.width, height: o.height })
  if (titlePlacements.size > 8) titlePlacements.delete(titlePlacements.keys().next().value!)
  return at
}

const WORDS = [
  { text: 'TEZUKA', className: 'pb-zt-tezuka' },
  { text: 'ZONE', className: 'pb-zt-zone' },
] as const

interface Props {
  title: ZoneTitleState
  /** The clock the title is timed by (s): the same one its events are scheduled on. */
  clock: () => number
  tier: TitleTier
}

/**
 * The TEZUKA ZONE title card (Phase D5): DOM only, drawn by CSS animations of transform
 * and opacity (index.css, `.pb-zt*`). It re-renders only when the title begins, its exit
 * begins or is brought forward, and when it ends. Mounted again halfway (or re-rendered),
 * the animations carry on from where they are rather than starting over. Hidden from
 * screen readers (the announcer below speaks for it) and from the mouse and keyboard.
 */
export function ZoneTitleOverlay({ title, clock, tier }: Props) {
  useSyncExternalStore(title.subscribe, title.getVersion)
  const placed = useRef<{ key: string; at: TitlePlacement } | null>(null)
  const c = title.current
  if (!c) return null
  if (placed.current?.key !== c.key) placed.current = { key: c.key, at: measure(c.key) }
  const at = placed.current.at
  if (!at.fits)
    // No room between the HUD and the name tags for a legible title: not drawn (the
    // live region still announces it).
    return (
      <div
        key={c.key}
        aria-hidden="true"
        data-testid="zone-title"
        data-key={c.key}
        data-fit="false"
        hidden
      />
    )
  const now = clock()
  const look = titleLook(tier, c.reduced)
  const style = {
    '--pb-zt-top': `${at.top.toFixed(1)}px`,
    '--pb-zt-size': `${at.size.toFixed(2)}px`,
    '--pb-zt-t0': `${(c.start - now).toFixed(3)}s`,
    '--pb-zt-t1': `${Math.min(0, c.exitAt - now).toFixed(3)}s`,
    '--pb-zt-out': `${c.exitFor}s`,
  } as CSSProperties
  let i = 0
  return (
    <div
      key={c.key}
      aria-hidden="true"
      data-testid="zone-title"
      data-key={c.key}
      data-fit="true"
      data-state={c.out ? 'out' : 'in'}
      data-cut={c.cut ?? ''}
      data-reduced={c.reduced ? 'true' : 'false'}
      data-tier={tier}
      className={`pb-zt${c.reduced ? ' pb-zt-reduced' : ''}${look.glow ? ' pb-zt-glow' : ''}`}
      style={style}
    >
      <div className={`pb-zt-stage${c.out ? ' pb-zt-out' : ''}`} data-testid="zone-title-stage">
        <div className="pb-zt-band" data-testid="zone-title-band" />
        {look.motion && <div className="pb-zt-line" data-testid="zone-title-line" />}
        <div className="pb-zt-text" data-testid="zone-title-text">
          {WORDS.map((w) => (
            <span key={w.text} className={`pb-zt-word ${w.className}`}>
              {[...w.text].map((ch) => (
                <span key={i} className="pb-zt-letter" style={{ '--i': i++ } as CSSProperties}>
                  {ch}
                </span>
              ))}
            </span>
          ))}
          {(look.motion || look.sweep) && (
            <span className="pb-zt-shine">
              {look.motion && <span className="pb-zt-glint" data-testid="zone-title-glint" />}
              {look.sweep && <span className="pb-zt-sweep" data-testid="zone-title-sweep" />}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

/** The game's title: the page's one title state, on the game's clock and quality step. */
export function GameZoneTitle() {
  const tier = useUi((s) => zoneTier(s))
  return <ZoneTitleOverlay title={gameZoneTitle} clock={nowSeconds} tier={tier} />
}

/** How long the announcement stays in the live region (s), so the next one is a change. */
const ANNOUNCE_SECONDS = 4

/**
 * A polite live region that says "Tezuka Zone" once per title. It is always mounted (from
 * the start screen on), so screen readers know it before anything is said. Only titles
 * that begin while it is mounted are announced: a remount never repeats one.
 */
export function ZoneTitleAnnouncer({ title }: { title: ZoneTitleState }) {
  const [text, setText] = useState('')
  const seen = useRef(title.announced)
  useEffect(() => {
    let clear = 0
    let say = 0
    const off = title.subscribe(() => {
      if (title.announced === seen.current) return
      seen.current = title.announced
      // Emptied first, so a second title soon after is still a change to announce.
      setText('')
      window.clearTimeout(say)
      window.clearTimeout(clear)
      say = window.setTimeout(() => setText(ANNOUNCEMENT), 30)
      clear = window.setTimeout(() => setText(''), ANNOUNCE_SECONDS * 1000)
    })
    return () => {
      off()
      window.clearTimeout(say)
      window.clearTimeout(clear)
    }
  }, [title])
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="sr-only"
      data-testid="zone-title-announcer"
    >
      {text}
    </div>
  )
}
