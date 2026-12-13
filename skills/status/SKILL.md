---
name: status
description: Inspect which steps of a motion-design-studio video need work without generating assets or spending money.
---

# Inspect video status

From the project directory, run the catalog command for the video slug.

```sh
npm exec --offline -- motion-design-studio status "$video_slug" --json
```

In MCP, call `status` with `videoSlug`. Each step reports its state, reason and
any suggested command as an argument list. Voice, captions and timing are
reported per scene. Scene source presence does not verify its appearance.
Clearing a scene's narration makes it silent and leaves earlier clips on disk.

Use the voice skill to get approval before generating a narration clip.
Exports created with older versions need one render to record their
inputs. Keep `videos/<video-slug>/render-receipts/` in version control to
preserve the fingerprints. A clone still needs the matching export files
to report the render as fresh. A receipt also fingerprints the project files
that the bundler imported for the export.
