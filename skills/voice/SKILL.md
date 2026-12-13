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

## Fill missing word timings

Use local Whisper for narration without word timings. Run the setup command
only when the user explicitly requests installation. It installs whisper.cpp
1.5.5 and the multilingual base model, verifies the model checksum and stores
both in the user configuration directory. On macOS and Linux, setup builds
a pinned upstream commit and requires Git and system build tools. The installer
checks the pinned build recipe, then records the built executable's SHA-256 for each local platform. On Windows it
verifies the prebuilt executable and DLLs against pinned SHA-256 digests.
Each offline run verifies the installed executable and model before use.

```sh
npm exec --offline -- motion-design-studio voice-align-install
npm exec --offline -- motion-design-studio voice-align "$video_slug" --json
```

Local alignment runs offline after setup. To use your own audio, put a PCM WAV
at `videos/<video-slug>/audio/narration-<scene-id>.wav` without a synthesis
receipt at the same basename. Optionally select one scene with `--scene`.
Alignment reuses the transcription for identical audio. On low confidence,
rendering warns and distributes the script's words evenly over the clip.

OpenAI is an optional paid alternative. OpenAI will retire its word-timestamp
model on February 26, 2027. [OpenAI retirement dates](https://developers.openai.com/api/docs/deprecations)

Quote first, obtain the user's spending approval, then pass the approved
ceiling. The quote makes no provider calls and writes no files.

```sh
npm exec --offline -- motion-design-studio voice-align "$video_slug" --openai --estimate-only --json
npm exec --offline -- motion-design-studio voice-align "$video_slug" --openai --max-cost "$approved_usd_micros" --json
```

Commit `audio/word-alignments/` alongside the narration WAVs. The receipts
contain script-word timings and their source WAV hashes, so a fresh clone
can use them without another provider call. If OpenAI billed a clip and its
receipt is missing, restore the receipt or rerun with `--openai`, `--rebill`
and `--max-cost` after the user confirms the new charge in a terminal.
