# ADR-0010: Bake physics with Rapier's deterministic build and replay it by frame

Date: 2026-12-13

## Status

Accepted (Nathan Delenclos, autonomous V1 session delegated to the coordinator agent, 2026-12-13)

## Context and problem

Remotion renders a video in several browser tabs. Its documentation says that "tabs don't share state" and that a component "should not rely on frames being rendered in order" ([flickering](https://www.remotion.dev/docs/flickering)). A scene must draw a frame from the frame number alone.

Physics does not fit that rule by itself. The position of a falling box at frame 120 depends on the 119 frames before it, and a difference in the last bit of one number grows into a different pile a few seconds later. MDS-36 must give 3D scenes bodies, gravity and collisions, and its acceptance test compares a frame hash between a render with one tab and a render with several.

Observed state:

- [ADR-0001](0001-build-on-node-typescript-and-remotion-in-one-npm-package.md) names `@dimforge/rapier3d-deterministic`, "run only by a bake step; scenes replay baked transforms". It gives no evidence and asks for none.
- [ADR-0003](0003-store-projects-as-json-data-and-tsx-scenes.md) reserves `videos/<video-slug>/physics/` for baked simulations and commits it.
- The [glossary](../product/glossary.md) defines Bake as "running a physics simulation once and storing its transforms per frame".
- [ADR-0006](0006-host-the-studio-in-a-custom-spa-with-a-preview-compiled-by-rspack.md) compiles the preview and the render with one Rspack configuration. The preview runs in the user's browser, the render in Remotion's Chrome Headless Shell.
- No physics code exists.

This ADR answers one question: how a scene gets the physics state of an arbitrary frame. The answer has two parts, where that state comes from and which engine computes it.

Out of scope: the helper API and the bake command (MDS-36), the detailed bake file schema, joints, soft bodies, 2D physics, and motion that is already a function of the frame (springs, particles without collisions), which needs no engine.

## Decision criteria

The plan fixed this grid before the spike. This ADR sets the order:

1. Frame identity. The state of a frame is the same in the preview and in the render, with one tab or several, in any frame order. It must hold by construction or by a documented guarantee, not because one scene happened to match.
2. Reproducible result. The same inputs give the same bytes on another operating system, processor or JavaScript engine, so that CI can check a committed result and two contributors do not produce different files.
3. Cost. Time to get the state of one frame in the preview and in the render, and time to recompute after an edit, against the vision's feedback rule (a response within 100 ms, a progress state beyond 400 ms).
4. Weight added to the scene bundle, to the user's install and to the project repository.
5. API fit and maintenance: rigid bodies and colliders now, joints later, TypeScript types, a release in the last 12 months.
6. License compatible with Apache-2.0, and supply chain: no install script, no transitive dependency, npm provenance.

## Considered options

### Evidence from the spike

Throwaway code in a directory outside the repository, not kept. Machine: Apple M4, macOS 27.2.1. Packages: `@dimforge/rapier3d-deterministic-compat` and `@dimforge/rapier3d-compat` 0.21.0, `cannon-es` 0.20.0, `ammojs3` 0.0.11 (WebAssembly build), `remotion`, `@remotion/bundler` and `@remotion/renderer` 4.0.549 (Rspack 2.3.0, Chrome Headless Shell 158.0.8127.2), React 19.3.1.

Scene: 60 boxes of 0.5 m dropped on a fixed ground, positions and rotations drawn from a seeded generator (mulberry32, seed 42) that uses only integer operations, the four arithmetic operations and `Math.sqrt`. 30 s at 30 fps, two steps per frame, so 1,800 steps of 1/60 s. A second run uses 500 boxes. Each engine writes position and rotation of every body for frames 0 to 900 into a `Float32Array`, hashed with SHA-256. Our own integrator handles spheres only, without rotation or friction.

```sh
node run.mjs all                 # every engine, hash of all frames and of frame 120
bun run.mjs all                  # the same under JavaScriptCore
docker run --rm -v $PWD:/s -w /s node:22-alpine node run.mjs all                          # Linux arm64
docker run --rm --platform linux/amd64 -v $PWD:/s -w /s node:22-alpine node run.mjs all   # Linux amd64, emulated
node run.mjs rapier-deterministic 900 60 450   # takeSnapshot() at frame 450, free, restoreSnapshot(), continue
node render.mjs                  # bundle({ rspack: true }), renderStill({ frame: 120 }) twice,
                                 # renderFrames({ frameRange: [0, 239], concurrency: 1 }) then 8, PNG, 640x360
```

Environments: Node 25.8.0 (V8 14.1) on macOS arm64, Bun 1.3.11 (JavaScriptCore) on macOS arm64, Node 22.23.5 (V8 12.4) in an Alpine Linux arm64 container, and the same image for amd64 under emulation on the same machine.

| Engine | Same bytes in two processes | Same bytes in the four environments | 900 frames, 60 bodies | 900 frames, 500 bodies |
| --- | --- | --- | --- | --- |
| Rapier, deterministic build | Yes | Yes, 60 and 500 bodies | 102 ms | 693 ms |
| Rapier, default build | Yes | Yes, 60 and 500 bodies, and the same bytes as the deterministic build | 101 ms | 674 ms |
| cannon-es | Yes | Yes, 60 bodies. 500 bodies not run outside macOS | 1,285 ms | 16,227 ms |
| Ammo.js | Yes | Yes, 60 and 500 bodies | 68 ms | 1,275 ms |
| Our own integrator | Yes | Yes, 60 bodies. 500 bodies not run outside macOS | 24 ms | 420 ms |

Times are medians of five fresh Node processes on macOS, except cannon-es (median of three for 60 bodies, one run for 500). The deterministic Rapier build loads in 74 ms. A cold process that bakes 60 bodies takes 0.54 to 0.60 s in total.

The scene does not separate the engines on determinism: all five gave the same bytes everywhere. A second test shows where differences come from. It hashes 200,000 results of ten `Math` functions in the same four environments:

| Function | Result |
| --- | --- |
| `sqrt` | Same in the four environments |
| `sin`, `cos`, `tan`, `exp`, `log`, `atan2`, `cbrt`, `sinh` | Differ between Node and Bun on the same Mac |
| `tan`, `log`, `pow`, `atan2` | Differ between Node 25 on macOS and Node 22 on Linux arm64 |
| `sin`, `cos`, `tan`, `exp`, `pow`, `atan2`, `sinh` | Differ between Linux arm64 and emulated Linux amd64 |

The cause (engine, version or system library) was not investigated. The consequence is that JavaScript code that prepares or runs a simulation is reproducible only if it avoids these functions. Rapier's documentation says the same about initial conditions ([determinism](https://rapier.rs/docs/user_guides/javascript/determinism)).

Remotion prototype. Three compositions draw the same 60 boxes with a CSS `matrix3d` built from each rotation by arithmetic. Baked reads a file written by the Node run. Live simulates in the scene with one world per tab, steps forward, and restarts from frame 0 when asked for an earlier frame. Live with checkpoints keeps a snapshot every 100 frames and restores the nearest one.

| Measure | Baked | Live | Live with checkpoints |
| --- | --- | --- | --- |
| Frame 120 rendered twice with `renderStill()` | Identical PNG | Identical PNG | Identical PNG |
| Frames 0 to 239, one tab against eight tabs | 0 of 240 differ | 0 of 240 differ | 0 of 240 differ |
| Frames 0 to 239 against Baked | Reference | 0 of 240 differ | 0 of 240 differ |
| 240 frames with eight tabs, one run | 2.06 s | 2.88 s | 2.66 s |
| One still, browser already open, median of three | 172 ms | 238 ms at frame 120, 256 ms at frame 899 | 238 ms and 256 ms |

Frame 120 has one SHA-256 (`343bcccf4ea59b2a…`) across the twelve PNG files: two stills and two sequences for each composition. With eight tabs the frames completed out of order. With one tab the 240 frames took 13.3 s for each composition. The engine adds 4.38 MB of JavaScript to the scene bundle (1.66 MB gzipped) with the compat build.

Snapshots, one run each: 155 KB for 60 bodies and 1.8 MB for 500, taken in 2.3 and 3.4 ms, restored in 5.5 and 7.2 ms. A run that restores a snapshot at frame 450 ends with the same bytes as an uninterrupted run.

Bake size for 901 frames: 1.51 MB as 32-bit floats for 60 bodies (137 KB gzipped) and 12.6 MB for 500 (2.0 MB gzipped). As a JSON array of numbers: 7.5 MB (366 KB gzipped) and 62 MB (28 MB gzipped). Every number Rapier returned equals its 32-bit rounding, so 32-bit storage loses nothing.

Not measured: Windows, a physical x86-64 processor, Firefox and Safari, joints, kinematic bodies, continuous collision detection, bodies added or removed during a simulation, scenes above 500 bodies, fractional frames, and the preview iframe of ADR-0006, which does not exist yet.

### Where the state of a frame comes from

#### Option A: bake to a file, replay it

A bake step simulates once and writes the transforms of every frame. A scene reads the slice of its frame.

- Frame identity: by construction. The preview and every render tab read the same file, so the result does not depend on the engine, the browser or the code that prepared the simulation.
- Reproducible result: depends on the engine and on the inputs (second grid).
- Cost: reading a frame is an array lookup. A bake costs 102 ms for 60 bodies and 693 ms for 500, plus process start when the CLI runs it.
- Weight: no physics engine in the scene bundle. One committed file per simulation, 137 KB gzipped for 60 bodies over 30 s.
- Risks: a bake can be stale after an edit. Everything the simulation depends on must be known before the render. The simulation must be described in a module that runs in Node, without React.

#### Option B: simulate in the scene, from frame 0

A hook keeps one world per tab, steps it forward, and restarts from frame 0 when a frame before the current one is requested.

- Frame identity: by Rapier's guarantee, and only if the code that creates the bodies avoids the `Math` functions above. The preview can run in Safari or Firefox while the render runs in Chrome, so a scene written with `Math.sin` can differ between the two without any error. The guarantee covers "the same version of Rapier", so an upgrade of our package changes the motion of existing videos.
- Reproducible result: no file to reproduce.
- Cost: each tab simulates once. Measured on 60 bodies: 66 to 84 ms more per still, 0.8 s more for 240 frames on eight tabs. Seeking backward in the preview restarts the simulation, up to 102 ms for 60 bodies and 693 ms for 500, above the 400 ms rule.
- Weight: 4.38 MB more in the scene bundle, and WebAssembly loading behind `delayRender()` in every tab. No file in the repository.
- Risks: none of the staleness risk of option A. Chunked or distributed renders restart from frame 0 in every chunk.

#### Option C: simulate in the scene, with checkpoints

Option B, with a snapshot every N frames so that a backward seek restores the nearest one.

- Frame identity, reproducible result and weight: as option B.
- Cost: a backward seek costs a restore (5.5 to 7.2 ms) and at most N frames of simulation. Memory per tab for a checkpoint every 100 frames over 30 s: nine snapshots, 1.4 MB for 60 bodies and 16 MB for 500.
- Risks: as option B. Checkpoints stored in a file would be a bake in a format tied to the engine. Whether a snapshot can be read by another Rapier version is not documented in what we read.

### Which engine computes the state

| | Rapier, deterministic build | Rapier, default build | cannon-es | Ammo.js | Our own integrator |
| --- | --- | --- | --- | --- | --- |
| Documented cross-platform determinism | Yes: "a guarantee of a cross-platform deterministic execution" (package README) | No: "does not guarantee cross-platform determinism", locally deterministic | None found | None found | Ours to prove. Holds while the code uses arithmetic and `Math.sqrt` only |
| Measured (tables above) | Same bytes everywhere | Same bytes everywhere | Same bytes on 60 bodies | Same bytes everywhere | Same bytes on 60 bodies |
| 900 frames, 60 and 500 bodies | 102 ms, 693 ms | 101 ms, 674 ms | 1,285 ms, 16,227 ms | 68 ms, 1,275 ms | 24 ms, 420 ms, spheres only |
| Weight | 3.1 MB WebAssembly (1.18 MB gzipped). Package: 5.0 MB unpacked, 15.1 MB for the compat variant | About the same | 346 KB of JavaScript (75 KB gzipped) | 1.16 MB WebAssembly and 636 KB of glue | None |
| API | Rigid bodies, colliders, joints, snapshots, TypeScript types | Same | Rigid bodies, constraints, TypeScript types | Bullet's C++ API through generated bindings, objects freed by hand | Whatever we write. Box stacking with friction means writing a contact solver. Effort unknown |
| Maintenance | 0.21.0 published on 2026-09-25. [dimforge/rapier.js](https://github.com/dimforge/rapier.js) is archived. The bindings moved to [dimforge/rapier](https://github.com/dimforge/rapier/tree/master/typescript), last push 2026-11-01 | Same | Last release 2022-08-12, last commit 2024-01-06 | Upstream repository active (2026-09-22), no release. npm packages last published in 2022 (`ammo.js`) and 2023 (`ammojs3`) | Ours |
| License and supply chain | Apache-2.0, no dependency, no install script, npm provenance attestation | Same | MIT, no dependency, no attestation | zlib, no dependency, no attestation | None |

The Rapier documentation site says that the JavaScript version "is fully cross-platform deterministic" without naming a build, while the package README limits the guarantee to the deterministic build. We follow the README, the stricter of the two.

## Decision

Option A with Rapier's deterministic build: a bake step computes the simulation with `@dimforge/rapier3d-deterministic`, and scenes replay the baked transforms by frame.

- Criterion 1 decides the first part. Only option A holds by construction. Options B and C also matched on the spike, but they rest on a guarantee limited to one Rapier version and on every scene author avoiding functions that differ between browsers, which no test of ours can enforce in user code.
- Criterion 2 decides the engine. With option A the engine no longer affects frame identity, so it is chosen for reproducible bakes. The deterministic build is the only candidate that documents them. Its measured cost against the default build is 3 % (693 ms against 674 ms).
- Criterion 3 removes cannon-es, 12 times slower on 60 bodies. Criterion 5 removes Ammo.js (no maintained npm release, manual memory management) and our own integrator (a solver to write and maintain). Criterion 6 favours Rapier, the only candidate with provenance.
- Criterion 4 is the price of option A: a committed file per simulation.

This confirms the "Physics" row of ADR-0001 and the `physics/` folder of ADR-0003, and supersedes neither. It corrects one statement of ADR-0001: the deterministic build was not measurably slower than the default build on this scene.

How it works:

- **The simulation uses a fixed timestep** of `1 / (fps × steps per frame)`. Frame 0 is the initial state and frame `f` is the state after `f × steps per frame` steps.
- **Randomness is seeded.** The code that creates bodies gets a seeded generator. It does not call `Math.random()` or read the clock.
- **The bake step runs in Node**, in the CLI process, behind a command of the catalog. It writes the position and rotation of every body for every frame under `videos/<video-slug>/physics/`, with the replay fingerprint and bake key.
- **Replay validity and bake generation use separate keys.** The replay fingerprint covers the source of the simulation module and of its declared dependencies, its declared inputs, the seed, the frame rate, the substeps and the frame count. It is computed from file contents and data, without executing project code. The bake key also includes the exact Rapier build and version. A Rapier upgrade alone leaves a committed bake replayable. Preview reports a missing, invalid or stale bake and render fails preflight with the same reason. Only an explicit bake command regenerates it.
- **The bake command guards writes.** The command declares `runs-code` and `write-project-files`; prepare identifies overwrite targets without executing project code. Recheck the confirmed revision or `expectedRevision` at the write and replace the file atomically.
- **A scene replays.** Preview and render stage the same validated, immutable bake bytes as local assets in their bundle output. A change to a bake file stages the new bytes into the preview bundle output before the frame reloads. The preview loads the asset from its own capability-scoped origin under the existing CSP. Each render job pins the bake it validated. Load and decode once before drawing frames, then index by frame number. MDS-36 tests this path in the preview iframe and in render workers. V1 supports integer frames only. Interpolation is deferred.

## Consequences

### Positive

- The preview and the render read the same numbers. The acceptance test of MDS-36 does not depend on the engine.
- Scenes carry no physics WebAssembly. They load the staged bake before drawing frames, so each frame can read its transforms by index.
- A video keeps its motion when Rapier changes, and still renders if Rapier's deterministic build stops being published.
- CI can bake a fixture on Linux and compare its hash with the committed one.

### Negative

- Each bake is a committed binary file: 137 KB gzipped for 60 bodies over 30 s, 2.0 MB for 500. Every new bake adds a blob to the history. As JSON it would be 2.7 to 14 times larger once compressed.
- An edit to a simulation needs a bake before the preview shows it: 102 ms for 60 bodies, 693 ms for 500, above the 400 ms rule for large scenes, so the studio must show progress.
- A simulation cannot react to a value known only at render time. Such a value must be an input of the bake.
- The simulation is described in a module that runs in Node. Bodies cannot be declared as JSX inside a scene and simulated on the fly.
- The package gains a dependency of 5.0 MB unpacked, or 15.1 MB for the compat variant used by the spike. Both variants contain the same WebAssembly bytes.
- Reproducible bakes hold for one Rapier version and for body-creation code that avoids `Math` functions other than `sqrt`. A project that breaks this still renders correctly but gets different bakes on different machines.
- The evidence covers one scene type on one machine. The items listed as not measured remain open.

### Follow-up

- MDS-36 designs the helpers, the bake command and the detailed file schema. V1 uses a versioned header, stable body order and little-endian Float32 transforms. Cap each bake at 16 MiB, including its header. Validate version, counts and exact payload length against that cap before allocating. Reject oversized or malformed files with a named error.
- MDS-36 chooses between the plain and compat package by testing the packed CLI under Node 26. Pin the selected npm package and its integrity in the lockfile. Verify the signed attestation against the npm package name and tarball digest, the expected `dimforge/rapier` commit and release tag, and the GitHub Actions workflow and issuer. Reject a mismatch.
- MDS-36 records the full SHA-256 of frame 120 and verifies that it matches between a render with one tab and a render with several. CI also compares a fixture bake with its committed hash.
- MDS-36 documents that a body-creation module must use the seeded generator and avoid `Math` functions other than `sqrt`, or provides deterministic replacements.
- The maintainer, when accepting this ADR, points the "Settled" line of the vision to it.

## Links

- [Remotion, flickering and parallel rendering](https://www.remotion.dev/docs/flickering)
- [Rapier, determinism in JavaScript](https://rapier.rs/docs/user_guides/javascript/determinism)
- [Rapier npm builds, package README](https://www.npmjs.com/package/@dimforge/rapier3d-deterministic)
- [cannon-es](https://github.com/pmndrs/cannon-es)
- [ammo.js](https://github.com/kripken/ammo.js)
- [ADR-0001, stack](0001-build-on-node-typescript-and-remotion-in-one-npm-package.md)
- [ADR-0003, project files](0003-store-projects-as-json-data-and-tsx-scenes.md)
- [ADR-0006, studio preview](0006-host-the-studio-in-a-custom-spa-with-a-preview-compiled-by-rspack.md)
- [Glossary, Bake](../product/glossary.md)
