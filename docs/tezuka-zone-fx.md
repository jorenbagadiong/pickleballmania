# TEZUKA ZONE visual effects

Phase D1, the zone field and its visual states; Phase D2, the attraction ribbons;
Phase D3, the ball's energy trail; Phase D4, the paddle impact; and Phase D5, the title
reveal. Everything here is presentation only:

- the ability itself (`apps/server/src/simulation/zone.ts`, see [tezuka.md](tezuka.md))
  is unchanged;
- nothing here sends anything to the server;
- D2 added one read-only field to the replicated ball (`steerTarget`, below);
- D4 added fields to the `hit` event, and D5 one new event (`zone`), both read-only.

| Stage | What                               | Status    |
| ----- | ---------------------------------- | --------- |
| D1    | Zone field and visual-state basis  | Done      |
| D2    | Ball attraction and energy streams | Done      |
| D3    | Curved ball trails                 | Done      |
| D4    | Paddle impact and shockwave        | Done      |
| D5    | Cinematic zone title reveal        | In review |
| D6    | Performance, accessibility, polish | Not yet   |

## Where it lives

All in `apps/client/src/players/zone/`:

| File                  | What                                                                      |
| --------------------- | ------------------------------------------------------------------------- |
| `zoneFx.ts`           | The state machine, easing, quality steps, palette, and the debug registry |
| `zoneResources.ts`    | The shaders, geometry and materials, with `dispose()`                     |
| `zoneAttraction.ts`   | D2: the ribbon and flowing-mote shaders and buffers                       |
| `ZoneField.tsx`       | The component: one per field, driven per frame without React updates      |
| `PlayerZone.tsx`      | Feeds the game's replicated state to a field                              |
| `useReducedMotion.ts` | Follows the system's reduced-motion setting                               |

`PlayerAvatar` mounts a `PlayerZone` only for a player whose look is `x1` on the court in
focus. It sits next to `Flames`, in the group that follows the player without turning
with them.

## What decides it (authoritative state)

Everything comes from replicated state. D1 needed no server change; D2 added `steerTarget` (see Attraction).

| Question                         | Answer, from the server                                                                                                                 |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Is the player the athlete?       | `PlayerState.look === 'x1'`. The server sets that look only for the session it granted                                                  |
| Is the zone available?           | That player is seated on the court in focus and `PlayerState.connected`                                                                 |
| Is it attracting the ball now?   | The ball as drawn has a pull (`BallState.steerX/steerZ`), it is for this player (`BallState.steerTarget`, D2), and the phase is `rally` |
| Has the rally ended?             | `phase` is no longer `rally`; the server also zeroes the pull at once                                                                   |
| Has the athlete dropped or left? | `connected` false (dropped; the seat waits 30 s), or the player is gone from `players`                                                  |

About the grant:

- **Granted only by the server, never by the name.** The server gives the `x1` look only
  together with the grant (`PickleballRoom.onJoin`, `grantsTezuka`), and only in a room
  that allows the athlete: training, or a casual room created with **Allow developer
  abilities**. Never in a tournament.
- **The name plays no part on the client.** `zoneTarget` never looks at the nickname.
- **The pull is what the server sent.** The client never computes a pull of its own; it
  reads the one the server sent, interpolated with the ball it draws. So the field lights
  up exactly while the ball on screen is being pulled.
- **Doubles:** the zone only pulls the other team's shots, for one athlete at a time. Only
  the athlete the pull is for lights up. (In D1 the client inferred this from the team that
  hit last, which would have lit both of two secret athletes on one team. D2 uses the
  server's own target instead.)

## Visual states

| State      | Shown when                                     | Looks like                                                                               |
| ---------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------- |
| inactive   | not the athlete, dropped, or another court     | nothing drawn (the group is hidden; no draw calls, no uniforms written)                  |
| available  | the athlete, on court and connected, any phase | slow rotating rings, faint markings, a slow outward pulse, a faint blue glow             |
| attracting | the pulled ball is coming to them in a rally   | brighter, shifting to cyan; thicker main ring; faster, brighter pulse; motes rise faster |

**Transitions** are frame-rate independent (`approach`):

| Change          | Rate  | Time         |
| --------------- | ----- | ------------ |
| Appearing       | 6/s   | about 0.5 s  |
| Disappearing    | 4/s   | about 0.75 s |
| Pull rising     | 9/s   | about 0.3 s  |
| Pull easing off | 3.5/s | about 0.9 s  |

The strength of "attracting" follows the replicated pull: 0.55 to 1, full at 12 m/s².
A unit test checks that the curves match at 30, 60 and 144 frames per second.

**What happens when:**

- **Rally ends:** the attraction eases off, and the field stays available.
- **Disconnect:** the field fades out.
- **Leaving the room, or the player removed:** the field is unmounted and its GPU
  resources are freed.
- **Reconnect:** it fades back in.

There is no key, cooldown, meter or charge. The ability is always on, and so is the
field.

## The design

- **One ground disc**, 1 m in radius at 1.8 cm above the court, drawn by one fragment
  shader:
  - a soft blue glow, strongest round the feet and gone before the rim;
  - the main ring, in six slowly turning arcs;
  - a dashed inner ring turning the other way;
  - an outer hairline in three arcs;
  - 48 segmented markings;
  - a pulse travelling outward.
- **Blending:** additive, without writing depth, with a polygon offset. It never
  z-fights the court, its lines, the player ring (1.2 cm) or the fire glow (1.6 cm).
- **Size:** the disc is smaller than the 1.4 m hit circle on purpose, and doesn't look
  like it. It is decoration, not a range.
- **Motes:** up to 24 floating motes in one fixed buffer. They rise from the ring and
  drift inward, with every position computed on the GPU from fixed seeds, so all clients
  draw the same motes.
- **Palette:** the brief's colours, unchanged, are the shader's inputs:
  - deep `#081C3A` and zone blue `#2456FF` for the glow and main ring;
  - cyan `#00C8FF` for attraction;
  - highlight `#8CEAFF` for the markings, outer ring and pulse;
  - white `#F4FCFF` for the pulse at full attraction.
- **Tuned on court:** the first version's glow read as an opaque plate over the court
  lines. The glow is now about a quarter as strong, gone before the rim, and the
  available state is about half the brightness of attracting.

## Quality

The field follows the game's own quality steps (`game/quality.ts`, which lower
themselves on slow computers). It never changes the ability.

| Step   | When                  | Rings          | Markings and pulse | Motes | Draw calls |
| ------ | --------------------- | -------------- | ------------------ | ----- | ---------- |
| high   | shadows on            | main + 2       | yes                | 24    | 2          |
| medium | shadows off, crowd on | main + 1       | yes                | 10    | 2          |
| low    | crowd off             | main, and glow | no                 | 0     | 1          |

Each step is a shader variant (defines), so the lower steps really run less code. A step
change recompiles the ground shader once. The motes keep one buffer, and only how much
of it is drawn changes.

**Reduced motion** (`prefers-reduced-motion: reduce`): nothing turns, pulses or drifts,
and there are no motes. Attraction then shows only as a steady change of brightness and
colour. There is no flashing at any step: the pulse is a slow travelling ring, at most
1.1 per second.

## Developer viewer

`?viewer` (dev build, or with `?e2e`) has a **Zone** row:

- off, inactive, available, attracting;
- high, medium, low;
- reduced motion;
- a pull slider;
- and the viewer's own pause freezes the field's clock too.

Also scriptable: `__VIEWER__.set({ zone, zoneTier, zoneIntensity, zoneReduced })`. The
viewer never connects to the game server.

## Debug hook

With `?e2e`, `__PB__.zoneFx()` returns, read-only:

- each field's state, strength, step, draw calls, motes, a bounded state log, and its
  world position next to its player's;
- mount and disposal counts.

## Performance

