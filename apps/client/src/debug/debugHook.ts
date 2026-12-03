import { WIRE, fromWire } from '@pickleball/shared'
import { type Object3D, Vector3 } from 'three'
import { frame } from '../game/frame'
import { SERVER_URL } from '../net/config'
import {
  focusCourt,
  focusedCourt,
  latestState,
  latestZoneDebug,
  nowSeconds,
  onFx,
  pendingFx,
  prediction,
  startBallLog,
} from '../net/session'
import { FACE_CENTER } from '../players/athlete/grip'
import { impactCounts, paddleImpacts } from '../ball/impact/impactFx'
import { gameZoneTitle, titleLoopRunning } from '../ui/zoneTitle/gameZoneTitle'
import { titlePlacements } from '../ui/zoneTitle/ZoneTitle'
import { ballTrails, trailCounts } from '../ball/trail/ballTrailFx'
import { zoneFields, zoneFxCounts } from '../players/zone/zoneFx'
import { useUi } from '../state/store'

interface PlayerView {
  slot: number
  spot: number
  nickname: string
  look: string
  x: number
  z: number
  ready: boolean
  connected: boolean
  lastSeq: number
  swingSeq: number
  swingJump: boolean
}

/**
 * Read-only inspection hook for automated two-browser tests (and debugging).
 * Installed in dev mode, or in any build when the URL contains `?e2e`.
 * It can only read state — it cannot send anything the normal UI can't.
 */
