---
name: create-video
description: Turn a creative brief into a rendered motion-design-studio video using a theme, script and scenes.
---

# Create a video

Start in an initialized project with its dependencies installed. Identify the
video slug, intended audience, target duration and output format. For a first
run, use the brief and video settings under `videos/example/`.

1. Use [create-theme](../create-theme/SKILL.md) to choose or update the theme from the brief.
2. Use [write-script](../write-script/SKILL.md) to turn the brief into timed scenes.
3. Use [storyboard](../storyboard/SKILL.md) to author placeholders for new scenes, preserving existing
   scenes. Review those scenes against the brief and refine their visuals.
4. Validate the script before rendering.

```sh
npm exec --offline -- motion-design-studio script "$video_slug" --json
```

5. If the brief requires narration, follow [voice](../voice/SKILL.md) to obtain
   an estimate and ask the user before generating the clips.
6. If the scenes use a physics simulation, follow [bake](../bake/SKILL.md) to prepare its transforms.
7. Follow [check](../check/SKILL.md). Open the contact sheet and inspect every
   scene. Fix any issues and repeat the check before delivery.
8. Follow [render](../render/SKILL.md) and return the output path and duration.

Theme, script, storyboard, checking and rendering are free of provider charges. For any
paid asset, wait for the user to approve the provider, asset and cost ceiling.