**The machine:** macOS 12.7.6, Chrome via Playwright, rendering on the GPU, 1280×720,
pixel ratio 1. Your `yarn host` was running during the measurements, so the load average
was 5 to 10.

**The field alone, in the developer viewer.** Everything else was fixed: the x1 model
running, shadows on. The field was in its most expensive state (attracting at full
pull), at a camera where it covers more of the screen than in play. There were four
interleaved rounds of 6 s (about 360 frames each). CPU is main-thread time per animation
frame; GPU is `EXT_disjoint_timer_query_webgl2` per frame.

|          | Draw calls | Geometries | CPU mean (median / p99) | GPU mean (median / p99)         |
| -------- | ---------- | ---------- | ----------------------- | ------------------------------- |
| No field | 41         | 16         | 2.34 ms (2.1 / 2.8–6.1) | 2.47 ms (2.37–2.55 / 2.65–2.94) |
| Low      | 42         | 17         | 2.56 ms                 | 2.44 ms                         |
| Medium   | 43         | 18         | 2.41 ms                 | 2.46 ms                         |
| High     | 43         | 18         | 2.32 ms                 | 2.44 ms                         |

**Change against no field** (mean of the four rounds' differences):

| Step   | CPU      | Range by round    | GPU      |
| ------ | -------- | ----------------- | -------- |
| Low    | +0.21 ms | +0.07 to +0.52 ms | −0.03 ms |
| Medium | +0.06 ms | −0.25 to +0.47 ms | −0.01 ms |
| High   | −0.03 ms | −0.83 to +0.56 ms | −0.03 ms |

**Reading it:**

- **GPU:** the cost is below what the timer resolves (about ±0.1 ms).
- **CPU:** the differences are smaller than the round-to-round noise on this busy
  machine. Every step's mean is under the 0.5 ms target, but single rounds reached
  +0.56 ms.
- **Per-frame JavaScript, timed directly:** 0.36 µs per frame (a Node microbenchmark of
  `zoneTarget`, `stepZone`, the state log and the uniform writes, over 10⁶ frames). The
  rest is three.js submitting one or two more draw calls.
- **The coarse clock:** the browser rounds `performance.now()` to 0.1 ms, which is why
  the medians move in steps.

**The whole game** in training as the athlete, with the field drawn at each quality step
(12 s each):

| Step   | Draw calls (field) | CPU mean / median / p99 | GPU mean / median / p99 |
| ------ | ------------------ | ----------------------- | ----------------------- |
| high   | 157 (2)            | 3.98 / 4.7 / 10.6 ms    | 4.05 / 4.04 / 4.25 ms   |
| medium | 111 (2)            | 2.99 / 3.5 / 9.9 ms     | 2.67 / 2.67 / 2.98 ms   |
| low    | 105 (1)            | 2.98 / 3.3 / 14.5 ms    | 2.17 / 2.16 / 2.47 ms   |

The steps differ mostly by shadows and crowd. The field is one or two of the 105–157
draw calls. These runs have no in-game measurement without the field: there is no way to
remove it in a game, so the viewer comparison above is the one that isolates it.

**Memory:**

- the ground plane is 4 vertices, and the motes 24 × 28 bytes;
- under 1 KB of buffers, no textures;
- two shader programs (the ground variant for the step, and the motes).

**Allocation and disposal:**

- **Nothing is allocated per frame.** Uniforms are written in place. The debug hook's
  position check allocates only when the hook is called.
- **Disposal:**
  - in the viewer, turning the field off returns geometries to 16 and textures to 30;
  - in a game, leaving the match brings the disposal count to the mount count
    (`e2e/zoneFx.spec.ts`);
  - a unit test checks that `dispose()` frees both geometries and both materials.

## Attraction (D2)

While the server pulls the ball for an athlete, thin cyan ribbons run from the ball as
drawn to that athlete's field, and small motes flow along them toward the athlete. The
field stays as it was.

### Whom the pull is for

The server already decided this each tick; it just never said so:

- `GameSimulation.zonePlayer()` picks the nearest eligible secret athlete (for a serve,
  only its receiver), and `zone.step` computes the pull for that athlete.
- The target can change between ticks, if two eligible athletes swap which is nearer.
- Nothing was replicated except the pull vector, so the client couldn't tell which athlete
  the pull was for.

The read-only addition, in three places:

| Where                      | What                                                                                                |
| -------------------------- | --------------------------------------------------------------------------------------------------- |
| `GameSimulation.stepRally` | Keeps the athlete it already passes to `zone.step`, as `zoneTargetId`. The call itself is unchanged |
| `PickleballRoom` (sync)    | Sends it as `BallState.steerTarget`, only while the pull on the wire is not zero; otherwise `''`    |
| `BallState` (schema)       | The new string field. It changes at most a few times a shot                                         |

Nothing reads it back on the server, so it decides nothing. The steering, its strength
and the target selection are unchanged; server tests check the replicated target against
the simulation tick by tick.

On the client:

- The ball snapshot carries `steerTarget`, interpolated with the ball.
- `zoneTarget` shows attraction only when `steerTarget` is this player's id, the drawn ball
  carries a pull, and the phase is `rally`.
- The ribbons follow the pull's direction (the replicated `steerX/steerZ`) and its
  strength (0.55 to 1, full at 12 m/s²).

### How it is drawn

- **Ribbons:** one instanced draw of up to three camera-facing strips of 40 segments
  each. Every point is computed on the GPU along a cubic curve:
  - it starts at the ball as drawn, and leaves it along the server's pull direction
    blended with the way to the athlete;
  - it lands on the side of the field's main ring facing the ball;
  - it swirls slowly between, with streaks travelling toward the athlete;
  - it fades out within 20 cm of the ball, so the ball is never covered;
  - it is under 2.6 cm wide, additive, and writes no depth.
- **Motes:** up to 32, in one fixed buffer, flowing along the same curves from the ball to
  the ring. One points draw.
- **One set of uniforms:** the ball position, pull direction, time and strength are
  shared by both materials, so one write per frame drives both.
- **Exact positions:** the ball position is written in `onBeforeRender`, after every frame
  update, from the drawn ball mesh (`frame.ballMesh`, registered by `<Ball/>`) and the
  field's own matrix. So the ribbons meet the ball exactly where it is drawn this frame;
  the debug hook measures the gap.
- **No prediction:** no second ball, no future path. The ribbons only connect where the
  ball is now to where the athlete is now.

### Transitions

| Event                                  | What the ribbons do                                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| The pull for this athlete starts       | Rise in about 0.3 s (rate 9/s), at the pull's strength                                                  |
| Weaker or stronger pull                | Follow the strength                                                                                     |
| The pull ends (hit, ball past, let go) | Fade at 10/s and stop drawing below 2% (about 0.4 s); faster than the field's own pull fade (3.5/s)     |
| The target changes to another athlete  | The old target's ribbons are cut at once (D3); the new target's rise. The two never show together       |
| Ball bounce                            | Keep following the drawn ball                                                                           |
| Rally end, ball reset                  | Cut at once when the drawn ball is held or hidden, or jumps further than a real shot could in one frame |
| Disconnect, departure, other court     | Go with the field (fade, or unmount and free)                                                           |
| Spectator camera changes               | Nothing to do: the ribbons face whatever camera draws them                                              |

The last pull direction is kept while fading, so a fading ribbon never swings.

**Since D3, a change of target cuts.** Before D3, the old target's ribbons faded over about
0.4 s while the new target's rose, so for a moment both athletes looked pulled for.
Now, as soon as the drawn ball names another athlete (`elsewhere` in `zoneTarget`), the
old target's ribbons drop to 0 on that frame, and its field's pull glow lets go at 24/s
instead of 3.5/s. A pull that simply ends, with nobody named, still fades as before.

### More than one secret athlete

The game allows two: two players with the key, on any computers, in one room that allows
the athlete.

- Each has its own field, available as usual.
- Only the athlete named in `steerTarget` attracts and draws ribbons.
- A serve is pulled for its receiver only; any other shot for the nearest eligible
  athlete.

The browser test checks this from the athlete's own view, the opponent's and a
spectator's. The bots serve to the two athletes in turn, so the target changes between
serves. While the drawn ball is pulled for one athlete, the other never shows ribbons or
attracts. Since D3 there is no grace period for a change of target. Before D3 the test
excused the old target during its fade.

### Quality and reduced motion

| Step           | Ribbons | Streaks | Shimmer | Flowing motes | Extra draw calls during a pull |
| -------------- | ------- | ------- | ------- | ------------- | ------------------------------ |
| high           | 3       | yes     | yes     | 32            | 2                              |
| medium         | 2       | yes     | no      | 14            | 2                              |
| low            | 1       | yes     | no      | 0             | 1                              |
| reduced motion | 1       | no      | no      | 0             | 1                              |

- **Reduced motion:** a single still ribbon. The clock is frozen and nothing travels;
  attraction shows only as its presence and strength.
- **Shader variants:** streaks and shimmer are defines, so a change rebuilds the ribbon
  shader once.

### Developer viewer

The Zone rows gained:

- a preview ball, placed by distance, angle and height, or **ball flying in** on a bending
  path;
- the pull direction (an angle, or **pull at athlete**);
- **ribbons** on and off (off is the D1 field alone, for comparing).

The existing attracting state, pull slider, quality steps, reduced motion and pause all
apply. Scriptable through `__VIEWER__.set({ ball, zoneRibbons })`. The viewer never
connects to the game server.

### Performance against D1

**Conditions:** the same machine and method as D1, with less load this time (load average
3 to 6). The viewer showed the same field attracting at full pull, with the preview ball
flying in. Ribbons were off (D1) and on (D2), with three interleaved rounds of 5 s per
condition.

| Step   | Draw calls D1 → D2 | CPU change, per round (mean)   | GPU                     |
| ------ | ------------------ | ------------------------------ | ----------------------- |
| high   | 44 → 46            | −0.11, +0.02, +0.02 (−0.02 ms) | not resolved, see below |
| medium | 44 → 46            | +0.00, +0.06, +0.01 (+0.03 ms) | not resolved            |
| low    | 43 → 44            | −0.00, +0.04, +0.03 (+0.02 ms) | not resolved            |

- **CPU:** within ±0.11 ms in every round. That is within noise, and far under the 0.5 ms
  target. The client's per-frame JavaScript for D2 is a few vector copies and uniform
  writes.
- **GPU:** the timer's median switched between about 4.1 ms and 8.3 ms independently of the
  condition, most likely GPU power states. Comparing only rounds where both conditions
  were in the lower mode gives −0.04 to +0.05 ms (about +0.03 ms). That is within noise
  too.
- **In game (training), the field's own draw calls:** high and medium 2 → 4 during a pull;
  low 1 → 2. The whole frame's draw count varies by more than that from frame to frame
  (ball, trail, culling).
- **Memory:** five training sessions in one page (high step). After each:
  - 0 geometries and 0 textures left;
  - shader programs 22, then 19, 19, 19, 19;
  - mount and disposal counts equal every time.
- **Buffers:** the D2 buffers are 82 vertices for the ribbon strip and 32 × 28 bytes of
  mote seeds, under 2 KB. Two more shader programs.

## Ball energy trail (D3)

A thin ribbon behind the moving ball, through where the ball has actually been drawn over
the last moments: it shows the way the ball has come, how its flight bends, and how fast
it is going. It is separate from D2: D2 shows the pull and whom it is for; D3 shows the
ball's actual movement, pull or no pull.

### Where it lives

All in `apps/client/src/ball/trail/`:

| File                | What                                                                                    |
| ------------------- | --------------------------------------------------------------------------------------- |
| `ballTrailFx.ts`    | The history, when it is forgotten, length and speed, quality steps, the ball mask maths |
| `trailResources.ts` | The ribbon's geometry, its shader and material, with `dispose()`                        |
| `BallTrail.tsx`     | The component: reads the drawn ball once per frame, no React updates                    |
| `GameBallTrail.tsx` | Mounts it in a game while a secret athlete plays on the court in focus                  |

It is drawn only on the court in focus while a player with the secret look is there.
Every other game keeps the ball's usual dot trail, unchanged. While D3 draws, that dot
trail stands aside (`frame.ballTrailFx`), so there are never two trails on one ball. The
ball itself (mesh, material, size, shadow) is unchanged.

### Driven by the drawn ball only

- **Every frame, the ball as drawn.** After `<Ball/>` has placed the ball for the frame,
  the trail reads the mesh's world position. With the time and the zone pull at that
  moment, it goes into a fixed ring of 128 samples (`TrailHistory`). Nothing is predicted,
  smoothed, or worked out from physics.
- **Points.** Each frame the ribbon is drawn through 16 to 40 points, evenly spaced in time
  from the ball back over the trail's reach (0.36 s at 100%). Between two drawn positions
  a point lies on the straight line between them, so every point is somewhere the ball was
  drawn. The browser test checks this against an independent frame-by-frame recording of
  the drawn ball.
- **Speed.** The reach is a time, not a length: a faster shot leaves a longer trail. It
  also glows a little brighter, from 6 m/s (none) to 20 m/s (all).
- **Curvature.** A bending flight bends the trail the same way; a straight one leaves a
  straight trail. There is no artificial curve.
- **Real time.** The history keeps real time, so after a stalled frame it still reaches
  back exactly as far, and runs straight across the gap as the drawn ball did. Only the
  colour easing is capped per frame.

### When it is forgotten

| Event                                      | What the trail does                                                                          |
| ------------------------------------------ | -------------------------------------------------------------------------------------------- |
| The ball is held for a serve, or hidden    | Forgotten at once                                                                            |
| The drawn ball jumps (reset, court change) | Forgotten at once; starts again from the new spot                                            |
| The rally ends                             | Nothing new is added; it fades over 0.15 s where the rally's flight ended, then is forgotten |
| A new serve                                | Starts from the server's release: nothing of the last point is kept                          |
| `steerTarget` changes to another athlete   | Nothing: the trail follows the ball, not the target, and does not restart                    |
| A long frame                               | Not a reset: a jump must be farther than 1.5 m and than 40 m/s over the frame                |

A jump is measured from where the ball was drawn on the previous frame, not from the
last point kept. During the end-of-rally fade the dead ball flies on; measured from the
last point kept, that once looked like a reset after 1.5 m and cut the fade short. A unit
test now covers this.

### How it looks

- **Layers, in one draw call:** a bright core, a soft glow round it (higher steps), and
  faint energy segments travelling along it (higher steps). It is brightest at the ball
  and fades to nothing at the tail. It tapers from about the ball's width to a point.
- **Never narrower than 7 CSS px (3.5 each side),** so it still reads from the gameplay
  camera, where the ball itself is only 3 to 6 px across. The minimum is in CSS pixels,
  so it looks the same on a high-density (Retina) display.
- **Never over the ball.** Each pixel within 1.15 ball radii of the ball's centre on screen
  is left out, and the trail ramps in up to 1.7 radii. The centre and radius are worked
  out for the very camera drawing the trail, just before it draws. The ball also hides
  the part of the trail behind it.
- **Blended, not added.** Added to the blue court, the ball's lime would turn the zone's
  cyan. Blended over it, each colour keeps its own hue.
- **Colours:**

  | Flight                                  | Core and glow                                         |
  | --------------------------------------- | ----------------------------------------------------- |
  | Any ordinary flight, curved or not      | The ball's own pale lime (`#fbffe0`, `#d4ec3a`)       |
  | Where the server's pull was on the ball | The zone's white core and blue-cyan glow              |
  | Smashed                                 | Orange glow (as the old smash trail)                  |
  | Ball on fire                            | Yellow to red along the trail (as the old fire trail) |

- **The zone colours are honest.** Each point keeps the pull of the moment the ball was
  there, so the zone colours cover only the stretch of flight the server actually pulled.
  They need the drawn ball to carry a pull the server computed for someone
  (`steerTarget` set and the pull non-zero). An ordinary curve never gets them. The old
  spin trail's cyan (`SPIN_COLOR`) is not used: it is too close to the zone's.

### Quality and reduced motion

| Step           | Points      | Glow        | Energy segments               | Draw calls |
| -------------- | ----------- | ----------- | ----------------------------- | ---------- |
| high           | 40          | yes         | travel                        | 1          |
| medium         | 28          | yes         | travel                        | 1          |
| low            | 16          | no          | none                          | 1          |
| reduced motion | as the step | as the step | stay put relative to the ball | 1          |

The game's own quality steps decide the detail, as for the field. Glow and segments are
shader variants, so a step change rebuilds the shader once.

### Developer viewer

A **Ball trail (D3)** row, independent of the Zone rows:

- **trail on / off** (off by default, so D1 and D2 preview as before);
- **length**, 10 to 100% of 0.36 s;
- **speed**, 0.5 to 2×: how fast the energy segments travel;
- **straight flight** (with **ball flying in**): a straight line in at a steady height,
  to compare with the bending flight.

Everything applies on the next frame. The trail shares the zone's quality steps, reduced
motion and pause. It takes the zone's colours only while the Zone preview is
**attracting**, as in a game only while the server pulls. D1, D2 and D3 can be shown
alone or together. Scriptable through `__VIEWER__.set({ trail, trailLength, trailSpeed,
ball: { straight } })`. `__VIEWER__.trailMask()` draws a frame with and without the trail
and compares the pixels on the ball's disc and round it.

### Performance

**Conditions.**

- **Build and machine:** the production build, in Chrome, on this machine. The load
  average was 3 to 7 (other work was running).
- **Viewer:** wide view, ball flying in, 1280 × 720.
- **Conditions compared:** the ball alone, D3 alone, D1 + D2 (attracting, ribbons on),
  and D1 + D2 + D3.
- **Rounds:** each condition at each quality step and with reduced motion, in three
  interleaved rounds of 5 s.
- **CPU:** the main thread's time drawing the frame (`gl.render`).
- **GPU:** `EXT_disjoint_timer_query_webgl2` round each frame; it was available and
  steady this time, at about 1.8 to 2.0 ms.

Changes are per round (round 1, round 2, round 3), in ms:

| Step           | Draw calls (ball → D3; D1+D2 → all) | CPU, D3 alone       | CPU, D3 on D1+D2    | GPU, D3 alone       | GPU, D3 on D1+D2    |
| -------------- | ----------------------------------- | ------------------- | ------------------- | ------------------- | ------------------- |
| high           | 17 → 18; 21 → 22                    | −0.14, +0.01, +0.01 | −0.02, +0.03, +0.01 | +0.10, +0.03, −0.03 | +0.10, +0.03, +0.09 |
| medium         | 17 → 18; 21 → 22                    | 0.00, +0.04, +0.01  | +0.03, +0.05, −0.01 | 0.00, −0.02, −0.02  | 0.00, +0.07, +0.07  |
| low            | 17 → 18; 19 → 20                    | +0.01, +0.02, 0.00  | +0.02, +0.03, +0.04 | +0.03, +0.03, −0.01 | +0.02, −0.02, +0.05 |
| reduced motion | 17 → 18; 19 → 20                    | +0.06, −0.01, +0.03 | +0.04, +0.01, +0.02 | −0.02, −0.07, +0.11 | −0.01, +0.02, +0.04 |

- **Draw calls:** exactly +1 at every step, alone or with D1 and D2. In a game, while
  D3 draws, the ball's dot trail (10 to 21 small sphere meshes, one draw each) stands
  aside. So the ball's trail goes from up to 21 draws to 1.
- **CPU:** every change is within ±0.14 ms. The same condition varies by up to 0.29 ms
  between rounds (0.52 to 0.82 ms for the ball alone), so no cost is resolved. The
  trail's own per-frame JavaScript was timed directly in Node: 6.4 µs at the highest step
  (40 points), 4.4 µs medium, 2.7 µs low. That covers the history, resampling, writing
  the buffers and the speed estimate. Each frame also sends about 2 KB of vertex data to
  the GPU.
- **GPU:** every change is within ±0.11 ms, the same size as the round-to-round spread.
  No cost is resolved. The ribbon is at most 78 triangles; its fragments are few and
  cheap.
- **Memory:**
  - **Buffers:** made once at the highest detail: 80 vertices with 9 floats each, and
    234 indices. Under 4 KB.
  - **Viewer:** turning the trail on and off five times left geometries at 15 each time,
    with mount and disposal counts equal.
  - **Game:** five training sessions in one page left 0 geometries and 0 textures after
    each, shader programs at 19 to 20, and mounts equal to disposals.
- **Fast shots:** training feeds measured up to about 14 m/s along the trail. At the
  gameplay camera the trail stays readable, a tapering line several pixels wide (see the
  screenshots in the evidence). Smashes are faster; they were not measured here.

### Debug hook

- `__PB__.ballTrail()` gives each trail's state: visible, points, reach, length, speed,
  segment phase, level, most zone pull, draws, resets and why, the drawn points, and the
  ball mask. It also gives mount and disposal counts.
- `__PB__.ballPath()` starts recording where the ball is drawn on every animation frame
  (`[t, x, y, z, inPlay, rally]`, bounded). This is independent of the trail.

## Tests

- **`apps/client/test/zoneFx.test.ts`** (18 tests):
  - which state shows, for every look, phase, last hitter, ball and connection case;
  - doubles partners;
  - the easing at 30, 60 and 144 fps, and the state log;
  - the quality steps and reduced motion;
  - one fixed particle buffer;
  - shader rebuilds only on a step change;
  - uniforms written in place, and disposal.
- **`e2e/zoneFx.spec.ts`** (5 tests, no private model needed):
  - **own, opponent and spectator views:** exactly one field, the athlete's, on the
    athlete's drawn position;
  - **disconnect:** the field fades out in the other views;
  - **no field:** for the name without the key, or a room without developer abilities;
  - **training:** each pulled shot lights the field, and the rally end settles it.
    Attraction is only ever seen in a rally, and leaving frees the resources;
  - **quality and reduced motion:** the draw calls and motes at each step;
  - **doubles:** the partner's view.

## D3 tests

- **`apps/client/test/ballTrail.test.ts`** (27 tests):
  - **The drawn path:** the trail starts exactly at the drawn ball; every point lies on
    the path the ball was drawn along; memory is bounded; it is the same at 30, 60 and
    144 fps.
  - **Shape:** a straight flight leaves a straight trail (within 0.01 mm); a bending one
    bends the same way, either way round.
  - **Controls:** length from 10% to 100%, in seconds and in metres; speed from 0.5× to
    2×; bad values clamped.
  - **Forgetting:** held, hidden, jump (and a long frame that is not one), the rally end
    at 30, 60 and 144 fps, and the next serve.
  - **Honest zone colours:** none without a named pull; per point only where the pull
    was.
  - **The ball mask:** its maths, and the ball's screen radius against three.js's own
    projection.
  - **Quality and reduced motion.**
  - **GPU resources:** fixed buffers, rebuilds only on a variant change, uniforms written
    in place, and disposal.
- **`apps/client/test/zoneFx.test.ts`** (+2 tests, 1 strengthened): a change of target
  cuts the old target's ribbons on the very first frame. A pull that ends with nobody
  named still fades. `elsewhere` is set only in play, in a rally, for someone else.
- **`e2e/ballTrail.spec.ts`** (5 tests, no private model needed):
  - **In a game (training):**
    - while the rally is on, the trail starts exactly at the drawn ball (within 1 mm);
    - every point is within 1 cm of the ball's drawn path in the current flight, as
      recorded frame by frame by the debug hook, independently;
    - it is gone within 0.25 s of the rally's end, measured from the first frame drawn
      after the rally, as recorded frame by frame. A frame stall at the moment the
      rally ends therefore doesn't count against it;
    - zone colours appear only after a named pull;
    - leaving the game frees everything.
  - **Quality steps and reduced motion in a game:** the point count at each step, one
    draw, and segments that stay put with reduced motion.
  - **Viewer controls:** on and off from the button, length and speed from the sliders
    (on the next frame; 2× is twice 1×), a bending flight curved and a straight one
    straight.
  - **Never over the ball:** four views, the ball flying toward, away from and across
    the camera. More than 20 checks, each drawing the frame with and without the trail:
    not one pixel of the ball's disc changes, while the trail shows right round it.
  - **D1, D2 and D3 alone and together:** turning one on or off leaves the others
    exactly as they were. The trail takes the zone's colours only while attracting.
- **`e2e/zoneAttraction.spec.ts`** (strengthened): with two secret athletes, no grace
  period at a change of target.

**Mutation checks.** Each important behaviour was broken on purpose, one at a time, and
the tests run. All 21 were caught; the logs are kept as evidence.

- **13 caught by unit tests:**
  - the head off the ball;
  - no reset on held or hidden;
  - no reset on a jump;
  - recording past the rally end;
  - the jump measured from the last kept point;
  - length ignored;
  - speed ignored;
  - points off the drawn path;
  - zone colours without a named pull;
  - a mask smaller than the ball;
  - the D2 handoff fading instead of cutting;
  - `elsewhere` never set;
  - reduced motion still flowing.
- **8 caught by browser tests:**
  - **no mask in the shader:** 203 levels of change on the ball's disc;
  - **the head 5 cm off:** "head off the ball";
  - **a held ball counted as in play:** a point 7.7 cm off the flight;
  - **the rally end ignored:** "trail long after the rally", 0.28 s;
  - **the length or speed slider not wired up** (two checks);
  - **the trail tinted whatever the zone's state;**
  - **reduced motion ignored.**

## Paddle impact (D4)

When the secret athlete returns the ball, three things show at the moment of contact:

- a compact energy burst at the contact point;
- a shockwave ring across the return direction, growing and fading;
- particles flying out along the return direction.

The whole effect is over in 0.45 s.

### What triggers it (the server, only)

The trigger is the server's own `hit` event. `GameSimulation.tryHit()` sends it only on
the path that met the ball and launched it. Every failed path returns before it:

- no swing, or the swing's window has passed;
- the player may not hit now;
- nothing in reach;
- a kitchen fault;
- waiting for the bounce.

Since D4 the event also carries:

| Field        | Value                                                                      |
| ------------ | -------------------------------------------------------------------------- |
| `vx, vy, vz` | The `Shot` the server just passed to `launch()`: the exact launch velocity |
| `serve`      | `true` from `requestServe` (anyone's, the coach's included)                |
| `zone`       | `zoneIds.has(id)`: the court's `zoneIds` is the room's `tezukas` set       |

`tezukas` is added to only in `onJoin` under `grantsTezuka` (the name, the developer
key and a room that allows it), and removed when the player leaves. Rooms without
developer abilities and tournaments keep an empty set. So `zone` is the server's grant
itself, never a name, look or room.

The coach's feed carries its own launch velocity, `serve: false` and `zone: false`. The
coach's serves are serves; its returns are ordinary hits.

**The client shows an impact only for an event that is** a `hit`, `zone === true`,
`serve === false`, with finite contact and velocity, by a player on the court in focus
(`impactSkip` in `apps/client/src/ball/impact/impactFx.ts`). A successful return means
the server accepted the contact and launched the ball. Where it lands doesn't matter.

### Where it lives

All in `apps/client/src/ball/impact/`:

| File                   | What                                                                                   |
| ---------------------- | -------------------------------------------------------------------------------------- |
| `impactFx.ts`          | The trigger rule, de-duplication, scheduling, the slot pool, look, quality, debug info |
| `impactResources.ts`   | The shaders, geometry and materials, with `dispose()`                                  |
| `PaddleImpact.tsx`     | The component: steps the pool each frame, two draws while showing, none otherwise      |
| `GamePaddleImpact.tsx` | Feeds it the game's server events; mounted only while a secret athlete plays           |

`session.ts` now hands each event's listeners its display time (`at`). It also counts
how many times the queued effects have been dropped (`fxEpoch`).

### When it shows

- **At the event's display time:** the moment the drawn world reaches the server tick
  of the hit, the same time the game's own hit flash uses. The local athlete sees it on
  the server's confirmation (no prediction), as for the flash.
- **De-duplicated:** by court, tick and hitter, the last 32 remembered. The server sends
  one per launch.
- **Dropped if more than 1 s late** (a hidden or stalled tab), as `Effects` drops events.
- **Bounded:** 3 slots, the oldest replaced; at most 8 waiting; logs of 64.

**A new serve** (the phase turning to serving) marks a rally boundary at the room's
server tick:

- impacts already showing finish their 0.45 s;
- impacts still waiting from before the boundary are dropped;
- a hit from before it that arrives later is refused (`previous-rally`).

So no impact from the previous rally can appear once the next one has begun.

**Everything is cleared on:**

- a new room, a court change, leaving, or losing the connection for good (`fxEpoch`). This
  also forgets the rally boundary, since server ticks start again in another room;
- unmount.

A short drop that reconnects to the same room clears nothing.

A player leaving the court takes their waiting and showing impacts along.

### How it looks

- **Colours:** the TEZUKA ZONE palette (white core, cyan, blue), blended rather than
  added, as D3 is.
- **Size:** `power` sets the size (0.75 to 1.35); a jump smash adds 35%.
- **Brightness:** a perfect return is brighter and whiter (1.6×).
- **Burst:** faces the camera, gone within the first 40%.
- **Ring:** grows to about half a metre (× size) as it thins and fades.
- **Particles:** fly in a cone round the server's launch direction, slowing.
- **Never over the ball:** the D3 trail's screen-space mask leaves the ball's disc
  untouched.

### Quality and reduced motion

| Step           | Particles | Ring         | Draw calls while showing |
| -------------- | --------- | ------------ | ------------------------ |
| high           | 24        | expands      | 2                        |
| medium         | 14        | expands      | 2                        |
| low            | 6         | expands      | 2                        |
| reduced motion | 0         | still, fades | 1                        |

Nothing is drawn, and no uniforms are written, while no impact shows.

### Developer viewer

The **Paddle impact (D4)** row has these controls:

- on and off (off by default, so D1 to D3 preview as before);
- **show one**;
- power, direction, **perfect** and **jump smash**.

**show one** feeds the same code a preview event shaped like the server's. It is never
sent anywhere. Quality steps and reduced motion are shared with the zone. Scriptable
through `__VIEWER__.set({ impact, impactPreview })` and `__VIEWER__.fireImpact()`.

### Debug hook

- `__PB__.paddleImpact()`: what is showing and waiting, every hit event the effect was
  given and what became of it (shown, or skipped and why), and mount and disposal counts.
- `__PB__.fxLog()`: every server event as the page received it, recorded independently
  of the effect (the browser tests compare the two).

### Tests

- **`apps/server/test/hitEvent.test.ts`** (14):
  - each return's and serve's velocity and contact are exactly what `launch()` was given;
  - `zone` only for the granted athlete, following the grant as the room keeps it;
  - a player named Tezuka without the grant gets none;
  - the coach never carries `zone`, in the feed, its serves or its returns.
  - **No `hit` at all for:**
    - a swing with nothing in reach;
    - a late swing;
    - a kitchen fault;
    - waiting for a bounce;
    - a two-bounce wait;
    - a second click in one swing.
- **`apps/client/test/paddleImpact.test.ts`** (18):
  - the trigger rule over every case;
  - shown once, at its moment, at the server contact along the server velocity;
  - duplicates, stale events, the bounded pool and queue, clearing, a player leaving;
  - a new rally: a showing impact completes; waiting and late previous-rally hits are
    never shown; a room or court change still clears all;
  - two athletes;
  - the size and brightness scaling;
  - quality and reduced motion;
  - resources and disposal.
- **`e2e/paddleImpact.spec.ts`** (5), comparing each view's impacts with the server's
  hits as that page received them:
  - **training:**
    - missed swings reach the server (the swing count goes up) but send no hit and draw
      nothing;
    - every return is one impact, at its contact, along its velocity;
    - the coach's hits are turned away as `not-zone`;
    - each hit's velocity matches the ball the server then replicated;
    - two draws and the step's particles while showing;
    - freed on leaving;
  - **an ordinary player:** no impact mounted at all;
  - **the athlete's own serve:** `zone` but a serve, so no impact;
  - **two secret athletes in doubles:** each return is its hitter's own impact, in both
    athletes' views;
  - **the viewer:** quality steps, reduced motion, nothing drawn once over, freed when
    turned off.

**Mutation checks.** All 12 were caught:

- **Server:** `zone` true for every return; a serve not flagged; a wrong velocity
  component; the coach's feed granted.
- **Client:** `zone` ignored; serves not excluded; no de-duplication; the direction
  flipped; stale events shown; reduced motion ignored.
- **Wiring:** the client forging `zone`; the display time ignored.

A further 5 for the rally boundary were also caught:

- a new serve clearing what shows (the earlier behaviour);
- a new rally stopping showing impacts;
- waiting previous-rally impacts kept;
- late previous-rally hits accepted;
- the boundary never marked.

## Zone title reveal (D5)

When a game starts with the secret athlete on court, every view of that court shows a
short title card, **TEZUKA ZONE**, and screen readers hear "Tezuka Zone" once. The zone
itself is always on (there is no button or activation); D5 marks the moment a game
begins with it.

### What triggers it (the server, only)

`GameSimulation.startGame()` (and nothing else) calls `announceZone()`, which pushes one
event:

```ts
{ kind: 'zone', ids: string[] } // stamped with tick and court like every event
```

- `ids` are the seated, connected players in the court's `zoneIds` (the room's `tezukas`,
  added to only in `onJoin` under `grantsTezuka`), in seat order. None: no event.
