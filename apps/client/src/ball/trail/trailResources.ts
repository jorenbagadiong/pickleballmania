/**
 * The ball's energy trail (Phase D3), as drawn: one camera-facing ribbon through the
 * points TrailHistory gives, in one draw call. Its buffers are made once, at the most
 * detail any quality step uses, and only rewritten in place afterwards.
 *
 * - **Layers:** a bright core, a soft glow round it (higher steps) and faint energy
 *   segments along it (higher steps), all in one fragment shader.
 * - **Never over the ball:** each pixel near the ball's disc on screen is faded out, using
 *   where the ball is projected for the very camera drawing the trail.
 * - **Honest colours:** the ball's own pale lime by default; the TEZUKA ZONE blues only
 *   where the server's pull was on the ball (per point), so an ordinary curve never looks
 *   like the zone. Smashed and on-fire balls keep the warm colours their old trail had.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  ShaderMaterial,
  Vector2,
} from 'three'
import { ZONE_COLORS } from '../../players/zone/zoneFx'
import {
  BALL_VISUAL_RADIUS,
  MASK_INNER,
  MASK_OUTER,
  MAX_TRAIL_POINTS,
  type TrailConfig,
} from './ballTrailFx'

/** Half the ribbon's width at the ball (m): the glow reaches a little past the ball's rim. */
export const HEAD_HALF_WIDTH = BALL_VISUAL_RADIUS * 1.3
/**
 * ...and never less than this each side on screen (CSS px, so the same on a high-density
 * display), however far the camera is.
 */
export const MIN_HALF_WIDTH_PX = 3.5

const vertex = /* glsl */ `
attribute vec3 aDir;
attribute float aSide;
attribute float aU;
attribute float aZone;
uniform float uHalfWidth;
// World size of one CSS pixel per metre of depth (0: no minimum).
uniform float uPxToWorld;
uniform float uMinPx;
varying float vU;
varying float vSide;
varying float vZone;
void main() {
  vec3 p = position;
  // Widen across the path as the camera sees it; a path pointing at the camera widens
  // sideways instead.
  vec3 view = cameraPosition - p;
  vec3 across = cross(aDir, view);
  if (dot(across, across) < 1e-10) across = cross(aDir, vec3(0.0, 1.0, 0.0));
  if (dot(across, across) < 1e-10) across = vec3(1.0, 0.0, 0.0);
  float taper = pow(max(1.0 - aU, 0.0), 0.7);
  // Never thinner than a few pixels: still readable from the far gameplay camera.
  float depth = max(-(modelViewMatrix * vec4(position, 1.0)).z, 0.0);
  float w = max(uHalfWidth, uMinPx * uPxToWorld * depth) * taper;
  p += normalize(across) * aSide * w;
  vU = aU;
  vSide = aSide;
  vZone = aZone;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`

