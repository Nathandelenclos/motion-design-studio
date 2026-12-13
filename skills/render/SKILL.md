---
name: render
description: Render a motion-design-studio video to MP4 or GIF and report the output path and duration.
---

# Render a video

From the project root with the package installed, identify the video slug and
confirm the desired output format. The video's `video.json` sets the dimensions,
frame rate, and codec. Use `h264` for MP4 or `gif` for short loops.

The renderer executes the project's scene code and writes the video under
`videos/<video-slug>/out/`. Render projects and scenes the user trusts. The
first render may download a browser. Rendering itself has no paid provider
step. Ask the user before requesting any separate paid asset generation.

```sh
npm exec --offline -- motion-design-studio render "$video_slug" --json
```

Report the returned `path` and `durationSeconds`. If the render fails, report
the diagnostic and the relevant scene or setting when the command identifies
one. For Remotion rendering and troubleshooting, follow
[Remotion Render](../remotion-render/SKILL.md) when the skill is installed.