- Two athletes (either team) share one event, so one title.
- `startGame` runs for the first game, back from the lobby, a rematch and training on
  join. A new serve, a resume after a pause (a reconnect), a drill change and a
  tournament's other courts never call it. Tournaments never grant the athlete.
- Pushed outside a tick, it is sent with the next one, through the same broadcast and
  display-time pipeline as every event. Events are not replayed: a reconnecting or late
  page never receives an old one.

The title is cosmetic: gameplay, physics, hit detection, scoring and authorization are
unchanged. `Effects.tsx` now names the net-cord branch explicitly, so a `zone` event can
never play a net sound or flash (TypeScript also refuses the old catch-all now).

### Where it lives

All in `apps/client/src/ui/zoneTitle/`:

| File               | What                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------ |
| `zoneTitleFx.ts`   | The rules: which events, de-duplication, scheduling, the exit, announcements; no DOM |
| `gameZoneTitle.ts` | The page's one title state, fed the game's events; the frame loop (only while busy)  |
| `ZoneTitle.tsx`    | The overlay (DOM + CSS) and the polite live region                                   |

The CSS is in `apps/client/src/index.css` (`.pb-zt*`). `App.tsx` starts listening when
the page opens, mounts the overlay under the HUD in the game, and the live region always.

### When it shows

