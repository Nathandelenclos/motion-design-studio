---
name: write-script
description: Write or revise a motion-design-studio video script from a brief, with narration, intent, timing and visual notes for each scene.
---

# Write a script

Start in the project root and identify the video slug. Read `videos/<video-slug>/brief.md` and inspect the existing script when revising a video.

```sh
motion-design-studio script "$video_slug" --json
```

If the request and brief leave audience, target length or tone unspecified, ask for the missing details before drafting. Break the story into scenes with distinct jobs. Give each scene a unique lowercase ID and keep existing IDs when revising. Write spoken text in `narration`, state the scene's job in `intent`, describe what the viewer sees in `visualNotes`, and give it a positive `targetDurationSeconds`. Use an empty narration string for a silent scene. Check that the target durations add up to the requested length.

Prepare the request JSON in a scratch file outside the project. Use the existing script schema link.

```json
{
  "videoSlug": "example",
  "data": {
    "$schema": "../../.schemas/script.json",
    "scenes": [
      {
        "id": "intro",
        "narration": "Meet your new editing workspace.",
        "intent": "Introduce the product.",
        "targetDurationSeconds": 3,
        "visualNotes": "Show the workspace name against the theme background."
      }
    ]
  }
}
```

```sh
motion-design-studio script-write --input-json - --json < "$request"
```

If the command returns `confirmation-required`, show the intended replacement and current revision to the user. After approval, set `expectedRevision` at the top level of the request and submit it again. On a conflict, reload the script and get approval for the refreshed change before retrying. Report the scene count and total target duration after the command succeeds.

Writing the script costs nothing. Ask before any separate step that generates paid narration.
