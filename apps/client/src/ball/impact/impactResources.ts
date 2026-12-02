/**
 * Paddle impact (Phase D4), as drawn. Two draw calls while anything shows, none while
 * nothing does:
 *
 * - **Burst and shockwave ring:** one instanced quad per slot and layer. The burst faces
 *   the camera at the contact point; the ring lies across the return direction and grows.
 * - **Particles:** one point per particle and slot, flying out along the return direction.
 *
 * Every position is worked out on the GPU from a few uniforms per slot (contact point,
 * start time, direction, size, brightness); buffers are made once and never rewritten.
 * Like the D3 trail, nothing is drawn over the ball's disc on screen.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  ShaderMaterial,
  Vector2,
  Vector4,
} from 'three'
import { ZONE_COLORS } from '../../players/zone/zoneFx'
import { MASK_INNER, MASK_OUTER } from '../trail/ballTrailFx'
import {
  IMPACT_SECONDS,
  IMPACT_SLOTS,
  type ImpactConfig,
  type ImpactSlot,
  MAX_IMPACT_PARTICLES,
} from './impactFx'

const N = IMPACT_SLOTS

const common = /* glsl */ `
uniform vec4 uSlot[${N}];
uniform vec4 uDir[${N}];
uniform vec2 uLook[${N}];
uniform float uTime;
`

const mask = /* glsl */ `
uniform vec2 uBallPx;
uniform float uBallRpx;
float ballMask() {
  return smoothstep(uBallRpx * ${MASK_INNER.toFixed(2)}, uBallRpx * ${MASK_OUTER.toFixed(2)}, distance(gl_FragCoord.xy, uBallPx));
}
`

const quadVertex = /* glsl */ `
${common}
uniform float uExpand;
attribute vec2 aInst;
varying vec2 vUv;
varying float vT;
varying float vLayer;
varying float vBright;
void main() {
  int k = int(aInst.x);
  vec4 S = uSlot[k];
  vec4 D = uDir[k];
  vec2 L = uLook[k];
  float t = (uTime - S.w) / ${IMPACT_SECONDS.toFixed(3)};
  vUv = position.xy;
  vT = t;
  vLayer = aInst.y;
  vBright = L.x;
  if (L.y < 0.5 || t < 0.0 || t > 1.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // not showing: outside the view
    return;
  }
  float size = D.w;
  vec3 c = S.xyz;
  vec3 p;
  if (aInst.y < 0.5) {
    // The burst: a compact flash facing the camera, swelling a little as it fades.
    float r = size * 0.2 * (0.7 + 0.6 * smoothstep(0.0, 0.3, t));
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    p = c + (right * position.x + up * position.y) * r;
  } else {
    // The shockwave: a ring across the return direction, pushed a little along it.
    vec3 n = normalize(D.xyz);
    vec3 a = normalize(cross(n, abs(n.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
    vec3 b = cross(n, a);
    float grow = uExpand > 0.5 ? mix(0.1, 0.46, 1.0 - pow(1.0 - t, 3.0)) : 0.28;
    p = c + n * (uExpand > 0.5 ? 0.12 * t : 0.0) * size + (a * position.x + b * position.y) * grow * size;
  }
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`

const quadFragment = /* glsl */ `
${mask}
uniform vec3 uBlue;
uniform vec3 uCyan;
uniform vec3 uWhite;
varying vec2 vUv;
varying float vT;
varying float vLayer;
varying float vBright;
void main() {
  float d = length(vUv);
  if (d > 1.0) discard;
  float alpha;
  vec3 col;
  if (vLayer < 0.5) {
    // A white-hot core in a cyan halo, gone in the first 40%.
    float core = 1.0 - smoothstep(0.0, 0.45, d);
    float halo = (1.0 - smoothstep(0.2, 1.0, d)) * 0.55;
    alpha = (core + halo) * (1.0 - smoothstep(0.05, 0.4, vT));
    col = mix(uCyan, uWhite, clamp(core * (0.6 + 0.4 * vBright), 0.0, 1.0));
  } else {
    // A thin band at the rim, thinning and fading as it grows.
    float w = mix(0.09, 0.035, vT);
    float band = smoothstep(1.0 - w * 2.0, 1.0 - w, d) * (1.0 - smoothstep(1.0 - w * 0.5, 1.0, d));
    alpha = band * (1.0 - vT) * 0.85;
    col = mix(uBlue, uCyan, 0.6 + 0.4 * band);
    col = mix(col, uWhite, (vBright - 1.0) * 0.6);
  }
  alpha *= min(1.0, 0.75 + 0.25 * vBright) * ballMask();
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.95));
  #include <colorspace_fragment>
}
`

const pointVertex = /* glsl */ `
${common}
uniform float uCount;
uniform float uScale;
attribute vec4 aSeed;
attribute vec2 aInst;
varying float vA;
varying float vBright;
void main() {
  int k = int(aInst.x);
  vec4 S = uSlot[k];
  vec4 D = uDir[k];
  vec2 L = uLook[k];
  float t = (uTime - S.w) / ${IMPACT_SECONDS.toFixed(3)};
  vBright = L.x;
  if (L.y < 0.5 || t < 0.0 || t > 1.0 || aInst.y >= uCount) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vA = 0.0;
    return;
  }
  // Out along the return direction, in a cone (most close to it), slowing as they go.
  vec3 n = normalize(D.xyz);
  vec3 a = normalize(cross(n, abs(n.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
  vec3 b = cross(n, a);
  float ang = aSeed.x * 6.2831853;
  float spread = 0.15 + 0.45 * aSeed.y * aSeed.y;
  vec3 dir = normalize(n + (a * cos(ang) + b * sin(ang)) * spread);
  float speed = D.w * (2.2 + 2.6 * aSeed.z);
  float s = t * ${IMPACT_SECONDS.toFixed(3)};
  vec3 p = S.xyz + dir * speed * s * (1.0 - 0.45 * t);
  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  vA = (1.0 - t) * (0.6 + 0.4 * aSeed.w);
  gl_PointSize = max(2.0, uScale * (0.03 + 0.02 * aSeed.w) * D.w / -mv.z);
}
`

