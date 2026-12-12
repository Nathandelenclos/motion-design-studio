# Product vision and scope

Status: framing agreed with the maintainer on 2026-12-12. Durable technical choices still need their ADR.

## Goal

motion-design-studio lets a coding agent (Claude Code, Codex, Cursor and others) produce motion design videos as code. The agent writes React and Three.js code, generates voice-over, music and sound effects through provider APIs, and renders an MP4. A local studio shows the result on a timeline so a person can review it and leave comments for the agent.

It follows the model of [open-slide](https://github.com/1weiho/open-slide), which does the same for slide decks: the content is code in the user's repository, the agent writes it, and the tool provides the runtime, the preview and the skills.

## Decisions taken during framing

| Topic | Decision |
| --- | --- |
| Product shape | CLI and local studio. `npx motion-design-studio init` creates a project folder; `pnpm dev` opens the studio in the browser. No hosted service. |
| Rendering | [Remotion](https://www.remotion.dev) for the timeline, audio and encoding, Three.js through `@remotion/three` for 3D scenes. |
| AI entry points | All four: skills and CLI commands for external agents, an MCP server, an agent launched from the studio (the user's own Claude Code or Codex CLI), and a built-in chat with the user's own LLM key. |
| Voice | ElevenLabs and OpenAI text-to-speech, behind one provider interface. |
| Music | Local library first, AI-generated music as a second provider. |
| Sound effects | Generated (ElevenLabs) or taken from a library, placed on animation events. |
| Repository | Public on GitHub, English everywhere, Apache-2.0. |
| Workflow | The workflow in [docs/development/workflow.md](../development/workflow.md): approved plan per ticket, ADRs accepted by the maintainer, Grace review, AI review, risk gate, auto-merge, continuous release. |

## Remotion license

Remotion is source-available, not open source. It is free for individuals and for companies of up to three people; larger companies need a company license from Remotion. motion-design-studio itself is Apache-2.0, but a project that renders with it depends on Remotion. The README and the docs must say so plainly. The rendering ADR records this cost and whether a second renderer under an open license is worth planning.

## Concepts

- **Project.** A folder created by `init`. It holds one theme and any number of videos, plus shared assets (fonts, logos, music library).
- **Theme.** Colours, typography, spacing, easing curves and motion durations, as typed tokens. Every scene reads the theme instead of hard-coded values.
- **Video.** One deliverable: format (16:9, 9:16, 1:1), frame rate, script, scenes, audio tracks and render settings.
- **Script.** The scenario, written first: scenes in order, each with its narration text, intent, duration target and visual notes. Agents write and revise it before any animation code.
- **Scene.** One React component, 2D or 3D, timed by the script and the voice-over.
- **Audio track.** Voice-over clips (one per scene, cached by text and voice), music beds with fades and ducking under the voice, and sound effects tied to frames.
- **Render.** A Remotion render to MP4 (and GIF for short loops), with the settings saved in the video.

## Pipeline

1. Define or pick a theme.
2. Write the script.
3. Generate the voice-over. Word timestamps set scene durations and subtitle timing.
4. Add music and sound effects.
5. Write the scenes, 2D or 3D.
6. Preview in the studio, comment on frames, let the agent apply the comments.
7. Render.

Each step is a CLI command and a skill, so an agent can run the whole pipeline or one step. The MCP server, the studio agent and the built-in chat call the same command catalog, so all four entry points follow the same rules.

## Toolbox

Candidates from the maintainer's research, to confirm ticket by ticket: Remotion, Three.js and `@remotion/three`, maath for easing and vector maths, a physics engine (Ammo.js or Rapier, ADR needed), TSL textures for procedural materials, SVGO for imported SVG, FFmpeg through Remotion, gifski for GIF export. SuperCollider, FluidSynth, pbrt-v4 and OpenImageIO are out of scope for the first versions.

## Security rules

- Provider keys come from environment variables or the user's OS keychain. They are never written to project files, logs, renders or MCP responses.
- Generated audio is cached inside the project folder. Nothing is uploaded except the text sent to the chosen provider.
- The studio agent bridge only starts the agent the user configured, through its Agent Client Protocol (ACP) adapter, with the project folder as working directory. It never runs other commands itself.

## Studio experience

The studio must look good, feel alive and be usable without reading the docs. The design system ticket turns these rules into tokens, components and checks.

- **Familiar layout.** Preview in the centre, timeline below, inspector on the right, project and videos on the left, like the video editors people already know (Jakob's law).
- **One main action per screen.** The next step of the pipeline is always the primary button: approve the script, generate the voice, render. Advanced settings stay folded until needed.
- **Immediate feedback.** Every action shows a response within 100 ms and a progress state beyond 400 ms. Long jobs (voice, render) show progress, cost and a cancel button.
- **Keyboard first.** Space to play, J/K/L to shuttle, arrows to step frames, a command palette for every action, shortcuts listed in a help sheet.
- **Undo and safety.** Every edit the studio writes to project files (script text, comments, render settings) can be undone. Paid calls and overwrites ask for confirmation and show the estimated cost.
- **Guiding empty states.** An empty project or video explains the next step and offers the agent prompt that does it.
- **Motion with purpose.** Transitions explain where things come from and go; they stay under 300 ms and respect `prefers-reduced-motion`.
- **Accessible.** WCAG 2.2 AA: contrast, focus visible, full keyboard use, labels on every control. Dark theme by default, light theme available.

## Out of scope for now

- Hosted or multi-user service.
- Collaborative real-time editing.
- Direct manipulation editing of the timeline (drag to retime). The studio shows the timeline, edits project data files (script, comments, render settings) and collects comments; the agent edits the scene code. To revisit after the first release.

## Phases

The board uses one label per phase.

| Phase | Content |
| --- | --- |
| Workflow | Repository settings, CI, risk gate, AI review, autofix, release, Grace |
| Foundation | Stack ADRs, CLI `init`, project and video model, theme tokens |
| Studio | Local studio, preview, timeline, comments, render |
| Script | Script format, script skill, theme skill |
| Audio | Voice providers, music library and generation, sound effects, mixing |
| AI | Command catalog, skills, MCP server, studio agent bridge, BYOK chat |
| 3D | Three.js scenes, camera and lights, physics, procedural materials |
| Docs | Documentation site, examples gallery, community files |

## Open questions

- Subtitles: burned into the video, exported as SRT, or both (MDS-25).

Settled: stack and package layout ([ADR-0001](../adr/0001-build-on-node-typescript-and-remotion-in-one-npm-package.md)), code organization ([ADR-0002](../adr/0002-organize-code-in-bounded-contexts-with-clean-layers.md)), project files ([ADR-0003](../adr/0003-store-projects-as-json-data-and-tsx-scenes.md)), physics with Rapier's deterministic build and a bake step (ADR-0001), studio application and preview ([ADR-0006](../adr/0006-host-the-studio-in-a-custom-spa-with-a-preview-compiled-by-rspack.md)), local server API ([ADR-0007](../adr/0007-expose-commands-to-the-studio-through-a-loopback-api-with-a-launch-token.md)).
