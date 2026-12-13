---
name: create-video
description: Turn a creative brief into a rendered motion-design-studio video using a theme, script and scenes.
---

# Create a video

Start in an initialized project with its dependencies installed. Identify the
video slug, intended audience, target duration and output format. For a first
run, use the brief and video settings under `videos/example/`.

1. Use `create-theme` to choose or update the theme from the brief.
2. Use `write-script` to turn the brief into timed scenes.
3. Use `storyboard` to author placeholders for new scenes, preserving existing
   scenes. Review those scenes against the brief and refine their visuals.
4. Validate the script before rendering.

```sh
npm exec --offline -- motion-design-studio script "$video_slug" --json
```

5. Follow the `render` skill and return the output path and duration.

These steps have no paid provider calls. If the brief requires paid assets,
ask the user before any generation and wait for approval of the provider,
asset and cost ceiling. Use the relevant catalog workflow when available.
