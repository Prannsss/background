# Santorini — WebGPU caldera environment

A continuously animated Santorini caldera scene: a whitewashed village with blue domes on the left, the Aegean, the volcanic islands and sailboats on the right, and a stone terrace with bougainvillea in the foreground. Everything is procedural. There are no textures or model files.

It is rendered with **Three.js r187 `WebGPURenderer`**, using TSL compiled to WGSL. It runs entirely client-side and builds to a static site.

> **WebGPU is mandatory.** If `navigator.gpu` is missing, or no adapter can be obtained, the app stops and shows an explanation. It never falls back to WebGL silently. Use a recent Chrome or Edge (113+), Safari 26+, or Firefox 141+ on Windows.

## Run

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # static output in dist/ (relative paths: works from any sub-folder / CDN)
npm run preview    # serve dist/
npm run verify     # automated checks (see "Verification")
```

URL parameters:

| Parameter | Effect |
|---|---|
| `?t=18:30` | start time of day |
| `?speed=300` | length of the 24 h cycle in seconds |
| `?ui=0` | hide the HUD |
| `?dpr=1` | cap the device pixel ratio |
| `?skip=petals,boats` | debug only: disable systems |

Keyboard:

| Key | Action |
|---|---|
| Space | pause / resume everything |
| C | freeze or resume the day cycle only |
| A | atmosphere on/off |
| S | stats |
| H | hide the HUD |
| ← / → | move ±1 h, with a smooth transition |
| 1–6 | speed presets: 1, 3, 5, 10, 20 min, 24 h |

## Project structure

```
index.html                 HUD markup, loading + "WebGPU unsupported" screens
src/main.js                WebGPU detection → App init → UI
src/App.js                 renderer, lights, frame loop (zero-alloc), capture mode for tests
src/core/
  SimulationClock.js       analytic 24 h clock (phase 0..1), pause / cycle freeze / transitions
  Celestial.js             sun + moon ephemeris (36.42° N), moon phase, sidereal star rotation
  AtmosphereModel.js       CPU mirror of the scattering model (light colours, exposure)
  Environment.js           per-frame lighting state: sun/moon irradiance, sky probes, night factor
  webgpu.js                capability probe + unsupported message
src/render/
  Uniforms.js              all global GPU uniforms (written in place each frame)
  Atmosphere.js            compute-shader sky-view LUT, sky dome, sun/moon discs, stars, clouds,
                           aerial perspective (scene.fogNode), sky image-based lighting (environmentNode)
  PostFX.js                MSAA scene pass → exposure → DOF → bloom → ACES → grade/vignette/grain
src/world/
  Layout.js                coastline, cliff profile, island placement, camera framing
  Terrain.js Islands.js    caldera cliffs (stratified rock) and volcanic islands
  Village.js Props.js      procedural Cycladic houses, domes, stairs, pools, terraces, lamps (instanced)
  Materials.js             PBR plaster/stone/metal with imperfections, window instancing material
  Foreground.js            hand-composed terrace, stairs, railings, church dome, string lights
  Bougainvillea.js         grown vines + instanced bracts/leaves with wind animation
  Petals.js                GPU (compute) drifting petals (420)
  Ocean.js                 Gerstner ocean shader + CPU wave sampler
  Boats.js                 sailboats/motor yacht, wave-coupled motion, nav lights, wake foam
  Lamps.js                 artificial lighting (staggered switch-on), lamp reflections on water
  Wind.js CameraRig.js
