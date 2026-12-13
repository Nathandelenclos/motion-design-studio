---
name: write-script
description: Write or revise a motion-design-studio video script from a brief, with narration, intent, timing and visual notes for each scene.
---

# Write a script

Start in the project root with the package installed and identify the video slug. Read `videos/<video-slug>/brief.md` and use the catalog to read the current script.

```sh
npm exec --offline -- motion-design-studio script "$video_slug" --with-revision --json
```

If the request and brief leave audience, target length or tone unspecified, ask for the missing details before drafting. Break the story into scenes with distinct jobs. Give each scene a unique lowercase ID and keep existing IDs when revising. Write spoken text in `narration`, state the scene's job in `intent`, describe what the viewer sees in `visualNotes`, and give it a positive `targetDurationSeconds`. Use an empty narration string for a silent scene. Check that the target durations add up to the requested length.

Draft against the returned `contents` when revising. Use the revision from that read as `expectedRevision`. Show the intended replacement and its revision to the user for approval before submitting it. For a `not-found` result, omit `expectedRevision`. The command creates the video directory for a new slug under `videos/`.

Prepare the request JSON in a scratch file outside the project. Use the existing script schema link or the example link for a new file. Replace the example revision with the one from the read.

```json
{
  "videoSlug": "example",
  "expectedRevision": "78287f53d1ad2990e00a501f3d9c1b7ad70ce74f7ac3e293cec60ea18bc0af60",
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
npm exec --offline -- motion-design-studio script-write --input-json - --json < "$request"
```

If a lock blocks the write, follow the command's cleanup instructions before retrying. On a revision conflict or confirmation error, read the document again. Reapply the intended changes to the new contents and get approval for the new revision before submitting a replacement. Report the scene count and total target duration after the command succeeds.

Writing the script costs nothing. Ask before any separate step that generates paid narration.