const fragment = /* glsl */ `
uniform float uLevel;
uniform float uPhase;
uniform float uEnergy;
uniform float uSmash;
uniform float uFire;
uniform vec2 uBallPx;
uniform float uBallRpx;
uniform vec3 uCore;
uniform vec3 uGlow;
uniform vec3 uZoneCore;
uniform vec3 uZoneGlow;
uniform vec3 uSmashGlow;
uniform vec3 uFireHot;
uniform vec3 uFireCool;
varying float vU;
varying float vSide;
varying float vZone;
void main() {
  float a = abs(vSide);
  float core = 1.0 - smoothstep(0.0, 0.32, a);
#if GLOW
  float glow = exp(-a * a * 3.0) * 0.62;
#else
  float glow = (1.0 - smoothstep(0.3, 0.8, a)) * 0.4;
#endif
  // Brightest at the ball, fading to nothing at the tail.
  float along = pow(max(1.0 - vU, 0.0), 1.6);
  float seg = 0.0;
#if SEGMENTS
  float f = fract(vU * 7.0 - uPhase);
  seg = smoothstep(0.0, 0.06, f) * (1.0 - smoothstep(0.1, 0.26, f)) * (1.0 - smoothstep(0.0, 0.55, a));
#endif
  // Any genuine pull (0.55 and up) shows in the zone's colours; none shows none.
  float zone = clamp(vZone / 0.55, 0.0, 1.0);
  vec3 coreC = mix(uCore, uZoneCore, zone);
  vec3 glowC = mix(uGlow, uZoneGlow, zone);
  glowC = mix(glowC, uSmashGlow, uSmash);
  glowC = mix(glowC, mix(uFireHot, uFireCool, vU), uFire);
  float e = 0.7 + 0.3 * uEnergy;
  // Blended over the court, not added to it: each colour keeps its own hue (added to
  // the blue court, the ball's lime would turn the zone's cyan).
  float alpha = (core * 0.95 + glow + seg * 0.25) * e;
  vec3 col = mix(glowC, coreC, clamp(core + seg * 0.6, 0.0, 1.0));
  alpha *= along * uLevel;
  // Never over the ball (ballMask in ballTrailFx.ts).
  float d = distance(gl_FragCoord.xy, uBallPx);
  alpha *= smoothstep(uBallRpx * ${MASK_INNER.toFixed(2)}, uBallRpx * ${MASK_OUTER.toFixed(2)}, d);
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.92));
  #include <colorspace_fragment>
}
`

export interface TrailResources {
  geometry: BufferGeometry
  material: ShaderMaterial
  /** Centre points (x, y, z per point, newest first): written by the caller, then `commit`. */
  points: Float32Array
  /** TEZUKA ZONE pull at each point (0..1). */
  zone: Float32Array
  configure(c: TrailConfig): void
  /** Sends `count` points to the GPU (directions worked out here). */
  commit(count: number): void
  set(level: number, phase: number, energy: number, smash: number, fire: number): void
  /**
   * The ball on screen, in drawing-buffer pixels (radius 0: no mask needed), and the
   * world size of one CSS pixel per metre of depth (for the minimum width).
   */
  mask(x: number, y: number, r: number, pxToWorld: number): void
  dispose(): void
}

function defines(c: TrailConfig) {
  return { GLOW: c.glow ? 1 : 0, SEGMENTS: c.segments ? 1 : 0 }
}

