## Syntax & Module Pattern
- ES6+ syntax: `const`/`let`, arrow functions, template literals.
- IIFE + revealing module pattern: `const Module = (function(){ ... })();`
- `'use strict'` at top of each IIFE.
- All constants in `Config` namespace (`Config.*`).
- Script loading order (main thread): config.js → theme.js → track_loader.js → chromosome.js → car_builder.js → hud.js → camera.js → renderer.js → game.js.
- Worker (`js/physics_worker.js`) loads via `importScripts`: planck.min.js → config.js → prng.js → car_builder.js → car_factory.js → chromosome.js → evolution.js → world.js. The main thread does NOT load planck/world/car_factory/prng.

## Physics (Planck.js)
- `planck.js` (no `b2` prefix). Methods: `lowerCamelCase`.
- Shapes are immutable.

## Modules
**config.js** — all global constants: simulation, physics (`TIME_STEP`, `CAMERA_*`, `MOTOR_SPEED`, `SPRING_*`), collision categories (`CAT_CAR`, `CAT_TRACK`, `CAT_DEBRIS`), car geometry, stop conditions.
**track_loader.js** — async load `track_data.bin` (Float32LE: x, y, angle × 500 segments).
**chromosome.js** — DNA: `{ genes: Float32Array(40), colors: Array(16) }`.
**car_builder.js** — decode genes → vertices, colors, wheels (pure functions).
**world.js** — physics simulation, breakage, scoring (runs only inside the worker).
**physics_worker.js** — Web Worker owning all physics + evolution. Loop: `setInterval(4ms)` + real-time accumulator (`floor` + remainder, `MAX_CATCHUP = 2s`); auto-advances cars and generations. Protocol: main→worker `init`/`sync`/`pause`/`resume`/`replaceCar`; worker→main `snapshot`/`carStarted`/`carFinished`/`generationDone`/`error`. Main sends `sync` every rAF and renders the latest snapshot; worker timers are never throttled, so simulation runs in real time in background tabs.
**evolution.js** — population selection/crossover extracted from game.js (worker-only).
**theme.js** — dark/light theme toggle, persisted to localStorage.
**hud.js** — HTML overlay: score, time, table, graphs.
**camera.js** — viewport management: position, smoothing, resize, coordinate transforms.
**renderer.js** — canvas rendering: grid, track, chassis, wheels, debris, sparks, parents.
**game.js** — thin bridge: spawns the worker, rAF loop requests a snapshot and renders/HUDs it, paste-DNA dialog, pause key. No physics on the main thread.

## Chromosome (DNA)
```
{ genes: Float32Array(40), colors: [[r,g,b], ... ×16] }
```
Decoded via `CarBuilder.decodeChromosome()`:
- `genes[0..15]` (j*2, j*2+1) — 8 segments: angle (sum 2π), magnitude [0.1, 3.0]
- `genes[16..39]` (i*3, i*3+1, i*3+2) — 8 wheels: on/off, axle angle, radius [0.1, 1.5]
- `colors[0..7]` — chassis segments; `colors[8..15]` — axles

## World
- 8 triangular chassis segments on single dynamic body.
- Suspension: `PrismaticJoint` + spring-damper motor in `_applySuspension()`.
- Wheels: `RevoluteJoint` with motor in `_applyMotorTorque()`.
- Breakage: `post-solve` impulse check on fixtures. Threshold: `BREAK_STRENGTH * fixtureMass`.
- Stop conditions (`_checkStopConditions`): stall, track end (1500m), time limit (5min), backward roll, destroyed (7 segments broken).
- Car assembly helpers: `_createChassisBody()`, `_createChassisFixtures()`, `_initChassisData()`, `_createWheelAssembly()`.
- State init: `_initState()` shared between constructor and `reset()`.
- Collision filters (world.js): `CAR_FILTER` (cat `CAT_CAR`, mask `CAT_TRACK\|CAT_DEBRIS`, group `-1`), `DEBRIS_FILTER` (cat `CAT_DEBRIS`, mask `CAT_CAR\|CAT_TRACK\|CAT_DEBRIS`), `TRACK_FILTER` (cat `CAT_TRACK`, mask `CAT_CAR\|CAT_DEBRIS`). Group `-1` disables car self-collision. Debris (broken segments, axles) use `DEBRIS_PENDING_FILTER` initially, then switch to `DEBRIS_FILTER` when clear of car.

## Population
- POPULATION_SIZE = 32.
- Gen 0: random.
- Next gens — 4-tier selection:
  - `[0]` — clone of top-1 (elitism)
  - `[1..3]` — fresh random cars
  - `[4..11]` — top-4 × 4 most-unique (from top-20 of mass, uniqueness vs elite via `computeUniquenessIndex`), 2 offspring per pair → 8 cars. Unique cars highlighted blue in results table.
  - `[12..19]` — top-4 × random mass (from remaining 24), 2 offspring per pair → 8 cars
  - `[20..31]` — remaining 24 mass cars → 12 pairs × 1 offspring = 12 hybrids. Every car in the mass produces at least one offspring.

## Rendering
- Canvas, scale = 32.
- Camera: X instant, Y smooth lerp with `CAMERA_Y_OFFSET = 2`.

## Background Mode
- All physics and evolution run in `js/physics_worker.js` (DedicatedWorker). Worker timers are never throttled by the browser, so the simulation runs at real speed even when the tab is hidden — the old dual-loop/Page-Visibility hack is gone.
- Main thread: `requestAnimationFrame` loop posts `{type:'sync'}` each frame; worker replies with a full state snapshot (chassis/wheel/axle transforms, broken-segment flags, world-space polygons for debris and sparks, score/time/stats, flag position). When hidden, rAF stops → no snapshots → zero overhead, physics keeps running.
- Snapshots carry world-space vertex arrays (flat `Float32Array` [x0,y0,…]) computed in the worker via `body.getWorldPoint()`; static geometry (chassis triangles, mount boxes, wheel radii/colors) is re-derived on the main thread from the chromosome via `CarBuilder.getCarGeometry()`.
- Car/generation transitions happen entirely in the worker (`carStarted`/`carFinished`/`generationDone` events); camera snaps on `carStarted`.
- Note: use `floor` + remainder accumulator for step counting — `round(elapsed/TIME_STEP)` at a 4ms tick silently drops the fractional part and can stall the simulation forever.

## Git
- NEVER commit or push without explicit user permission.
