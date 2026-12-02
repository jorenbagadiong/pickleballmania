import { SECRET_LOOK } from '@pickleball/shared'
import { useEffect, useRef } from 'react'
import type { Object3D } from 'three'
import { frame } from '../../game/frame'
import { useReducedMotion } from '../../players/zone/useReducedMotion'
import { zoneTier } from '../../players/zone/zoneFx'
import { useUi } from '../../state/store'
import { zoneOnBall } from './ballTrailFx'
import { BallTrail, type TrailSource } from './BallTrail'

/**
 * The ball's energy trail in a game: only on the court in focus while a secret athlete
 * (the look the server gave) plays there. Everywhere else the ball keeps its usual trail.
 */
export function GameBallTrail() {
  const secret = useUi((s) => s.players.some((p) => p.look === SECRET_LOOK))
  return secret ? <SecretBallTrail /> : null
}

function SecretBallTrail() {
  const tier = useUi((s) => zoneTier(s))
  const reducedMotion = useReducedMotion()
  // While this trail is drawn, the ball's usual dot trail stands aside (Ball.tsx).
  useEffect(() => {
    frame.ballTrailFx = true
    return () => {
      frame.ballTrailFx = false
    }
  }, [])
  const source = useRef<TrailSource>({
    object: null as unknown as Object3D,
    free: false,
    rally: false,
    zone: 0,
    smashed: false,
    onFire: false,
  })
  // Replicated state only: the ball as drawn, the phase, and the pull on the drawn ball.
  const read = useRef((): TrailSource | null => {
    const mesh = frame.ballMesh
    const b = frame.world?.ball
    if (!mesh || !b) return null
    const s = source.current
    s.object = mesh
    s.free = b.visible && !b.held
    s.rally = useUi.getState().phase === 'rally'
    s.zone = zoneOnBall(b)
    s.smashed = frame.ballSmashed
    s.onFire = frame.ballOnFire
    return s
  }).current
  return <BallTrail id="game" read={read} tier={tier} reducedMotion={reducedMotion} />
}
