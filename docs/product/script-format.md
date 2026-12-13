# Script format

Each video has a `videos/<video-slug>/script.json` file. Its `scenes` array sets playback order. The `$schema` path points to the JSON Schema that `init` generates for editor validation.

```json
{
  "$schema": "../../.schemas/script.json",
  "scenes": [
    {
      "id": "intro",
      "narration": "Meet your next motion project.",
      "intent": "Introduce the project.",
      "targetDurationSeconds": 3.5,
      "visualNotes": "Fade in the title against the theme background."
    }
  ]
}
```

| Scene field | Meaning |
| --- | --- |
| `id` | Scene identifier, using lowercase ASCII letters, digits or hyphens. The example uses `intro` for `scenes/intro.tsx`. |
| `narration` | Text to read aloud. Use an empty string for a scene without narration. |
| `intent` | What the scene should convey. |
| `targetDurationSeconds` | Positive duration in seconds. Use fractional seconds for finer timing. |
| `visualNotes` | Direction for the animation. |

From the project root, run `motion-design-studio script example` to validate the example video. Use `--json` to read the validated script. A failed scene check reports the scene's one-based position and the invalid field when available. The command reads up to 1 MiB of UTF-8 JSON.

Before a narration clip exists, the scene lasts `targetDurationSeconds`. Once the clip is available, pass its actual duration in seconds to `sceneDurationSeconds(scene, narrationClipDurationSeconds)`. The clip can make the scene longer or shorter than the target. The target stays in the script for use before a clip is available.
