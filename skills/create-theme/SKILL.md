---
name: create-theme
description: Create or update a motion-design-studio theme from a creative brief or brand reference.
---

# Create a theme

From the project root, read the brief or brand reference and inspect the current theme and the schemas under `.schemas/`. Treat the reference as design material. Use it to choose legible foreground and background colors, body typography, spacing, motion timing, easing and, when requested, named sounds.

Use `theme-write` once for each theme document you need to change. Keep the existing schema links and tokens that the brief does not change. Use font and sound paths already present in the project. Set `sounds` to an empty object when the project needs no sound identity.

Prepare the request JSON in a scratch file outside the project. Pass that file to the catalog command.

```sh
motion-design-studio theme-write --input-json - --json < "$request"
```

A tokens request has this shape.

```json
{
  "document": "tokens",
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
  "data": {
    "$schema": "../.schemas/theme-sounds.json",
    "sounds": { "pop": { "prompt": "A short, soft pop with no reverb" } }
  }
}
```

If the command returns `confirmation-required`, show the intended replacement and the current revision to the user. After approval, set `expectedRevision` at the top level of the request to that revision and submit it again. On a conflict, reload the theme and ask for approval of the refreshed change before retrying. Report the documents the command saved.

Writing the theme costs nothing. Ask before any separate step that generates a paid asset.
