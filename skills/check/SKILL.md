---
name: check
description: Check a motion-design-studio video and inspect its contact sheet before delivering it.
---

# Check a video

From the initialized project directory, identify the video slug and run:

```sh
npm exec --offline -- motion-design-studio check "$video_slug" --json
```

The command runs scene code. Use it on projects the user trusts. The first run
may download a browser. The check incurs no paid provider charges.

If the command fails, use its diagnostic to fix the scene or script and run
the check again. On success, open the PNG at `contactSheet` and inspect each
scene before declaring the video complete. Open a scene's midpoint PNG from
`stills` when you need more detail. Report the contact-sheet path and any
remaining issues. `loudnessLufs` gives integrated loudness and `truePeakDbtp`
gives true peak. Each is null when that measurement has no finite value.