- **At the event's display time.** The server stamps the event with the game start's
  tick; each page turns that tick into its own due moment on its display clock, as it
  does for every other effect. The due moments are close, not identical: each page's
  interpolation delay adapts between 60 and 150 ms (`MIN_DELAY`, `MAX_DELAY`), so one
  tick may be shown up to 90 ms apart by design, plus each page's estimate of the server
  clock, which a page stalling as the messages arrive skews. Measured across three
  pages, the due moments were 0–64 ms apart on a quiet computer and up to 251 ms apart
  on a heavily loaded one.
- **The card can start later than its due moment:** a page that is stalling holds the
  title back (below), so there the card appears after its due moment. The browser test's
  500 ms limit on how far apart the pages' due moments are is a sanity bound that catches
  a broken schedule. It is not a guarantee that the cards appear within 500 ms of each
  other: visual synchronization between pages is not guaranteed.
- **Not into a stall:** a game's first moments can stall a page (training's scene setup
  measured 170–620 ms frames right at that moment, swallowing the reveal). A title waits
  until three frames in a row come without a stall (no frame over 100 ms), at most 1 s.
  A steadily slow computer is not stalling and is not held back. Measured: casual games
  start on time; training waited 0.2–0.7 s. A page stalling at a game start can start
  up to the cap late. Past the cap, it still waits for a frame that follows an unstalled
  one (the first frame after a freeze can come before the page has handled the messages
  queued during it), but no longer than 1.5 s past its moment (`SETTLE_WAIT`): a page
  that never draws an unstalled frame still gets it then. (Waiting without that limit,
  a heavily loaded spectator page dropped the title as stale in one browser run.)
