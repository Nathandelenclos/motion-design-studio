---
name: voice
description: Estimate the cost of narration and generate approved voice-over clips from a motion-design-studio script.
---

# Generate narration

From the project root, identify the video slug and validate its script.
Estimate the missing or stale clips before any generation. The estimate
is in millionths of a US dollar. An estimate does not generate audio.

```bash
npm exec --offline -- motion-design-studio script "$video_slug" --json
npm exec --offline -- motion-design-studio voice "$video_slug" --estimate-only --json
```

Tell the user which video and provider the estimate covers and ask them to
approve the cost ceiling before generating clips. Use the approved ceiling
as an integer number of USD micros. The project budget still applies.
An unattended paid call requires a spending grant authorized by the user
in a terminal. Replacing clips requires confirmation in a terminal.
If the command reports a missing credential, have the user configure the
provider in their environment. Keep credentials out of the conversation and
project files.

```bash
npm exec --offline -- motion-design-studio voice "$video_slug" --max-cost "$approved_usd_micros" --json
```

Report the clip paths and durations. If a changed script or quote exceeds
the approved ceiling, obtain a fresh estimate and approval before retrying.
If billing is uncertain, report it and check the ledger with
`motion-design-studio costs`.
