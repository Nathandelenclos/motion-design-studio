---
name: sound-effects
description: Place a local sound effect on a video frame or generate an effect with an approved cost ceiling.
---

# Sound effects

Put audio you can use under `library/sfx/`. Place it with the catalog command:

```sh
revision=$(node -e 'const fs = require("node:fs"); const crypto = require("node:crypto"); process.stdout.write(crypto.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"));' videos/example/video.json)
motion-design-studio sfx --input-json "{\"videoSlug\":\"example\",\"expectedRevision\":\"$revision\",\"placement\":{\"path\":\"library/sfx/click.wav\",\"sceneId\":\"intro\",\"cue\":\"card-settles\",\"durationInFrames\":15}}" --json
```

`sfx` adds a placement to the optional `soundEffects` array in `video.json`. For the example, declare `"cues": {"card-settles": 12}` on the `intro` scene in `script.json`. The scene can use that value for animation and the audio placement resolves the same cue. Use `frame` instead of `cue` for direct placement. Frames start at zero and count from the scene start when `sceneId` is present, or from the video start otherwise. The render and Studio timeline share the resolved frames.

Use the SHA-256 of the `video.json` version you read as `expectedRevision`. An interactive terminal can confirm the write when this field is omitted.

To generate an effect with ElevenLabs, obtain an estimate first:

```sh
motion-design-studio sfx-generate "Soft mechanical click" --duration 1 --estimate-only --json
```

Ask for approval before generating. Set `--max-cost` to the approved USD micros and respect the project budget and spending grant.

```sh
motion-design-studio sfx-generate "Soft mechanical click" --duration 1 --max-cost 60000 --json
```

Use the returned local `result.path` and convert `result.durationSeconds` into frames at the video's FPS, rounding up. The estimate reserves the provider's maximum clip duration. A matching request reuses the cached effect. If billing is uncertain, reconcile the call before retrying. When a billed clip is missing, check costs and request a different `--take` with a new approved ceiling.