- **Never once the ball is in play:** if, when it could begin, the server's phase is a
  rally or a `hit` (a serve or the coach's feed) at or after the game start's tick has
  been received, it is skipped (`in-play`): a start held back past the serve is no
  introduction any more, and is neither shown nor announced. Should a frame still begin it
  before such a serve is handled, the serve (its moment at or before the title's start)
  sends it out at once (0.2 s fade, `in-play`), unannounced. In training, whose machine
  feeds 1.3 s after the start, a page stalling the whole time (measured 1 in 6 starts on
  the test computer) skips it this way.
- **Dropped** if first seen more than 2 s late (a hidden tab, or one freeze that long).
- **One per game start:** keyed by court and tick, the last 16 remembered; a repeated
  message is never shown or announced again. A newer game start replaces a showing one.
- **Checked when it begins:** at least one named athlete is on the court in focus and
  connected.

**It leaves:**

| Why                               | When                                                   | Exit   |
| --------------------------------- | ------------------------------------------------------ | ------ |
| As planned                        | at 1.50 s                                              | 0.45 s |
| The ball is put in play (`rally`) | 0.2 s later, but not before 0.6 s (the letters are in) | 0.25 s |
| The athlete drops or leaves       | at once                                                | 0.2 s  |
| A serve handled after it began    | at once (the ball was in play first)                   | 0.2 s  |
| Another room or court, leaving    | at once (`fxEpoch`), with what waits                   | none   |

The state lives outside React (one per page), so a remount never replays a title or its
announcement; a remount halfway carries the animation on from where it is.

### How it looks

A cinematic card in the zone palette, over a translucent navy band:

| Beat    | From–to (s) | What                                                                      |
| ------- | ----------- | ------------------------------------------------------------------------- |
| line    | 0–0.18      | a thin cyan-white line opens from the middle, then fades by 0.5 s         |
| band    | 0.18–0.35   | the navy band (60% at most, faded at its ends) opens vertically           |
| letters | 0.12–0.50   | letters slide in left to right (20 ms apart), a glint on the leading edge |
| hold    | 0.50–1.50   | readable; one slow highlight sweep (0.65–1.35 s)                          |
| exit    | 1.50–1.95   | drifts up 0.3em and fades as the band closes                              |

- "TEZUKA" heavy italic white (`#F4FCFF`), "ZONE" cyan (`#00C8FF`), a soft blue glow
  (`#2456FF`) and a dark shadow for legibility over bright courts.
- Only `transform` and `opacity` animate; no blur, backdrop filter or animated shadow.
- **Placement, measured** from both players' cameras at every distance and every
  spectator view (the vertical field of view is fixed, so the shares hold at every
  aspect): ball and paddles never above 32.5% of the window's height, heads never above
  28.6%, and the players' name tags (20 px sprites above the heads) never above 25.4%.
  The HUD's top stack (scoreboard and message) ends at 96 px in singles, 104 px in
  doubles (124 px in a 960 px wide window, the scoreboard's two rows wrapping).
- **So the card is fitted into that gap** (`titlePlacement`): measured once when a title
  begins, from the HUD stack's bottom + 4 px to 25% of the height − 3 px; the band is
  1.4em tall and 12.5em wide, the font `min(3.3vw, 2.9rem, gap ÷ 1.4)`, centred in it.
  Smaller than 18 px (no legible title fits: doubles in windows under about 600–640 px
  tall) and it is not drawn at all, though still announced: never over the HUD, a tag,
  a head, the ball or a paddle.

| Window           | Band (px)                       | To the HUD | To the highest tag |
| ---------------- | ------------------------------- | ---------- | ------------------ |
| 960×540          | 286×32 at y 100                 | 4 px       | 5 px               |
| 1280×720         | 528×59 at y 109                 | 13 px      | 18 px              |
| 1920×1080        | 580×65 at y 151                 | 55 px      | 68 px              |
| 1280×1024        | 528×59 at y 147                 | 51 px      | 63 px              |
| 960×540, doubles | not drawn (room for 17 px type) |            |                    |

The first try, at 30%, covered the far player (caught by the test, and by a mutation
check since). The second, a fixed 23% sized for heads only, covered the top of the far
player's name tag from the Purple-end spectator view at 960×540 and touched it from
the far player camera (seen in screenshots; the head point was 5 px clear, the tag above
it was not). Fitted to the gap, screenshots of the reveal (line, letters, hold, exit) at
960×540 and 1280×720 from those views show it clear of the message and the tag.

### Quality, reduced motion and accessibility

| Step           | Line and glint | Letters slide, band opens            | Glow        | Sweep |
| -------------- | -------------- | ------------------------------------ | ----------- | ----- |
| high, medium   | yes            | yes                                  | yes         | yes   |
| low            | yes            | yes                                  | no          | no    |
| reduced motion | no             | no: a 0.2 s fade in, 0.35 s fade out | as the step | no    |

- **Screen readers:** a polite live region (`role="status"`, always mounted) says
  "Tezuka Zone" once per game start, 0.25 s after the title begins (so a title withdrawn
  on its first frames is never spoken), then empties after 4 s so the next title is a
  change. The card is `aria-hidden`.
  - **Also when the card does not fit:** where there is not enough room between the HUD
    and the name tags for a legible card ("Placement, measured" above), the card is not
    drawn but the announcement is still made. This is intentional: the zone is active
    either way, and only the decorative card could not fit.
  - **Never repeated:** a duplicate event, a reconnect or a remount never announces it
    again. A title skipped before it begins (stale, or the ball already in play) is
    never announced.
- **Input:** `pointer-events: none`; it never takes focus, clicks or keys.
- **Flashing:** one thin line, once; no flashing in the hold.
- **Cost:** no WebGL draw calls; no JavaScript per frame while idle (a frame loop runs
  only while a title waits or shows, and four changes per title: begin, announce, exit,
  end).
  No new dependency, font or asset.

### Developer viewer

The **Zone title (D5)** row has **show title** and **ball in play**, with the zone row's
quality step and reduced motion. Scriptable: `__VIEWER__.fireTitle()`,
`__VIEWER__.titleBall()`, `__VIEWER__.title()`.

### Debug hook

- `__PB__.zoneTitle()`: what shows and waits, every event and what became of it (with
  its planned exit), announcements, whether the frame loop runs, the card as drawn
  (boxes, state, parts), where each recent title was placed and from what, and what the
  live region says.
- `__PB__.sightlines()`: the ball, each paddle (face and grip), each player's head and
  feet, and each name tag's box on screen, for checking nothing is covered.

### Tests

- **`apps/server/test/zoneEvent.test.ts`** (11): one event per game start naming the
  granted athlete; none without a seated grant; two athletes one event (same team and
  opposite teams); none on new serves, a pause and resume, or drill changes; again back
  from the lobby and for a rematch, with new ticks; only connected athletes; training
  once at join, never the coach. Over real WebSockets: the athlete, opponent and
  spectator receive the same single event, nothing on a reconnect, a new one after the
  lobby; none for the name alone, a wrong key or a room not allowing it; training with
  and without the key.
- **`apps/client/test/zoneTitle.test.ts`** (39): the trigger rule; once at its moment;
  duplicates; a rematch; two athletes; replacement; absent athletes; the stall wait and
  its cap; stale events; the timing at 30, 60 and 144 fps; the ball in play; the athlete
  gone; a new epoch; reduced motion; quality; bounds; change notifications. **A late
  start:** the ball put in play during the stability wait (by the phase, and by the serve
  alone), before the cap runs out, and after a freeze (the first frame does not start
  it; or, if one did, the serve sends it out unannounced); the normal reveal kept; old
  hits ignored; announced a moment in. **Placement:** fitted between the HUD and every
  tag at seven window sizes and HUD heights; not drawn where no legible title fits.
- **`e2e/zoneTitle.spec.ts`** (10), checking each page's titles against the server's
  `zone` events it received, and the live region with a MutationObserver. Each title's
  timing is checked from its recorded plan (`exitAt`, `exitFor`: 1.5 s + 0.45 s, or a
  0.25 s exit begun between 0.6 and 1.5 s for the serve, 0.2 s when the athlete goes),
  and its end no sooner than planned; the frame that ends it follows the plan by a few
  milliseconds normally, later on a loaded computer:
  - training: one title, announced once, or (the first feed before the page could begin
    it) skipped `in-play` and unspoken; none on drill changes; no frame loop once idle;
  - **a start held back past the serve:** the page made to stall (150 ms frames) from
    the moment the title waits, Bob serving meanwhile: never shown or announced; the page
    frozen across both the game start and the serve: skipped (or out at once), unspoken;
    then a normal start: the full reveal, announced;
  - leaving mid-title clears it at once; a new room starts afresh;
  - ordinary players and a keyless or wrong-key "Tezuka": no event, title or speech;
  - a 1v1 and a spectator: one reveal in all three, at the same due moment, the card
    hidden from readers and not taking the mouse; nothing on a
    reconnect; a new title after the lobby, cut short by the serve in every view; the
    athlete dropping mid-title fades it for the others;
  - the zone event plays no net-cord sound (a spy on the synthesized sounds, which does
    hear the serve);
  - two athletes in doubles: one title, announced once; at 1280×720 drawn clear of the
    HUD and every tag in both views; at 960×540 drawn only where a legible one fits,
    announced either way;
  - about 430 ball, paddle, head and name-tag positions per run clear of the band, and
    the band below the HUD: both players at every camera distance, every spectator view,
    at 960×540, 1280×720, 1920×1080 and 1280×1024;
  - reduced motion (a plain fade) and low quality (no glow, no sweep);
  - the viewer row.

**Mutation checks.** All 30 were caught:

- **Server (5):** the grant ignored; sent on every serve; dropped athletes named; one
  event per athlete; never sent.
- **Client (10):** no de-duplication; the epoch never clearing; the ball in play ignored;
  reduced motion ignored; absent athletes shown; no stale check; no stall wait; the
  athlete gone ignored; other courts accepted; announcing duplicates.
- **Browser (4):** the zone event playing the net-cord sound; the card taking the mouse;
  reduced motion still sliding letters; the card at 30% (over a head).
- **Late start and placement (9):** no in-play skip (unit, and in the browser, where the
  title then showed after the serve); the serve's hit ignored; no withdrawal; announced
  on the first frame; the settled frame ignored; the HUD ignored; always drawn; the tag
  line taken at the heads (28.6%).
- **The settle limit (2):** the settled frame ignored; waited for without a limit.

## Browser test record (D3)

| Run                 | Result                                           | The failure                                                                                                                             |
| ------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Main folder         | 45 passed                                        |                                                                                                                                         |
| Clean copy, first   | 40 passed, 2 failed, 3 skipped                   | (a) D3 viewer test: disposal read before React had unmounted the trail; (b) the swipe-to-curve serve test                               |
| D3 tests, after (a) | 5 passed ×2 (main); clean: 4 passed, 1 timed out | The never-over-the-ball test timed out once in the clean copy (a pixel read-back stalled)                                               |
| Main folder, final  | 45 passed                                        | `dist` unchanged by `yarn check` and the suite                                                                                          |
| Clean copy, final   | 41 passed, 1 failed, 3 skipped                   | (c) TEZUKA ZONE physics, side 1: the ball came no closer than 3.2 m (limit 1.4 m), with 34 samples where every earlier run had about 62 |

The 3 skipped tests need the private model, which a clean copy doesn't have.

- **(a) Fixed, confirmed cause.** The test asked React to unmount the trail and read the
  state in the same moment. It now waits for the unmount. The disposal assertion is
  unchanged.
- **(b) Not changed, existing intermittent failure.** "Swiping the mouse while serving
  curves the ball": Alice's own input saw no swipe (`mouseSpeed: 0`). It also failed 1 in
  3 in the main folder, and 1 in 6 on the committed pre-D3 code, with the same symptom,
  so D3 did not cause it. No secret athlete plays in it, so no D3 code runs. The cause is
  not confirmed. Hypothesis: on a loaded machine, too few real-time mouse moves land in
  the input's speed window before Space is pressed.
- **The timeout, made cheaper, not confirmed.** It did not happen in 6 reruns (3 in each
  folder). The check now reads back only the square round the ball, not the whole frame
  twice. Its assertions are unchanged, and it still caught the missing-mask mutation
  (203 levels of change on the ball).
- **(c) Found and fixed (in the pre-commit audit): a test timing defect, not physics,
  not D3.**
  - **Reproduction:** 20 runs with D3 passed 20; 20 runs on the pre-D3 code passed 18.
    Both failures had the clean-copy signature: Bob's first serve, about 35 samples,
    closest approach 3.1 to 3.4 m, then Tezuka serving.
  - **Diagnosis:** an instrumented copy (outside the repo) recorded Bob's aim, the camera
    and the rally's end message. The test aimed at the sideline (x = 3.6 m) while the
    camera was still easing into place at the start of the match. It moved 0.3 to
    0.7 m sideways before the serve, so the aim the game used drifted to 3.78 to
    4.00 m. In 4 of 15 runs the serve was called "Serve in the wrong box — Side out",
    so the ball never travelled to Tezuka, yet the test judged that rally as a shot to
    him. Every failure matched a "wrong box" call.
  - **Why side 1 only:** it is the only test where Bob serves the match's first point.
  - **Fix:** `aimAt` in `e2e/tezukaZone.spec.ts` now waits for the camera to stop
    moving before pointing the mouse. The assertions are unchanged, and nothing changed
    on the server. Afterwards, 20 of 20 passed under heavy load (load average 8 to 10),
    every first serve coming within 0.81 m of Tezuka.

**Rally-end timing (audit).** The check now measures from the first frame drawn after
the rally, as the debug hook records frame by frame. Before, it measured from when a
sample first saw the store's phase change, so a frame stall at that moment counted
against the trail.

- **A working trail:** in three runs it was seen fading for at most 0.134 s, inside its
  designed 0.15 s fade.
- **With the rally end ignored (mutation):** 79 violations, from 0.265 s up to 1.22 s;
  it lingered until the next serve. The 0.28 s once reported was simply the first sample
  past the 0.25 s limit, not a narrow margin.

Logs and test artefacts for every failure are kept in
`private-assets/tezuka/evidence/d3/` (gitignored).

## Browser test record (D1)

| Run | Result              | The failure                                                                                                                                                                                   |
| --- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 36 passed, 1 failed | `multiplayer.spec.ts` "two players create/join…": Bob moved 0.38 m in 400 ms where more than 1 m was expected. No secret athlete in that test, so no field. Passed 3 of 3 alone. Not changed. |
| 2   | 36 passed, 1 failed | The new training test required two pulled shots and saw one. Rewritten to check that every sustained server pull lights the field.                                                            |
| 3   | 37 passed           |                                                                                                                                                                                               |

- **The run-1 failure** is a timing-sensitive movement check on a heavily loaded machine
  (load average 7 to 17, with `yarn host` rebuilding during the run). It is recorded here
  and its artefacts are kept. Its assertions are unchanged.
- **The training test can't pass vacuously:**
  - it needs at least one sustained pull (6 or more samples in a row) in the server's own
    replicated state, in a rally, from the other team's shot;
  - every such pull must show as attracting;
  - with attraction deliberately broken (`MIN_PULL` raised so the field never attracts),
    it failed: "pull at samples 0-17 not shown".

## Limitations

- **No pull from the athlete's own side:** the zone only acts on opponents' shots, so
  the field never shows attraction while the athlete hits.
- **The field's own CPU cost** can't be resolved in the browser on this machine below
  about ±0.5 ms per round (see Performance). It was measured directly only for the
  JavaScript part.
- **Not checked by eye at full frame rate on a fast GPU:** the field was judged from
  screenshots and measurements.
- **No soft lighting on the athlete:** the blue light is painted on the ground, not cast
  by a real light. A real light would change every lit material's shader and cost more.
  D6 can revisit this.
- **D3 at rally end:** the trail stops where the rally's flight ended and fades there for
  0.15 s while the dead ball flies on. This is deliberate (it shows the rally's flight,
  not what follows), but for that moment the trail is not attached to the ball.
- **D3 on smashes:** not measured at full smash speed. Training feeds reached about
  14 m/s. A faster shot only makes the trail longer (it is a time), so it should read
  at least as well.
- **D3's zone colours** follow the pull on the ball as drawn. The client's prediction can
  zero the pull for a moment at a bounce, so a few centimetres of trail there may show
  the ball's own colours.

- **D2's two-athlete browser test is intermittent on a heavily loaded machine** (load
  average 7 to 11).
  - **What fails:** the ribbons outlasting its 0.45 s allowance after a pull ends ("ribbons
    with no pull for this athlete"), and once, the spectator not seeing a dropped bot as
    disconnected within 10 s.
  - **Not caused by D3:** 2 of 5 runs failed with D3 and 2 of 5 on the pre-D3 code. It
    passed in each full suite and in 8 instrumented runs (0 failures to measure).
  - **Cause unconfirmed.** Hypothesis: the zone field caps each frame's step at 0.1 s
    when fading, so after a stalled frame the ribbons fade slower than real time. That is
    the flaw D3's trail clock was fixed for. Left unchanged, and recorded.

## Builds that can't replace the host's pages (D3)

`yarn host` serves `apps/client/dist`. Rebuilding that folder empties it first, so a page
already open in a friend's browser loses the files it loads later (the viewer, the VRM
loader) until it is reloaded.

| What                                         | Builds into  | Touches `dist`?                          |
| -------------------------------------------- | ------------ | ---------------------------------------- |
| `yarn host` (`yarn build` then `yarn serve`) | `dist`       | Yes, by design: it is the host           |
| `yarn build`                                 | `dist`       | Yes, as asked                            |
| `yarn check` (since D3: `yarn build:check`)  | `dist-check` | No (checked: identical before and after) |
| Browser tests (`yarn test:e2e`)              | `dist-e2e`   | No (since D1)                            |
| Unit tests, type checks, lint                | nothing      | No                                       |

So only a deliberate `yarn build`, or restarting `yarn host`, changes what the host
serves. `dist-check` and `dist-e2e` are gitignored and ignored by ESLint.
