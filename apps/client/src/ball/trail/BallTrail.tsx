import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  type Camera,
  type Mesh,
  type Object3D,
  PerspectiveCamera,
  type Scene,
  Vector2,
  Vector3,
  type WebGLRenderer,
} from 'three'
import { approach } from '../../players/zone/zoneFx'
import {
  BALL_VISUAL_RADIUS,
  type TrailInfo,
  TrailState,
  type TrailTier,
  advancePhase,
  ballTrails,
  clampLength,
  clampSpeed,
  screenRadius,
  trailConfig,
  trailCounts,
  trailSeconds,
} from './ballTrailFx'
import { createTrailResources } from './trailResources'

/** The drawn ball, as the trail reads it once per frame. */
export interface TrailSource {
  /** The ball's mesh as drawn. */
  object: Object3D
  /** In play: neither held for a serve nor hidden. */
  free: boolean
  /** A rally is on. */
  rally: boolean
  /** 0..1: the server's TEZUKA ZONE pull on the drawn ball (0: none). */
  zone: number
  smashed: boolean
  onFire: boolean
}

interface Props {
  /** Who draws it (for the debug hook): 'game' or 'viewer'. */
  id: string
  read: () => TrailSource | null
  tier: TrailTier
  reducedMotion: boolean
  /** 0.1..1 of the longest trail. */
  length?: number
  /** 0.5..2: how fast the energy segments travel. */
  speed?: number
  /** Freezes the clock (developer viewer). */
  paused?: boolean
}

/** How fast the shot's energy (brightness from speed), smash and fire colours change (1/s). */
const EASE = 8

/**
 * The ball's energy trail (Tezuka Phase D3): a ribbon through where the ball has been
 * drawn over the last moments, brightest at the ball. Mount it after <Ball/> so it reads
 * the ball where it is drawn this frame. One draw call; nothing at all while hidden.
 */
export function BallTrail({
  id,
  read,
  tier,
  reducedMotion,
  length = 1,
  speed = 1,
  paused = false,
}: Props) {
  const mesh = useRef<Mesh>(null)
  const config = useMemo(() => trailConfig(tier, reducedMotion), [tier, reducedMotion])
  const [res] = useState(() => createTrailResources(config))
  const [trail] = useState(() => new TrailState())
  const live = useRef({
    clock: 0,
    phase: 0,
    energy: 0,
    smash: 0,
    fire: 0,
    object: null as Object3D | null,
  })
  const [scratch] = useState(() => ({
    at: new Vector3(),
    view: new Vector3(),
    size: new Vector2(),
  }))
  const [info] = useState<TrailInfo>(() => ({
    id,
    visible: false,
    tier,
    reducedMotion,
    length: clampLength(length),
    speed: clampSpeed(speed),
    span: 0,
    seconds: trailSeconds(length),
    points: 0,
    samples: 0,
    phase: 0,
    level: 0,
    zone: 0,
    draws: 0,
    clears: 0,
    lastEvent: 'none',
    positions: res.points,
    mask: { x: 0, y: 0, r: 0 },
  }))

  useEffect(() => {
    res.configure(config)
    info.tier = tier
    info.reducedMotion = reducedMotion
  }, [res, config, info, tier, reducedMotion])

  useEffect(() => {
    trailCounts.mounted += 1
    ballTrails.set(id, info)
    return () => {
      if (ballTrails.get(id) === info) ballTrails.delete(id)
      res.dispose()
      trailCounts.disposed += 1
    }
  }, [id, info, res])

  // Right before the trail is drawn: the ball's disc on screen for this very camera, so
  // no part of the trail is drawn over it.
  const placeMask = useMemo(
    () => (renderer: WebGLRenderer, _scene: Scene, camera: Camera) => {
      const o = live.current.object
      if (!o) return
      const at = scratch.at.setFromMatrixPosition(o.matrixWorld)
      const depth = -scratch.view.copy(at).applyMatrix4(camera.matrixWorldInverse).z
      const size = renderer.getDrawingBufferSize(scratch.size)
      at.project(camera)
      const fov = camera instanceof PerspectiveCamera ? camera.fov : 50
      const r = at.z < 1 ? screenRadius(BALL_VISUAL_RADIUS, depth, fov, size.y) : 0
      const x = (at.x * 0.5 + 0.5) * size.x
      const y = (at.y * 0.5 + 0.5) * size.y
      // One CSS pixel is pixelRatio drawing-buffer pixels: the minimum width is the same
      // to the eye on any display.
      const cssPx = (renderer.getPixelRatio() * 2 * Math.tan((fov * Math.PI) / 360)) / size.y
      res.mask(x, y, r, cssPx)
      info.mask.x = x
      info.mask.y = y
      info.mask.r = r
    },
    [info, res, scratch],
  )

  useFrame((_state, delta) => {
    const m = mesh.current
    if (!m) return
    // The trail keeps real time (after a stalled frame it still reaches back exactly as
    // far); only the easing is capped, so a stall doesn't make colours jump.
    const elapsed = paused ? 0 : Math.max(0, delta)
    const dt = Math.min(elapsed, 0.1)
    const l = live.current
    l.clock += elapsed
    const len = clampLength(length)
    const spd = clampSpeed(speed)
    info.length = len
    info.speed = spd
    info.seconds = trailSeconds(len)

    const src = read()
    l.object = src?.object ?? null
    let ball = null
    if (src) {
      const at = src.object.getWorldPosition(scratch.at)
      ball = {
        x: at.x,
        y: at.y,
        z: at.z,
        free: src.free && src.object.visible,
        rally: src.rally,
        zone: src.zone,
      }
    }
    trail.step(ball, l.clock, elapsed)
    info.samples = trail.history.size
    info.clears = trail.clears
    if (trail.last !== 'none') info.lastEvent = trail.last
    info.level = trail.level

    const span =
      trail.level > 0
        ? trail.history.resample(info.seconds, config.points, res.points, res.zone)
        : 0
    const shown = span > 0
    m.visible = shown
    info.visible = shown
    info.span = span
    if (!shown) {
      res.commit(0)
      info.points = 0
      info.draws = 0
      info.zone = 0
      return
    }
    l.phase = advancePhase(l.phase, dt, spd, config.flow)
    // Faster shots glow a little brighter (6 m/s: none; 20 m/s and up: all of it).
    const energy = Math.min(1, Math.max(0, (trail.history.speed() - 6) / 14))
    l.energy = approach(l.energy, energy, EASE, dt)
    l.smash = approach(l.smash, src?.smashed ? 1 : 0, EASE, dt)
    l.fire = approach(l.fire, src?.onFire ? 1 : 0, EASE, dt)
    res.set(trail.level, l.phase, l.energy, l.smash, l.fire)
    res.commit(config.points)
    let zone = 0
    for (let i = 0; i < config.points; i++) zone = Math.max(zone, res.zone[i]!)
    info.zone = zone
    info.phase = l.phase
    info.points = config.points
    info.draws = 1
  })

  return (
    <mesh
      ref={mesh}
      name="ball-trail"
      geometry={res.geometry}
      material={res.material}
      renderOrder={5}
      frustumCulled={false}
      visible={false}
      onBeforeRender={placeMask}
    />
  )
}
