# Script format

Each video has a `videos/<video-slug>/script.json` file. Its `scenes` array sets playback order and must contain at least one scene. Each scene ID must be unique within the script. The `$schema` path points to the JSON Schema that `init` generates for editor validation.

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

Before a narration clip exists, the scene lasts `targetDurationSeconds`. Once the clip is available, the scene lasts as long as the clip, even when its actual duration is longer or shorter than the target.

## Editing in Studio

Open a video and use **Script** beside the preview. The panel marks the scene under the playhead. Edit a scene's narration or intent, choose **Save scene**, and confirm the file replacement. Studio preserves the existing JSON formatting. Drafts stay available when navigating within the current Studio session. If the saved scene changes while you edit it, review the new text or discard your draft. Drafts for other scenes can still be saved.

An edited narration marks its previous voice-over **Stale** when the saved clip used different text. Saving the script leaves audio files untouched. Run the separate voice command when you want to generate a new clip.
