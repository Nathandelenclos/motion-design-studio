<img src="assets/icon.svg" width="64" height="64" alt="">

# motion-design-studio

Make motion design videos with your coding agent. You describe the video; Claude Code, Codex or another agent writes the theme, the script and the scenes as code, generates the voice-over and the music, and renders an MP4. A local studio shows the result on a timeline, and you leave comments on frames for the agent to apply.

> **Status: pre-alpha.** A local CLI build can create projects and export videos. The scope is in [docs/product/vision.md](docs/product/vision.md) and the work is tracked in the issues.

## Planned features

- Projects with several videos sharing one theme: colours, typography, easing and durations as typed tokens.
- A script written before any animation: scenes, narration, intent and timing.
- Voice-over with ElevenLabs or OpenAI, timed by word timestamps, with subtitles.
- Music from a local library or generated, with fades and ducking under the voice, plus sound effects tied to frames.
- 2D scenes in React and 3D scenes with Three.js, rendered by [Remotion](https://www.remotion.dev).
- Four ways for the AI to drive it: skills and CLI commands, an MCP server, your agent launched from the studio, or a built-in chat with your own LLM key.

## Remotion license

motion-design-studio is Apache-2.0, but it renders with Remotion, which has its own license: free for individuals and companies of up to three people, paid for larger companies. Check [Remotion's license](https://www.remotion.dev/license) before you use it at work.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md). Coding agents read [AGENTS.md](AGENTS.md). Security issues: [SECURITY.md](SECURITY.md).

## License

[Apache-2.0](LICENSE)

## Create a project

Build the CLI as described in [Contributing](CONTRIBUTING.md#development). Run
`node dist/main.mjs init my-videos` to create a project with a default theme, a silent example video,
and agent instructions. The CLI uses the invoking package manager (npm, pnpm, Yarn, or Bun)
and defaults to npm.

Use `--no-install` to skip installing npm dependencies. If the official Remotion skills are
unavailable, `init` prints a warning and writes the project with the bundled skills.
The project directory must be empty unless you pass `--force`. With `--force`, generated files
are replaced and existing skills are preserved.

The official skills download directly from Remotion for local use. Generated projects ignore
the downloaded skill directories in Git. Consult the [Remotion terms](https://www.remotion.dev/docs/terms-4-0).

Private development builds omit the unpublished CLI from the generated dependencies.
Release builds pin the generated project to their own CLI version.

The example starts with `videos/example/scenes/intro.tsx` and follows with a Three.js product shot
in `videos/example/scenes/product-shot.tsx`. [3D scene authoring](docs/product/3d-scenes.md) covers
the camera, lighting and material presets.

## Check a video

Run `motion-design-studio check example` from the project directory. It validates the script
and scene durations, and reports hard-coded colors, `Math.random`, and `Date` found in the
scene source with their file and line.

Each successful check writes a midpoint PNG per scene and a `contact-sheet.png` under a new
folder in `videos/example/out/`. Open the contact sheet and inspect every scene before calling
the video done. The report includes integrated loudness in LUFS and true peak in dBTP for the
continuous mix. Use `--json` to get the measurements, artifact paths, and frame numbers as structured output.

## Render a video

From the project directory, run `motion-design-studio render example`. The CLI runs the scenes
in script order, shows progress, and prints the output path and duration. It saves each export
in `videos/example/out/` and keeps earlier exports.

Set `render.codec` in the video's `video.json` to `h264` for MP4 or `gif` for an animated GIF.
The same file sets the dimensions and frame rate. GIF timing has centisecond precision, with
a minimum delay of two centiseconds per frame. Run renders only for projects you trust.

The browser used by `render` and `check` blocks HTTP and WebSocket requests outside the local bundle. Copy remote
fonts and media into the project's `assets/` or `library/` directory and reference them locally
in the scene. The render error identifies the blocked destination.

On the first render, Remotion downloads Chrome Headless Shell if a compatible browser is
unavailable locally. The CLI announces the download and render progress on stderr. Pass
`--json` to print the result as one JSON object on stdout.

## Narration

`motion-design-studio voice <video-slug> --estimate-only` validates the script and quotes
missing or stale clips in millionths of a US dollar. Use `--max-cost <usd-micros>` to
limit a generation run. Set `budget.usdMicros` in `motion.json`. Unattended generation
also requires an allowance created with `spending-grant <usd-micros>` in a terminal.
Replacing an existing clip requires terminal confirmation. The grant counts chargeable
calls at their quoted upper bound. The project ledger uses the reported cost when available.

The command writes `narration-<scene-id>.wav` and matching JSON records under
`videos/<video-slug>/audio/`. Clip durations determine the timing of narrated scenes.
The composition uses those project-relative paths as bundled Remotion assets.
If billing is uncertain, use `costs` to find the call and `costs-settle <call-id>` to reconcile it.
Use `spending-log [--json]` to read the project's audit journal. It lives under
`~/.motion-design-studio/spending-audit/`. The journal records applied outcomes under the spending lock. An interruption
between the state change and journal write can leave a missing audit entry. The
spending ledger and `costs` report the spending state. Corrupt journal lines are
reported and skipped. Outstanding calls are verified against reservations in
the same user configuration directory.
The journal keeps USD micros and reported provider credits in separate fields.

Set `OPENAI_API_KEY` in the environment for OpenAI Realtime narration. The command uses
`gpt-realtime-2.1-mini` with the Marin voice and reads each scene in the language of its
text. Narration is limited to 2,000 UTF-8 bytes per scene. See [ADR-0011](docs/adr/0011-synthesize-openai-narration-over-the-realtime-api-on-nodes-built-in-websocket.md)
for the reservation, pricing and settlement rules.

For ElevenLabs, set `ELEVENLABS_API_KEY` and pass `--elevenlabs-voice <voice-id>`.
Use an API key restricted to Text to Speech. Rotate it in the ElevenLabs dashboard
by revoking the old key and replacing the value in your shell environment.
The supported Infinity voices are Eldrin (`6WwXjDDEMyNmFG95zycZ`), Talia
(`OZ0L6eISlOejga3XjDFt`) and Elara (`WQP7cQUF5aAS6Axh5yaa`). The selected
voice applies to the whole video unless you pass `--scene <scene-id>`.
These voices are in the Voice Library, which requires a paid plan for API access.
Pass the same ElevenLabs voice flag on reruns to reuse its clips. Without the flag,
the command selects OpenAI and asks for confirmation before replacing them.
[ElevenLabs voice availability](https://elevenlabs.io/docs/overview/capabilities/voices)

```sh
motion-design-studio voice intro --elevenlabs-voice 6WwXjDDEMyNmFG95zycZ --scene opening --estimate-only
```

Eleven Multilingual v2 accepts up to 10,000 characters per request. The command caps
each scene at 2,000 characters before reserving funds for synchronous synthesis.
The quote uses the public rate of $0.08 per 1,000 characters. The ledger records
plan credits separately from the USD charge. The JSON sidecar stores word timings
in seconds from the start of the 24 kHz WAV. When the timings need a rounding
correction or are unusable, the command keeps the audio and reports a timing warning.
[API reference](https://elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps)
· [Pricing](https://elevenlabs.io/pricing/api)

## Connect an MCP client

Run `motion-design-studio mcp` from your project, or pass its directory with `--project`.
See [MCP setup](docs/product/mcp.md) for client configuration and tool access.

## Launch an agent from Studio

On macOS or Linux, install the Claude Code or Codex ACP adapter separately and sign in with the provider. In your home directory, create `~/.motion-design-studio/agent.json`:

```json
{
  "adapter": "codex",
  "executable": "/absolute/trusted/path/to/codex-acp"
}
```

For Claude Code, use `"adapter": "claude-code"` and the absolute path to `claude-agent-acp`. The configuration and executable must live outside the project. Studio accepts files and directories controlled by you or the OS. Use `"credentials": ["OPENAI_API_KEY"]` only if you want to pass that environment variable to Codex. Codex also accepts `CODEX_API_KEY`. Claude Code accepts `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and `CLAUDE_CODE_OAUTH_TOKEN`.

Open a video and use **Agent** to review your request and the open frame comments before launching. The adapter receives project-scoped `script`, `status` and `costs` MCP tools. Set `mcpAllowlist` to an absolute path outside the project containing a JSON array to narrow that list. Studio asks before relaying permission grants and denies unanswered requests.

The agent runs with your OS permissions and can access files outside the project, send data to its provider, and incur charges. Use **Stop agent** to end the session and review staged and unstaged diffs plus new untracked paths. Studio also stops after 30 minutes, after 1 MiB of adapter output, or when the panel disconnects. Stop cannot undo edits or remote calls. Studio tracks descendants it can observe and blocks another launch if it cannot verify their exit. A process that reparents before Studio observes it may escape tracking.