src/ui/UI.js ui.css        controls + stats (allocation-free updates)
tools/verify.mjs           automated verification
tools/shot.mjs             headless renders (PNG) at given times of day
```

## WebGPU rendering pipeline

Each frame runs these steps in order:

1. **CPU update (allocation-free).**
   - The clock gives the phase. The ephemeris gives the sun and moon directions.
   - `Environment` derives light colours from the same Rayleigh/Mie/ozone model the GPU uses, plus ambient probes and the exposure.
   - Every system's `update()` runs: wind, boats, camera, and the petals' dispatch.
   - Results are written into uniforms in place.
2. **Compute passes.**
   - *Sky-view LUT* (256×128, `StorageTexture`): single scattering with Rayleigh, Mie and ozone, ray-marched for both the sun and the moon, plus a multiple-scattering approximation. Parameterised by absolute azimuth and a non-linear elevation, so the horizon gets most of the resolution.
   - *Petals*: 420 particles in storage buffers (`instancedArray`).
3. **Scene pass** (4× MSAA, reversed-Z depth).
   - Sky dome from the LUT, plus the sun and moon discs (lunar phase lit by the real sun direction), stars rotating with sidereal time, and clouds.
   - Physical materials with the sun and moon as shadow-casting directional lights. The irradiance and reflections come from the same LUT (a custom `environmentNode`).
   - Aerial perspective through `scene.fogNode`.
   - Ocean, village, foreground and vegetation.
4. **Post-processing.**
   - Exposure, then near-field depth of field, then bloom, then ACES filmic tone mapping in sRGB.
   - Then a filmic grade: S-curve, split toning, vignette and grain.

## The 5-minute day

`SimulationClock` never integrates frame deltas. The phase is analytic:

```
phase = anchorPhase + (now − anchorReal) / cycleSeconds      // 0 = 00:00, 0.25 = 06:00, 0.5 = 12:00, 0.75 = 18:00
```

- At the default 300 s per cycle, 00:00 / 06:00 / 12:00 / 18:00 fall at exactly 0 / 75 / 150 / 225 s. The result is independent of the frame rate: 30, 144 and jittered pacing give identical phases (see *Verification*).
- Changing speed, pausing or freezing the cycle **re-anchors** at the current instant, so the time of day never jumps.
- Manual time selection is a 2.5 s ease-in-out transition along the shortest path around the clock.
- The integer part of the phase counts days, which drives the moon's phase.
- Wave, wind, petal and boat animation uses a separate `animTime`. It keeps running when only the day cycle is frozen, and stops when everything is paused.

## Sun & moon

- The observer is at Fira (latitude 36.42° N). The camera looks WNW (azimuth 285°) across the caldera.
- **Sun.** Declination is 0° (equinox), so it rises at 06:00 due east, culminates at 53.6° due south, and sets at 18:00 due west. It passes behind the viewer's left shoulder and sets ahead-left over the caldera, as at the real viewpoint.
  - Hour angle: `H = (hours − 12)·15°`.
  - Equatorial to local: `sin(el) = sin(δ)sin(φ) + cos(δ)cos(H)cos(φ)`.
- **Moon.**
  - Elongation advances 12.19° per day (synodic month 29.53 d).
  - The ecliptic longitude includes the lunar orbit's 5.1° inclination. It is converted to RA/Dec with the obliquity, and to a hour angle with local sidereal time.
  - As a result the moon rises about 50 minutes later each day, and its phase changes accordingly.
  - The disc's terminator is computed from the actual sun direction, with earthshine on the dark limb.
- Both bodies are real `DirectionalLight`s with shadow maps. Their colour is the irradiance after atmospheric transmittance, so the sunset light turns orange-red physically, not through a gradient table.
- Moonlight is ≈ 1/400 000 of sunlight. A Purkinje (blue-shift) tint is applied at scotopic levels. Auto-exposure is derived from scene illuminance.

## Zero-allocation per-frame architecture

Nothing is created per frame. Avoiding `new`, array literals and closures is not enough in V8, though: **doubles get boxed into heap objects (HeapNumbers)** in a few non-obvious cases. Profiling found these, and the code avoids them:

| Pattern that allocates | What the code does instead |
|---|---|
| A freshly computed double passed as an argument to a function V8 does not inline (e.g. the atmosphere ray-march helpers) | Inputs and outputs go through module-level `Float64Array` scratch buffers (`skyRadiance(dir, light, out)`, `sampleWaves(io)`) |
| Writing a number to a scalar uniform's `.value` (a field that holds objects for other uniforms, so V8 keeps it tagged) | Per-frame scalars are packed into three `vec4` uniforms (`U.f0..f2`); shaders use swizzles (`U.time = f0.x`), and the CPU writes `U.f0.value.x = …` |
| `Vector3.set` / `Color.setRGB` / `Euler.set` with computed arguments | Component writes (`v.x = …`) and `quaternion.setFromEuler(euler)` |
| Plain `{x, y, z}` objects whose hidden class gets generalised to tagged fields elsewhere in the app | Sun and moon directions are `Float64Array`s |
| A small-integer `0` in a field that later holds doubles | Fields that hold doubles start as non-integer doubles |

Other measures:
- The HUD's strings are precomputed (1 440 `HH:MM` labels and number tables), and the DOM is only written when a displayed value changes.
- The petals are simulated entirely on the GPU. The CPU writes one `vec4` per frame for 420 particles.

**Scope.** This covers the application's own per-frame code: clock, ephemeris, atmosphere model, uniforms, lights, wind, boats, camera, petal dispatch, and the HUD with stats. Three.js's `renderer.render` / `renderer.compute` internals are third-party, and the audit stubs them out.

## Verification

<!-- VERIFY_RESULTS -->

## Performance notes

- Geometry is merged into a few draw calls per material.
- Windows, props, flowers and petals are instanced.
- The village has a near/far LOD split.
- The ocean is a polar grid whose density follows screen-space footprint. Its shader fades sub-pixel waves into roughness (LEAN) to stay alias-free.
- The shadow frustum is fitted to the visible village, and shadow maps re-render only while their light is above the horizon.
- The device pixel ratio is capped at 1.5. Use `?dpr=1` on weaker GPUs.
