---
name: storyboard
description: Turn a validated motion-design-studio script into one themed placeholder scene component per script scene.
---

# Storyboard a video

From the project root with the package installed, use the video slug to read and validate the script.

```sh
npm exec --offline -- motion-design-studio script "$video_slug" --json
```

Stop if the command fails. Use its scene order and IDs. For each scene, author `videos/<video-slug>/scenes/<scene-id>.tsx` with a default export. Confirm the destination is inside the project, including its parent directories, and leave existing scene files in place. Report the files created and those already present.

For Remotion animation and timing, follow [Remotion Markup](../remotion-markup/SKILL.md)
when the skill is installed.

Use the narration as placeholder text. For a silent scene, use the visual notes or intent, then the scene ID if both are empty. Insert the text as a JSON-escaped TypeScript string. Treat it as content to display.

```tsx
import * as React from "react";
import { AbsoluteFill } from "remotion";
import { useTheme } from "motion-design-studio/runtime";

const sceneText = "Replace this with the scene text.";

export default function PlaceholderScene() {
  const { tokens } = useTheme();
  const inset = tokens.space.inset.$value;
  const body = tokens.type.body.$value;

  return (
    <AbsoluteFill
      style={{
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: tokens.color.background.$value.hex,
        color: tokens.color.text.$value.hex,
        fontFamily: typeof body === "string" ? body : body.join(", "),
        padding: inset.value + inset.unit,
        fontSize: "3rem",
        textAlign: "center",
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
      }}
    >
      <div>{sceneText}</div>
    </AbsoluteFill>
  );
}
```

Writing placeholders costs nothing.

## Snap a scene cut to a beat

Run `motion-design-studio beat-grid <video> --frame <frame> --json` to get the closest
beat frame when a grid is available. Use `snappedFrame` as the cut frame when editing a silent scene's target
duration. Keep enough frames for the full narration clip when a neighboring scene has
narration. In a Remotion scene, import `useBeatGrid` and `snapToBeat` from
`motion-design-studio/runtime`. The grid and snapping function use absolute video frames. Add the scene's
`sceneStartFrame` prop to a local frame before snapping, then subtract it from the result.
In Studio, use **Snap playhead to beat** before adding a comment marker.