export function createTrailResources(initial: TrailConfig): TrailResources {
  const n = MAX_TRAIL_POINTS
  const geometry = new BufferGeometry()
  const center = new Float32Array(n * 2 * 3)
  const dir = new Float32Array(n * 2 * 3)
  const side = new Float32Array(n * 2)
  const u = new Float32Array(n * 2)
  const zoneAttr = new Float32Array(n * 2)
  for (let i = 0; i < n; i++) {
    side[i * 2] = -1
    side[i * 2 + 1] = 1
  }
  const index = new Uint16Array((n - 1) * 6)
  for (let i = 0; i < n - 1; i++) {
    const a = i * 2
    index.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], i * 6)
  }
  const position = new BufferAttribute(center, 3).setUsage(DynamicDrawUsage)
  const dirAttr = new BufferAttribute(dir, 3).setUsage(DynamicDrawUsage)
  const uAttr = new BufferAttribute(u, 1)
  const zAttr = new BufferAttribute(zoneAttr, 1).setUsage(DynamicDrawUsage)
  geometry.setAttribute('position', position)
  geometry.setAttribute('aDir', dirAttr)
  geometry.setAttribute('aSide', new BufferAttribute(side, 1))
  geometry.setAttribute('aU', uAttr)
  geometry.setAttribute('aZone', zAttr)
  geometry.setIndex(new BufferAttribute(index, 1))
  geometry.setDrawRange(0, 0)

  const uniforms = {
    uHalfWidth: { value: HEAD_HALF_WIDTH },
    uPxToWorld: { value: 0 },
    uMinPx: { value: MIN_HALF_WIDTH_PX },
    uLevel: { value: 0 },
    uPhase: { value: 0 },
    uEnergy: { value: 0 },
    uSmash: { value: 0 },
    uFire: { value: 0 },
    uBallPx: { value: new Vector2() },
    uBallRpx: { value: 0 },
    // The ball's own colours (Ball.tsx), pale: an ordinary flight, curved or not.
    uCore: { value: new Color('#fbffe0') },
    uGlow: { value: new Color('#d4ec3a') },
    uZoneCore: { value: new Color(ZONE_COLORS.white) },
    uZoneGlow: { value: new Color(ZONE_COLORS.cyan).lerp(new Color(ZONE_COLORS.blue), 0.35) },
    uSmashGlow: { value: new Color('#ff7a1a') },
    uFireHot: { value: new Color('#ffc02e') },
    uFireCool: { value: new Color('#ff2200') },
  }
  const material = new ShaderMaterial({
    vertexShader: vertex,
    fragmentShader: fragment,
    uniforms,
    defines: defines(initial),
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    // Which way round a strip faces depends on the way the ball travels against the
    // camera: draw both.
    side: DoubleSide,
  })

  const points = new Float32Array(n * 3)
  const zone = new Float32Array(n)
  let current = defines(initial)
  let count = 0 // points the u attribute is laid out for
  // Last direction used, for points where the ball did not move (no direction of its own).
  let lx = 1
  let ly = 0
  let lz = 0

  const res: TrailResources = {
    geometry,
    material,
    points,
    zone,
    configure(c) {
      const next = defines(c)
      if (next.GLOW !== current.GLOW || next.SEGMENTS !== current.SEGMENTS) {
        current = next
        material.defines = next
        material.needsUpdate = true
      }
    },
    commit(m) {
      const k = Math.min(m, n)
      if (k < 2) {
        geometry.setDrawRange(0, 0)
        return
      }
      if (k !== count) {
        count = k
        for (let i = 0; i < k; i++) u[i * 2] = u[i * 2 + 1] = i / (k - 1)
        uAttr.needsUpdate = true
      }
      for (let i = 0; i < k; i++) {
        // Direction of travel along the trail: from the next point back to the previous.
        const a = Math.max(0, i - 1)
        const b = Math.min(k - 1, i + 1)
        let dx = points[a * 3]! - points[b * 3]!
        let dy = points[a * 3 + 1]! - points[b * 3 + 1]!
        let dz = points[a * 3 + 2]! - points[b * 3 + 2]!
        const len = Math.hypot(dx, dy, dz)
        if (len > 1e-6) {
          dx /= len
          dy /= len
          dz /= len
          lx = dx
          ly = dy
          lz = dz
        } else {
          dx = lx
          dy = ly
          dz = lz
        }
        for (let s = 0; s < 2; s++) {
          const o = (i * 2 + s) * 3
          center[o] = points[i * 3]!
          center[o + 1] = points[i * 3 + 1]!
          center[o + 2] = points[i * 3 + 2]!
          dir[o] = dx
          dir[o + 1] = dy
          dir[o + 2] = dz
          zoneAttr[i * 2 + s] = zone[i]!
        }
      }
      position.needsUpdate = true
      dirAttr.needsUpdate = true
      zAttr.needsUpdate = true
      geometry.setDrawRange(0, (k - 1) * 6)
    },
    set(level, phase, energy, smash, fire) {
      uniforms.uLevel.value = level
      uniforms.uPhase.value = phase
      uniforms.uEnergy.value = energy
      uniforms.uSmash.value = smash
      uniforms.uFire.value = fire
    },
    mask(x, y, r, pxToWorld) {
      uniforms.uBallPx.value.set(x, y)
      uniforms.uBallRpx.value = r
      uniforms.uPxToWorld.value = pxToWorld
    },
    dispose() {
      geometry.dispose()
      material.dispose()
    },
  }
  res.configure(initial)
  return res
}
