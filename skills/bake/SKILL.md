---
name: bake
description: Bake deterministic 3D physics for a motion-design-studio video and refresh stale physics before preview or render.
---

# Bake 3D physics

From the initialized project root, find the simulation under
`videos/<video-slug>/physics/`. The default manifest is `main.json`. It names a
local `.mjs` module, its declared imports, its inputs, its seed and its timing.
The module runs in Node, so confirm that the user trusts it before baking.
Keep relative imports in the physics directory and list them in `dependencies`.
Use the supplied `random` callback for seedable motion. Set `fps` and
`frameCount` to the video's frame rate and total frame count.

```sh
npm exec --offline -- motion-design-studio bake "$video_slug" --simulation "$simulation" --json
```

Use `main` for the default simulation. For an existing bake, inspect the
current `.mdsb` file and obtain the user's approval before replacing it. Pass
its SHA-256 as `--expected-revision` for an unattended invocation. A revision
conflict requires inspecting the new file before retrying.

Report the returned `path` and keep the `.mdsb` file with the project. In a
scene, use `usePhysicsBake(simulation)` and `useBakedTransform(bake, bodyIndex)`
from `motion-design-studio/runtime`. Studio preview and render load the baked
transforms. If either reports a stale bake, check the source and video timing,
update the manifest if needed, and run `bake` again.
