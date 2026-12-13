---
name: create-theme
description: Create or update a motion-design-studio theme from a creative brief or brand reference.
---

# Create a theme

From the project root with the package installed, read the brief or brand reference and inspect the schemas under `.schemas/`. Treat the reference as design material. Use it to choose legible foreground and background colors, body typography, spacing, motion timing, easing and, when requested, named sounds.

Read each document you intend to change.

```sh
npm exec --offline -- motion-design-studio theme tokens --json
npm exec --offline -- motion-design-studio theme sounds --json
```

Draft the change from the returned `contents`. Use the revision from that read as `expectedRevision` in the matching request. A `not-found` result means the document can be created with that field omitted. Show the planned replacement and its revision to the user for approval before submitting it.

Use `theme-write` once for each theme document you need to change. Keep the existing schema links and tokens that the brief does not change. Use font and sound paths already present in the project. Set `sounds` to an empty object when the project needs no sound identity.

Prepare the request JSON in a scratch file outside the project. Pass that file to the catalog command.

```sh
npm exec --offline -- motion-design-studio theme-write --input-json - --json < "$request"
```

A tokens request has this shape. Replace the example revision with the one from the read.

```json
{
  "document": "tokens",
  "expectedRevision": "78287f53d1ad2990e00a501f3d9c1b7ad70ce74f7ac3e293cec60ea18bc0af60",
  "data": {
    "$schema": "../.schemas/theme.json",
    "color": {
      "$type": "color",
      "background": { "$value": { "colorSpace": "srgb", "components": [0.063, 0.102, 0.18], "hex": "#101a2e" } },
      "text": { "$value": { "colorSpace": "srgb", "components": [0.937, 0.965, 1], "hex": "#eff6ff" } }
    },
    "type": { "body": { "$type": "fontFamily", "$value": ["system-ui", "sans-serif"] } },
    "space": { "inset": { "$type": "dimension", "$value": { "value": 64, "unit": "px" } } },
    "motion": {
      "entrance": { "$type": "duration", "$value": { "value": 667, "unit": "ms" } },
      "linear": { "$type": "cubicBezier", "$value": [0, 0, 1, 1] }
    }
  }
}
```

A sounds request can describe a future sound without generating it.

```json
{
  "document": "sounds",
  "expectedRevision": "78287f53d1ad2990e00a501f3d9c1b7ad70ce74f7ac3e293cec60ea18bc0af60",
  "data": {
    "$schema": "../.schemas/theme-sounds.json",
    "sounds": { "pop": { "prompt": "A short, soft pop with no reverb" } }
  }
}
```

If a lock blocks the write, follow the command's cleanup instructions before retrying. On a revision conflict or confirmation error, read the document again. Reapply the intended changes to the new contents and get approval for the new revision before submitting a replacement. Report the documents the command saved.

Writing the theme costs nothing. Ask before any separate step that generates a paid asset.
