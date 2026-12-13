# ADR-0001: Build on Node, TypeScript and Remotion in one npm package

Date: 2026-12-12

## Status

Accepted (Nathan Delenclos, 2026-12-12)

## Context and problem

motion-design-studio is a CLI and a local studio that coding agents use to make motion design videos as code ([vision](../product/vision.md)). Users install it with `npx`. It renders video, calls paid audio and LLM APIs, serves an MCP server, drives the user's coding agent, and shows a browser studio.

The maintainer asked for the technologies best suited to each need, not his usual stack. Nothing is built yet.

Out of scope: the code organization ([ADR-0002](0002-organize-code-in-bounded-contexts-with-clean-layers.md)) and the project file layout ([ADR-0003](0003-store-projects-as-json-data-and-tsx-scenes.md)).

## Decision criteria

1. Render parity: a frame looks the same in preview and in the final render.
2. Works for users through `npx` on macOS, Linux and Windows without native build steps.
3. Speed of the inner loop: typecheck, bundle, test.
4. One schema definition shared by the CLI, MCP, studio and chat.
5. License compatible with an Apache-2.0 project.
6. Maintenance cost for one maintainer and coding agents.

## Considered options

### Rendering

- **Remotion 4 with Rspack.** Frame-based React rendering, bundled FFmpeg and headless Chrome, captions, Three.js integration, official agent skills, an editable Studio. Source-available license: free for individuals and companies up to three people, paid above.
- **Custom engine (Canvas or Three.js, frame capture, FFmpeg).** Fully open, but months of work before reaching what Remotion ships.
- **Motion Canvas or Revideo (MIT).** Open licenses, smaller ecosystem, less known by models, no Three.js integration of the same depth.

### Runtime and tooling

- **Node with TypeScript.** What Remotion and `npx` users run.
- **Bun.** Faster installs and tests; Remotion supports it with Rspack, but rendering under Bun is less proven and users still reach the CLI through `npx`.

### Package layout

- **One npm package with subpath exports.** One dependency for users; Node and browser code separated by exports and checked by dependency-cruiser.
- **A pnpm monorepo (CLI, runtime, studio).** Clear boundaries, more release and versioning work, several dependencies for users.

## Decision

| Concern | Choice |
| --- | --- |
| Runtime | Node 26 for development, Node 22.12 or later for users |
| Language | TypeScript 7.1 once stable; TypeScript 6.0 until then, because dependency-cruiser needs the compiler API that TypeScript 7.0 lacks |
| Package build | tsdown |
| Package manager | pnpm 11 in this repository; generated projects accept npm, pnpm, yarn and bun |
| Package layout | One package: `motion-design-studio` (CLI, commands, providers, MCP) and `motion-design-studio/runtime` (React hooks for scenes); the studio ships prebuilt inside |
| Rendering | Remotion 4 with `Config.setRspack(true)` |
| 2D | Remotion primitives, `@remotion/transitions`, `/shapes`, `/paths`, `/google-fonts`, `/lottie` |
| 3D | three, `@react-three/fiber` 9, drei, `@remotion/three` |
| Physics | `@dimforge/rapier3d-deterministic`, run only by a bake step; scenes replay baked transforms |
| Studio UI | React 19 SPA built with Vite 8, served by Hono, preview with `@remotion/player`; parity with Rspack renders to prototype in MDS-14 |
| Schemas | Zod 4, with `z.toJSONSchema` for project files and MCP tools |
| Theme tokens | W3C Design Tokens (DTCG) format plus project extensions |
| CLI parsing | `node:util` `parseArgs` generated from the command catalog, `@clack/prompts` for `init` |
| MCP | `@modelcontextprotocol/sdk`, stdio transport |
| Agent bridge | Agent Client Protocol: `@agentclientprotocol/sdk` with the Claude Code and Codex adapters |
| Built-in chat | AI SDK v7 (`ai`, `@ai-sdk/react`) |
| Provider keys | Environment variables or the OS keychain through `@napi-rs/keyring` |
| Voice | `fetch` to ElevenLabs (`with-timestamps`) and OpenAI; alignment with `@remotion/install-whisper-cpp` or `@remotion/openai-whisper`; captions as `@remotion/captions` |
| Music and effects | ElevenLabs Music and sound generation; Remotion's FFmpeg for `loudnorm` and `atempo` |
| Tests | Vitest 5 (browser mode for the runtime), Playwright for the studio, `renderStill` compared with odiff for approved renders |
| Lint and format | Biome 2 |
| Architecture checks | dependency-cruiser ([ADR-0002](0002-organize-code-in-bounded-contexts-with-clean-layers.md)) |
| Docs site | Fumadocs, static export on GitHub Pages |
| Release | git-cliff and npm trusted publishing with provenance |

Remotion wins on render parity, effort and model familiarity (criteria 1 and 6) at a license cost (criterion 5) that the README and docs state plainly. Node wins on reach (criterion 2). One package keeps installation and releases simple (criteria 2 and 6) while dependency-cruiser keeps the Node and browser boundaries.

## Consequences

### Positive

- Preview and render come from the same bundle as long as the studio embeds Remotion's output.
- Users install one package; agents get Remotion's own skills next to ours.
- Zod schemas drive the CLI, MCP tools, studio forms and chat tools.

### Negative

- Companies of more than three people need a Remotion license to render.
- Two bundlers (Vite for the studio UI, Rspack for renders) can diverge if the player runs scene code under Vite. MDS-14 must prove parity or embed Remotion Studio.
- ACP and the AI SDK v7 harness packages are young; their APIs may change.
- Rapier's deterministic build is slower than the default build; baking hides that cost from renders.

### Follow-up

- MDS-14 prototypes studio parity.
- MDS-37 checks WebGPU support in Remotion's headless Chrome before using TSL materials.
- Licenses of `web-audio-beat-detector` and `js-synthesizer` to check before use.
- Exact versions are pinned by the skeleton ticket (MDS-10).
- Move from TypeScript 6.0 to 7.1 when 7.1 is stable and dependency-cruiser accepts it.

## Links

- [Remotion bundlers](https://www.remotion.dev/docs/bundlers)
- [Remotion license](https://www.remotion.dev/license)
- [Rapier JavaScript bindings](https://github.com/dimforge/rapier/tree/master/typescript)
- [Agent Client Protocol TypeScript SDK](https://github.com/agentclientprotocol/typescript-sdk)
- [AI SDK harnesses](https://ai-sdk.dev/docs/ai-sdk-harnesses/overview)
