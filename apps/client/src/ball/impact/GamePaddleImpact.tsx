import { SECRET_LOOK } from '@pickleball/shared'
import { useEffect, useRef, useState } from 'react'
import { fxEpoch, latestState, onFx } from '../../net/session'
import { useReducedMotion } from '../../players/zone/useReducedMotion'
import { zoneTier } from '../../players/zone/zoneFx'
import { useUi } from '../../state/store'
import { ImpactState, type ImpactWatch, tidyImpacts } from './impactFx'
import { PaddleImpact } from './PaddleImpact'

/** A player seated on the court in focus (the coach counts: the server's `zone` rules it out). */
function isPlayer(id: string): boolean {
  for (const p of useUi.getState().players) if (p.id === id) return true
  return false
}

/**
 * The paddle impact in a game: only on the court in focus while a secret athlete (the
 * look the server gave) plays there. Which hits show is the server's call alone: the
 * `hit` event's `zone` and `serve` (see impactFx.ts), never a name or look here.
 */
export function GamePaddleImpact() {
  const secret = useUi((s) => s.players.some((p) => p.look === SECRET_LOOK))
  return secret ? <SecretPaddleImpact /> : null
}

function SecretPaddleImpact() {
  const tier = useUi((s) => zoneTier(s))
  const reducedMotion = useReducedMotion()
  const [state] = useState(() => new ImpactState())
  const watch = useRef<ImpactWatch>({ epoch: fxEpoch(), serving: false })

  // Every server event for the court in focus, with the time it is to be shown.
  useEffect(() => onFx((e, at) => void state.receive(e, at, isPlayer)), [state])

  // Once per frame: another room, court or leaving drops everything; a new serve drops
  // the previous rally's waiting impacts (those showing finish); a player gone takes
  // theirs along (tidyImpacts).
  const now = useRef({ epoch: 0, serving: false, tick: 0 })
  const tidy = useRef((s: ImpactState) => {
    // Written in place: nothing is allocated per frame.
    const n = now.current
    n.epoch = fxEpoch()
    n.serving = useUi.getState().phase === 'serving'
    n.tick = latestState()?.tick ?? 0
    tidyImpacts(s, watch.current, n, isPlayer)
  }).current

  return (
    <PaddleImpact id="game" state={state} tier={tier} reducedMotion={reducedMotion} tidy={tidy} />
  )
}