const pointFragment = /* glsl */ `
${mask}
uniform vec3 uCyan;
uniform vec3 uWhite;
varying float vA;
varying float vBright;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.15, d) * vA * ballMask();
  if (a < 0.01) discard;
  gl_FragColor = vec4(mix(uCyan, uWhite, 0.35 + 0.3 * (vBright - 1.0)), clamp(a, 0.0, 0.95));
  #include <colorspace_fragment>
}
`

/** Fixed randomness, so every client draws the same particles. */
function rand(i: number, salt: number): number {
  const x = Math.sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453
  return x - Math.floor(x)
}

export interface ImpactResources {
  quadGeometry: InstancedBufferGeometry
  quads: ShaderMaterial
  pointGeometry: BufferGeometry
  points: ShaderMaterial
  configure(c: ImpactConfig): void
  /** Copies the slots into the uniforms (in place). */
  set(slots: readonly ImpactSlot[], time: number, scale: number): void
  /** The ball on screen, in drawing-buffer pixels (radius 0: no mask needed). */
  mask(x: number, y: number, r: number): void
  dispose(): void
}

export function createImpactResources(initial: ImpactConfig): ImpactResources {
  // A unit quad, instanced per slot and layer (0: burst, 1: ring).
  const quadGeometry = new InstancedBufferGeometry()
  quadGeometry.setAttribute(
    'position',
    new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3),
  )
  quadGeometry.setIndex([0, 1, 2, 0, 2, 3])
  const inst = new Float32Array(N * 2 * 2)
  for (let k = 0; k < N; k++)
    for (let layer = 0; layer < 2; layer++) inst.set([k, layer], (k * 2 + layer) * 2)
  quadGeometry.setAttribute('aInst', new InstancedBufferAttribute(inst, 2))
  quadGeometry.instanceCount = N * 2

  // One point per particle and slot: [slot, index within the slot] and a random seed.
  const count = N * MAX_IMPACT_PARTICLES
  const pointGeometry = new BufferGeometry()
  pointGeometry.setAttribute('position', new BufferAttribute(new Float32Array(count * 3), 3))
  const pInst = new Float32Array(count * 2)
  const seeds = new Float32Array(count * 4)
  for (let k = 0; k < N; k++)
    for (let i = 0; i < MAX_IMPACT_PARTICLES; i++) {
      const j = k * MAX_IMPACT_PARTICLES + i
      pInst.set([k, i], j * 2)
      for (let c = 0; c < 4; c++) seeds[j * 4 + c] = rand(i, c)
    }
  pointGeometry.setAttribute('aInst', new BufferAttribute(pInst, 2))
  pointGeometry.setAttribute('aSeed', new BufferAttribute(seeds, 4))

  // Shared by both materials: one write per frame drives everything.
  const uniforms = {
    uSlot: { value: Array.from({ length: N }, () => new Vector4()) },
    uDir: { value: Array.from({ length: N }, () => new Vector4(0, 0, 1, 1)) },
    uLook: { value: Array.from({ length: N }, () => new Vector2()) },
    uTime: { value: 0 },
    uExpand: { value: 1 },
    uCount: { value: initial.particles },
    uScale: { value: 600 },
    uBallPx: { value: new Vector2() },
    uBallRpx: { value: 0 },
    uBlue: { value: new Color(ZONE_COLORS.blue) },
    uCyan: { value: new Color(ZONE_COLORS.cyan) },
    uWhite: { value: new Color(ZONE_COLORS.white) },
  }
  const base = {
    uniforms,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  }
  const quads = new ShaderMaterial({
    ...base,
    vertexShader: quadVertex,
    fragmentShader: quadFragment,
    side: DoubleSide,
  })
  const points = new ShaderMaterial({
    ...base,
    vertexShader: pointVertex,
    fragmentShader: pointFragment,
  })

  const res: ImpactResources = {
    quadGeometry,
    quads,
    pointGeometry,
    points,
    configure(c) {
      uniforms.uCount.value = c.particles
      uniforms.uExpand.value = c.expand ? 1 : 0
    },
    set(slots, time, scale) {
      for (let k = 0; k < N; k++) {
        const s = slots[k]!
        uniforms.uSlot.value[k]!.set(s.x, s.y, s.z, s.start)
        uniforms.uDir.value[k]!.set(s.dx, s.dy, s.dz, s.size)
        uniforms.uLook.value[k]!.set(s.bright, s.on ? 1 : 0)
      }
      uniforms.uTime.value = time
      uniforms.uScale.value = scale
    },
    mask(x, y, r) {
      uniforms.uBallPx.value.set(x, y)
      uniforms.uBallRpx.value = r
    },
    dispose() {
      quadGeometry.dispose()
      quads.dispose()
      pointGeometry.dispose()
      points.dispose()
    },
  }
  res.configure(initial)
  return res
}
