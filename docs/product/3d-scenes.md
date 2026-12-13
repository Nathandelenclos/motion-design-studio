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