export function installDebugHook(): void {
  if (!import.meta.env.DEV && !new URLSearchParams(window.location.search).has('e2e')) return
  const v = new Vector3()
  Object.assign(window, {
    __PB__: {
      serverUrl: SERVER_URL,
      ui: () => useUi.getState(),
      state: () => {
        const room = latestState()
        const s = focusedCourt()
        if (!room || !s?.players || !s.ball) return null
        const players: Array<PlayerView & { id: string }> = []
        s.players.forEach((p, id) => {
          const pv = p as unknown as PlayerView
          players.push({
            id,
            slot: pv.slot,
            spot: pv.spot,
            nickname: pv.nickname,
            look: pv.look,
            x: fromWire(pv.x, WIRE.position),
            z: fromWire(pv.z, WIRE.position),
            ready: pv.ready,
            connected: pv.connected,
            lastSeq: pv.lastSeq,
            swingSeq: pv.swingSeq,
            swingJump: pv.swingJump,
          })
        })
        const b = s.ball
        return {
          phase: s.phase,
          tick: room.tick,
          message: s.message,
          lastHitSlot: s.lastHitSlot,
          servingSlot: s.servingSlot,
          mode: room.mode,
          scores: [s.score0, s.score1],
          serverId: s.serverId,
          players,
          ball: {
            x: fromWire(b.x, WIRE.position),
            y: fromWire(b.y, WIRE.position),
            z: fromWire(b.z, WIRE.position),
            vx: fromWire(b.vx, WIRE.ballSpeed),
            vy: fromWire(b.vy, WIRE.ballSpeed),
            vz: fromWire(b.vz, WIRE.ballSpeed),
            steerX: fromWire((b as { steerX?: number }).steerX ?? 0, WIRE.steer),
            steerZ: fromWire((b as { steerZ?: number }).steerZ ?? 0, WIRE.steer),
            steerTarget: (b as { steerTarget?: string }).steerTarget ?? '',
            bounced: (b as { bounced?: boolean }).bounced ?? false,
            mustBounce: (b as { mustBounce?: boolean }).mustBounce ?? false,
            visible: b.visible,
            held: b.held,
          },
        }
      },
      /** TEZUKA ZONE diagnostics (the secret athlete only, with PICKLEBALL_ZONE_DEBUG=1). */
      zone: () => latestZoneDebug(),
      /** Every ball state decoded from now on, by server tick (court 1). */
      ballLog: () => Object.fromEntries(startBallLog()),
      /**
       * Every paddle drawn: whose it is, which bone holds it, and where it and both
       * hands are in the world.
       */
      paddles: () => {
        const out: { player: string; bone: string; paddle: number[]; hands: number[][] }[] = []
        const at = (o: Object3D | undefined): number[] =>
          o ? o.getWorldPosition(new Vector3()).toArray() : []
        frame.scene?.traverse((o) => {
          if (o.name !== 'paddle' || !o.parent) return
          let body: Object3D | null = o.parent
          while (body && !body.getObjectByName('hand_l')) body = body.parent
          out.push({
            player: String(o.userData.player ?? ''),
            bone: o.parent.name,
            paddle: at(o),
            hands: [at(body?.getObjectByName('hand_l')), at(body?.getObjectByName('hand_r'))],
          })
        })
        return out
      },
      /**
       * From the first call on: for every hit the server confirms, how far the hitter's
       * drawn paddle face is from the contact point when the hit is shown (meters).
       */
      hits: () => startHitLog(),
      /** Since `hits()` was first called: the worst drawn-versus-controller paddle gap (m). */
      fidelity: () => worstFidelity,
      /** The local player's last swing or serve as the input saw it (curve, mouse speed). */
      localShot: () => ({ ...frame.localShot, aim: { ...frame.localShot.aim } }),
      /**
       * TEZUKA ZONE fields as drawn (Phase D1): each one's presentation state, strength,
       * detail, state log, and where it is against its player's drawn position.
       */
      zoneFx: () => {
        const fields = [...zoneFields.values()].map((f) => {
          let at: { x: number; z: number; playerX: number; playerZ: number } | null = null
          frame.scene?.traverse((o) => {
            if (at || o.name !== 'zone-field' || o.userData.player !== f.id || !o.parent) return
            const w = o.getWorldPosition(new Vector3())
            const p = o.parent.getWorldPosition(new Vector3())
            at = { x: w.x, z: w.z, playerX: p.x, playerZ: p.z }
          })
          // D2: how far the ribbons' start (last frame drawn) is from the ball as drawn.
          const ball = frame.ballMesh?.getWorldPosition(new Vector3())
          const from = f.ribbonFrom
          const ribbonGap =
            ball && from ? Math.hypot(ball.x - from.x, ball.y - from.y, ball.z - from.z) : null
          return {
            ...f,
            ribbonFrom: from ? { ...from } : null,
            ribbonGap,
            log: f.log.map((e) => ({ ...e })),
            ...(at ?? {}),
          }
        })
        // The ball as drawn on the frame the fields were drawn (D2 checks compare with it).
        const d = frame.world?.ball
        const drawn = d
          ? {
              held: d.held,
              visible: d.visible,
              steerTarget: d.steerTarget,
              pull: Math.hypot(d.steerX, d.steerZ),
            }
          : null
        return { fields, ...zoneFxCounts, drawn, at: frame.now }
      },
      /**
       * The ball's energy trail (Phase D3) as drawn: each one's state, and its points
       * (world m, newest first) copied out of the live buffer.
       */
      ballTrail: () => {
        const trails = [...ballTrails.values()].map((t) => ({
          ...t,
          mask: { ...t.mask },
          positions: Array.from(t.positions.subarray(0, t.points * 3)),
        }))
        const b = frame.ballMesh?.getWorldPosition(new Vector3())
        return {
          trails,
          ...trailCounts,
          ball: b ? { x: b.x, y: b.y, z: b.z, visible: frame.ballMesh!.visible } : null,
          /** The ball's usual dot trail stands aside for D3 (only in a secret athlete's game). */
          dotTrailAside: frame.ballTrailFx,
          at: frame.now,
        }
      },
      /**
       * From the first call on: every server event for the court in focus as received,
       * with the time it is to be shown (bounded), independently of any effect.
       */
      fxLog: () => startFxLog(),
      /**
       * The paddle impact (Phase D4) as drawn: what is showing and waiting, every event
       * it was given and what became of it (bounded log), and why any were skipped.
       */
      paddleImpact: () => ({
        impacts: [...paddleImpacts.values()].map((i) => ({
          ...i,
          skipped: { ...i.skipped },
          log: i.log.map((r) => ({ ...r })),
          slots: i.slots.map((s) => ({ ...s })),
          mask: { ...i.mask },
        })),
        ...impactCounts,
        at: frame.now,
      }),
      /**
       * From the first call on: where the ball was drawn on every frame it was drawn
       * (`[t, x, y, z, inPlay, rally]`, world m, by frame time), recorded as it is drawn,
       * independently of any effect. `inPlay` is 0 while it is held for a serve; `rally`
       * is 1 while the phase is a rally.
       */
      ballPath: () => startBallPath(),
      /**
       * The TEZUKA ZONE title (Phase D5): the page's title state (what shows and waits,
       * every event it was given and what became of it, announcements), whether its frame
       * loop runs, the title as drawn (DOM boxes, CSS px) and what the live region says.
       */
      zoneTitle: () => {
        const t = gameZoneTitle
        const el = (id: string) => document.querySelector(`[data-testid="${id}"]`)
        const box = (id: string) => {
          const r = el(id)?.getBoundingClientRect()
          return r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null
        }
        const root = el('zone-title') as HTMLElement | null
        return {
          current: t.current ? { ...t.current, ids: [...t.current.ids] } : null,
          waiting: t.waiting,
          shown: t.shown,
          announced: t.announced,
          skipped: { ...t.skipped },
          log: t.log.map((r) => ({ ...r, ids: [...r.ids] })),
          looping: titleLoopRunning(),
          now: nowSeconds(),
          dom: root
            ? {
                key: root.dataset.key,
                fit: root.dataset.fit === 'true',
                size: parseFloat(getComputedStyle(root).fontSize),
                hud:
                  document.querySelector('[data-testid="hud-center"]')?.getBoundingClientRect()
                    .bottom ?? null,
                state: root.dataset.state,
                cut: root.dataset.cut,
                reduced: root.dataset.reduced === 'true',
                tier: root.dataset.tier,
                stage: box('zone-title-stage'),
                band: box('zone-title-band'),
                text: box('zone-title-text'),
                line: !!el('zone-title-line'),
                glint: !!el('zone-title-glint'),
                sweep: !!el('zone-title-sweep'),
                glow: root.classList.contains('pb-zt-glow'),
                pointerEvents: getComputedStyle(root).pointerEvents,
                ariaHidden: root.getAttribute('aria-hidden'),
              }
            : null,
          announcer: el('zone-title-announcer')?.textContent ?? null,
          /** Where each recent title was placed, by key, and what from. */
          placements: Object.fromEntries(titlePlacements),
        }
      },
      /**
       * Where the ball and every paddle are on screen right now (CSS px, page): the ball's
       * middle, and each paddle's face and grip. For checking nothing covers them.
       */
      sightlines: () => {
        const cam = frame.camera
        const canvas = document.querySelector('canvas')
        if (!cam || !canvas) return null
        const r = canvas.getBoundingClientRect()
        const screen = (p: Vector3) => {
          p.project(cam)
          return {
            x: r.left + ((p.x + 1) / 2) * r.width,
            y: r.top + ((1 - p.y) / 2) * r.height,
            front: p.z < 1,
          }
        }
        const mesh = frame.ballMesh
        const ball = mesh && mesh.visible ? screen(mesh.getWorldPosition(new Vector3())) : null
        const paddles: {
          id: unknown
          face: ReturnType<typeof screen>
          grip: ReturnType<typeof screen>
        }[] = []
        frame.scene?.traverse((o) => {
          if (o.name !== 'paddle') return
          let shown = true
          for (let q: Object3D | null = o; q; q = q.parent) if (!q.visible) shown = false
          if (!shown) return
          paddles.push({
            id: o.userData.player,
            face: screen(o.localToWorld(new Vector3(0, -FACE_CENTER, 0))),
            grip: screen(o.localToWorld(new Vector3(0, 0, 0))),
          })
        })
        // Each player on the court in focus, head and feet (as replicated).
        const players: {
          id: string
          head: ReturnType<typeof screen>
          feet: ReturnType<typeof screen>
        }[] = []
        focusedCourt()?.players?.forEach((p, id) => {
          const x = fromWire((p as unknown as PlayerView).x, WIRE.position)
          const z = fromWire((p as unknown as PlayerView).z, WIRE.position)
          players.push({
            id,
            head: screen(new Vector3(x, 1.8, z)),
            feet: screen(new Vector3(x, 0, z)),
          })
        })
        // Each name tag (NameTag: a sprite always LABEL_PX = 20 CSS px tall, drawn over
        // everything): its box on screen.
        const tags: { top: number; bottom: number; left: number; right: number }[] = []
        frame.scene?.traverse((o) => {
          if (o.type !== 'Sprite' || o.renderOrder !== 10) return
          for (let q: Object3D | null = o; q; q = q.parent) if (!q.visible) return
          const c = screen(o.getWorldPosition(new Vector3()))
          if (!c.front) return
          const half = (20 * o.scale.x) / o.scale.y / 2
          tags.push({ top: c.y - 10, bottom: c.y + 10, left: c.x - half, right: c.x + half })
        })
        return {
          ball,
          paddles,
          players,
          tags,
          view: { w: window.innerWidth, h: window.innerHeight },
        }
      },
      /** Renderer counters for the last frame. */
      render: () => {
        const info = frame.gl?.info
        return info
          ? {
              calls: info.render.calls,
              triangles: info.render.triangles,
              ...info.memory,
              programs: info.programs?.length ?? 0,
            }
          : null
      },
      /** Where the camera is, and which court is in focus. */
      camera: () => {
        const p = frame.camera?.position
        return p ? { x: p.x, y: p.y, z: p.z, court: focusCourt() } : null
      },
      predicted: () => ({
        x: prediction.pos.x,
        z: prediction.pos.z,
        pending: prediction.pendingCount,
        correction: prediction.correctionSize,
      }),
      /** Screen (CSS px, relative to the canvas) of a point on the ground. */
      project: (x: number, z: number) => {
        const cam = frame.camera
        const canvas = document.querySelector('canvas')
        if (!cam || !canvas) return null
        v.set(x, 0, z).project(cam)
        const r = canvas.getBoundingClientRect()
        return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height }
      },
    },
  })
}

