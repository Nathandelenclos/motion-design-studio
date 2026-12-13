# 3D scenes

Put each scene in the video's `scenes/` folder and list its ID in `script.json`. The generated
`videos/example/scenes/product-shot.tsx` shows how to draw a speaker with `ThreeCanvas` from
`@remotion/three`. Pass the composition's width and height from `useVideoConfig()`.

The `useProductShot()` hook from `motion-design-studio/runtime` returns the camera, studio
lights, material and background. The camera pulls back for portrait compositions to keep the
product in frame. It uses `motion.entrance` for the camera move's duration and
the optional `motion.camera` cubic Bézier for its easing. The easing defaults to `motion.linear`.
The light and material use the optional `color.light` and `color.accent` tokens, with
`color.text` as their default. The canvas uses `color.background`.

Drive scene motion with Remotion's scene-local `useCurrentFrame()`. Draw a frame from its
number and inputs alone so seeking and parallel renders produce the same scene state. Use
Remotion's seeded `random()` for variation. Never use React Three Fiber's `useFrame()`,
`state.clock`, or any wall-clock timer to animate a scene. Pass `usePixelDensity()` to
`ThreeCanvas` as `dpr` so its backing buffer matches the preview pixel density or render scale.

On a headless runner without GPU access, set `chromiumOptions: { gl: "swangle" }` in the Remotion
renderer. This uses
[SwiftShader through ANGLE](https://www.remotion.dev/docs/chromium-flags#--gl). Compare captured
pixels with the same Chromium build and GL backend when checking preview and render parity.

## Bake a physics simulation

Create `videos/<video-slug>/physics/main.json` with the simulation settings:

```json
{
  "source": "bodies.mjs",
  "dependencies": [],
  "inputs": { "height": 2 },
  "seed": 42,
  "fps": 30,
  "stepsPerFrame": 2,
  "frameCount": 121
}
```

In `bodies.mjs`, default-export a function that creates the world in a stable body order:

```js
export default ({ inputs, random }) => ({
  gravity: [0, -9.81, 0],
  bodies: [
    { type: "fixed", position: [0, -1, 0], collider: { type: "box", halfExtents: [10, 0.5, 10] } },
    { type: "dynamic", position: [random(), inputs.height, 0], collider: { type: "sphere", radius: 0.25 } },
  ],
});
```

Use the seeded `random` callback, arithmetic, integer operations and `Math.sqrt` for portable bakes.
Keep all relative `.mjs` imports in the physics directory and list them in `dependencies`.
The CLI executes a snapshot of the declared modules in Node. Pass data through `inputs` and use
the video's FPS and total frame count. Top-level `.json` files in `physics/` are reserved for
simulation manifests. The CLI normalizes CRLF to LF in declared modules before hashing and baking.

Run `motion-design-studio bake <video-slug> --json` from the project root and commit the resulting
`physics/main.mdsb`. Use `--simulation <slug>` for another manifest and bake. The CLI asks for
confirmation before replacing an existing bake in an interactive terminal. For an unattended
replacement, supply `--expected-revision` with the current bake file's SHA-256.

Studio and render validate the bakes declared by the video's manifests and copy the validated
bytes into each bundle. Physics errors use exit code `1` in the CLI and HTTP status `422` in Studio.

| Code | Meaning |
| --- | --- |
| `missing-bake` | The declared simulation has no bake. |
| `invalid-bake` | The physics manifest, source or bake format is invalid. |
| `oversized-bake` | The bake exceeds 16 MiB. |
| `stale-bake` | The fingerprint or video timing changed. Check the manifest and run `bake` again. |

In a Remotion scene, call `usePhysicsBake("main")` and pass the result to
`useBakedTransform(bake, bodyIndex)`. It reads the position and quaternion at the current integer
frame within the scene. Frame zero contains the initial transforms, and body indices follow the
returned `bodies` array. The preview reloads after you replace the bake.
