import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  type Camera,
  type Mesh,
  PerspectiveCamera,
  type Points,
  type Scene,
  Vector2,
  Vector3,
  type WebGLRenderer,
} from 'three'
import { frame } from '../../game/frame'
import { BALL_VISUAL_RADIUS, screenRadius } from '../trail/ballTrailFx'
import {
  type ImpactInfo,
  type ImpactState,
  type ImpactTier,
  impactConfig,
  impactCounts,
  paddleImpacts,
} from './impactFx'
import { createImpactResources } from './impactResources'

interface Props {
  /** Who draws it (for the debug hook). */
  id: string
  /** The queue and pool, fed with server events by the parent. */
  state: ImpactState
  tier: ImpactTier
  reducedMotion: boolean
  /**
   * Called once per frame before anything is shown: the parent drops what no longer
   * applies (a new rally, another room or court, a player gone).
   */
  tidy?: (state: ImpactState) => void
  /** The clock events are timed by (s): the game's frame time unless given. */
  clock?: () => number
}

const frameClock = () => frame.now

/**
 * The TEZUKA paddle impact (Phase D4): at each server-confirmed return by the granted
 * athlete, a burst at the contact point, a shockwave ring across the return direction,
 * and particles flying out along it. Shown when the drawn world reaches the hit, as the
 * game's other hit effects are. Two draw calls while showing, none otherwise.
 */
export function PaddleImpact({ id, state, tier, reducedMotion, tidy, clock = frameClock }: Props) {
  const quads = useRef<Mesh>(null)
  const points = useRef<Points>(null)
  const config = useMemo(() => impactConfig(tier, reducedMotion), [tier, reducedMotion])
  const [res] = useState(() => createImpactResources(config))
  const [scratch] = useState(() => ({
    at: new Vector3(),
    view: new Vector3(),
    size: new Vector2(),
  }))
  const [info] = useState<ImpactInfo>(() => ({
    id,
    tier,
    reducedMotion,
    active: 0,
    waiting: 0,
    shown: 0,
    draws: 0,
    particles: 0,
    skipped: state.skipped,
    log: state.log,
    slots: state.slots,
    mask: { x: 0, y: 0, r: 0 },
  }))

  useEffect(() => {
    res.configure(config)
    info.tier = tier
    info.reducedMotion = reducedMotion
  }, [res, config, info, tier, reducedMotion])

  useEffect(() => {
    impactCounts.mounted += 1
    paddleImpacts.set(id, info)
    return () => {
      if (paddleImpacts.get(id) === info) paddleImpacts.delete(id)
      state.clear()
      res.dispose()
      impactCounts.disposed += 1
    }
  }, [id, info, res, state])

  // Right before drawing: the ball's disc on screen for this very camera, so nothing of
  // the impact is drawn over the ball (as the D3 trail does).
  const placeMask = useMemo(
    () => (renderer: WebGLRenderer, _scene: Scene, camera: Camera) => {
      const o = frame.ballMesh
      if (!o || !o.visible) {
        res.mask(0, 0, 0)
        return
      }
      const at = scratch.at.setFromMatrixPosition(o.matrixWorld)
      const depth = -scratch.view.copy(at).applyMatrix4(camera.matrixWorldInverse).z
      const size = renderer.getDrawingBufferSize(scratch.size)
      at.project(camera)
      const fov = camera instanceof PerspectiveCamera ? camera.fov : 50
      const r = at.z < 1 ? screenRadius(BALL_VISUAL_RADIUS, depth, fov, size.y) : 0
      const x = (at.x * 0.5 + 0.5) * size.x
      const y = (at.y * 0.5 + 0.5) * size.y
      res.mask(x, y, r)
      info.mask.x = x
      info.mask.y = y
      info.mask.r = r
    },
    [info, res, scratch],
  )

  useFrame((three) => {
    const q = quads.current
    const p = points.current
    if (!q || !p) return
    tidy?.(state)
    const now = clock()
    const active = state.step(now)
    info.active = active
    info.waiting = state.waiting
    info.shown = state.shown
    const showing = active > 0
    const flying = showing && config.particles > 0
    q.visible = showing
    p.visible = flying
    info.draws = (showing ? 1 : 0) + (flying ? 1 : 0)
    info.particles = flying ? config.particles : 0
    if (!showing) return
    const cam = three.camera as PerspectiveCamera
    const fov = ((cam.fov ?? 50) * Math.PI) / 180
    const scale = (three.size.height * three.viewport.dpr) / (2 * Math.tan(fov / 2))
    res.set(state.slots, now, scale)
  })

  return (
    <>
      <mesh
        ref={quads}
        name="paddle-impact"
        geometry={res.quadGeometry}
        material={res.quads}
        renderOrder={6}
        frustumCulled={false}
        visible={false}
        onBeforeRender={placeMask}
      />
      <points
        ref={points}
        name="paddle-impact-particles"
        geometry={res.pointGeometry}
        material={res.points}
        renderOrder={7}
        frustumCulled={false}
        visible={false}
      />
    </>
  )
}