/** Every server event received since `fxLog()` was first called (bounded). */
const fxLog: Array<Record<string, unknown>> = []
let fxLogOn = false
function startFxLog(): Array<Record<string, unknown>> {
  if (!fxLogOn) {
    fxLogOn = true
    onFx((e, at) => {
      fxLog.push({ ...e, at })
      if (fxLog.length > 600) fxLog.shift()
    })
  }
  return fxLog.map((e) => ({ ...e }))
}

/** The drawn ball, frame by frame (bounded): `[t, x, y, z, inPlay, rally]`. */
const ballPath: number[][] = []
const BALL_PATH_LIMIT = 4000
let ballPathOn = false

/**
 * Records on every animation frame, whether or not the ball is in view (a hook on its
 * drawing would miss the frames where it is out of view): its position and the frame's
 * time, read together, once per frame drawn.
 */
function startBallPath(): number[][] {
  if (!ballPathOn) {
    ballPathOn = true
    const at = new Vector3()
    const tick = () => {
      const mesh = frame.ballMesh
      const last = ballPath[ballPath.length - 1]
      if (mesh && (!last || last[0] !== frame.now)) {
        mesh.getWorldPosition(at)
        const b = frame.world?.ball
        const rally = useUi.getState().phase === 'rally' ? 1 : 0
        ballPath.push([frame.now, at.x, at.y, at.z, b && b.visible && !b.held ? 1 : 0, rally])
        if (ballPath.length > BALL_PATH_LIMIT) ballPath.splice(0, ballPath.length - BALL_PATH_LIMIT)
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }
  return ballPath.map((e) => [...e])
}

interface HitRecord {
  id: string
  /** Drawn paddle face to the contact point (m). */
  gap: number
  /** The controller's own paddle face to the contact point (m). */
  intendedGap: number
  /** Drawn to controller's own paddle face (m): 0 unless a body draws a copy (VRM). */
  fidelity: number
  /** Contact height (m). */
  y: number
  at: number
  late: number
  swing: number
}
const hitLog: HitRecord[] = []
/** The largest drawn-versus-controller paddle difference seen on any frame (m). */
let worstFidelity = 0
let hitLogOn = false

/** A player's paddle face as drawn, and where their controller put it, in the world. */
function paddleFaces(id: string): { drawn: Vector3; intended: Vector3 } | null {
  let found: { drawn: Vector3; intended: Vector3 } | null = null
  frame.scene?.traverse((o) => {
    if (found || o.name !== 'paddle' || o.userData.player !== id) return
    const drawn = o.localToWorld(new Vector3(0, -FACE_CENTER, 0))
    const intended = (o.userData.intended as (() => Vector3) | null)?.() ?? drawn.clone()
    found = { drawn, intended }
  })
  return found
}

/** Every paddle drawn as a copy of its controller's (VRM): drawn against controller (m). */
function allFidelities(): number[] {
  const out: number[] = []
  frame.scene?.traverse((o) => {
    if (o.name !== 'paddle' || !o.userData.intended) return
    const drawn = o.localToWorld(new Vector3(0, -FACE_CENTER, 0))
    out.push(drawn.distanceTo((o.userData.intended as () => Vector3)()))
  })
  return out
}

function startHitLog() {
  if (!hitLogOn) {
    hitLogOn = true
    const waiting: { id: string; x: number; y: number; z: number; at: number }[] = []
    onFx((e) => {
      if (e.kind !== 'hit') return
      // The session has just queued it with the time it will be shown.
      const shown = pendingFx[pendingFx.length - 1]
      waiting.push({ id: e.id, x: e.x, y: e.y, z: e.z, at: shown?.at ?? frame.now })
    })
    const check = () => {
      for (let i = waiting.length - 1; i >= 0; i--) {
        const w = waiting[i]!
        if (frame.now < w.at) continue
        waiting.splice(i, 1)
        const faces = paddleFaces(w.id)
        if (faces) {
          const contact = new Vector3(w.x, w.y, w.z)
          hitLog.push({
            id: w.id,
            gap: faces.drawn.distanceTo(contact),
            intendedGap: faces.intended.distanceTo(contact),
            fidelity: faces.drawn.distanceTo(faces.intended),
            y: w.y,
            at: w.at,
            // How late this frame is past the shown moment, and how long since the local
            // player last swung (s): context for a miss.
            late: frame.now - w.at,
            swing: frame.now - frame.localSwingAt,
          })
        }
      }
      for (const f of allFidelities()) worstFidelity = Math.max(worstFidelity, f)
      requestAnimationFrame(check)
    }
    requestAnimationFrame(check)
  }
  return hitLog.slice()
}
