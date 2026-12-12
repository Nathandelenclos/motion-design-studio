# ADR-0006: Host the studio in a custom SPA with a preview compiled by Remotion's Rspack bundler

Date: 2026-12-12

## Status

Accepted (Nathan Delenclos, autonomous V1 session delegated to the coordinator agent, 2026-12-12)

## Context and problem

The studio needs a preview, a timeline, frame comments, a script view, an agent panel and a chat ([vision](../product/vision.md#studio-experience)). [ADR-0001](0001-build-on-node-typescript-and-remotion-in-one-npm-package.md) chose a React SPA built with Vite and served by Hono, with `@remotion/player` for the preview. It asked MDS-14 to prove parity with Rspack renders or to embed Remotion Studio. No studio code exists yet.

A preview frame can differ from the rendered frame for two reasons, which this ADR keeps apart:

- the bundler (transforms, CSS, asset URLs, `staticFile()`, aliases, duplicated `react` or `remotion` instances), which differs between the options below;
- the browser, which differs for every option: the preview runs in the user's browser, the render in Remotion's Chrome Headless Shell.

Facts read in the Remotion documentation on 2026-12-12:

- Remotion Studio cannot be embedded as a React component and "is not currently designed to be customizable" ([embedding the Studio](https://www.remotion.dev/docs/miscellaneous/embed-studio)).
- The Player's host app and Remotion use different bundler configurations, so an override must be applied to both ([Player integration](https://www.remotion.dev/docs/player/integration)).
- `bundle()` accepts `rspack: true` and a `bundlerOverride`, and does not read `remotion.config.ts` ([`bundle()`](https://www.remotion.dev/docs/bundle)).
- `watchStaticFile()` never fires in the Player, so a Player-based studio needs its own file events.

Out of scope: the local server API and its security rules ([ADR-0007](0007-expose-commands-to-the-studio-through-a-loopback-api-with-a-launch-token.md)), the design system, the catalog format (MDS-29), direct manipulation of the timeline and any hosted mode.

## Decision criteria

In order:

1. Render parity. Scene code that works in the preview works in the render, and a frame looks the same. Measured as differing pixels on fixture frames and as the number of bundler configurations scene code goes through.
2. Extensibility. One layout hosts the six parts of the studio and follows the studio experience rules of the vision.
3. Upgrade cost. What a Remotion or Vite release can break, and whether the option uses documented APIs only.
4. Effort to a first usable studio.
5. Delay from saving a scene to the updated frame, and cold start.
6. Isolation of project code from the server API.
7. Install weight added to a user's project.

The approved plan fixed this grid and one rule before the spike; this ADR sets the order. The rule: option 1 stays only if Vite and Rspack give zero differing pixels on every fixture frame, `react` and `remotion` resolve to one instance, and a CI test can guard the duplicated configuration.

## Considered options

### Evidence from the spike

Throwaway code in a directory outside the repository, not kept. Machine: Apple M4, 10 cores, 16 GB, macOS 27.2.1, Node 25.8.0, pnpm 11.29.1. Packages: `remotion` and `@remotion/*` 4.0.549 (Rspack 2.3.0), Vite 8.4.2, `@vitejs/plugin-react` 6.3.1, React 19.3.1, three 0.187.0, `@react-three/fiber` 9.8.2, Hono 5.0.2, `@hono/node-server` 2.1.11, Playwright 1.66.0 with Chrome Headless Shell 160.0.8195.19, Remotion's Chrome Headless Shell 158.0.8127.2, odiff 4.5.1.

Fixtures: six compositions of 60 frames at 1280x720 and 30 fps, captured at frames 0, 20 and 45, so 18 frames. Text (Inter from `@remotion/google-fonts`, theme tokens, `spring`), Asset (imported PNG and SVG, a `staticFile()` PNG), Css (a global stylesheet with `url()` and a CSS module), Three (`@remotion/three`), Transition (`@remotion/transitions` slide and fade), Data (a JSON file passed as input props).

```ts
// Preview compiled by Rspack: the bundle() call of renders, without Remotion's render entry.
await bundle({ entryPoint: 'src/preview-entry.tsx', rspack: true, ignoreRegisterRootWarning: true, outDir,
  bundlerOverride: (c) => ({ ...c, entry: c.entry.filter((e) => !/renderEntry/.test(e)) }) })
// Preview compiled by Vite: createServer({ plugins: [react()], server: { host: '127.0.0.1' } }).
// Both pages mount <Player component inputProps initialFrame={frame} /> at 1280x720, scale 1.
// Capture: Playwright chromium, viewport 1280x720, deviceScaleFactor 1. Wait for document.fonts.ready,
// image decoding, two animation frames and 400 ms, then page.screenshot({ clip }).
// Reference: bundle({ entryPoint: 'src/remotion-entry.ts', rspack: true }), selectComposition(),
// renderStill({ composition, serveUrl, frame, inputProps, imageFormat: 'png' }).
// Compare: odiff a.png b.png --threshold 0 --parsable-stdout
// Delay: write the scene file, wait until a probe text in the scene shows the new value, five times.
// Studio: remotion studio src/remotion-entry.ts --rspack --no-open --port=5276
// Install size: pnpm install --ignore-scripts, then du -sk node_modules, for four dependency sets.
```

| Comparison | Frames with differing pixels |
| --- | --- |
| Player under Vite and Player under Rspack, both in Chromium 160 | 0 of 18. The 18 pairs of PNG files are byte-identical |
| Player under Rspack in Chromium 160, and `renderStill()` | 1 of 18. Transition, frame 20: 720 pixels (0.08 %), the column x = 640 where the slide is at 50 % |
| Player under Rspack in Remotion's Chrome 158, and `renderStill()` | The same 720 pixels, so the difference comes from the Player, not from the browser build. Cause unknown |

| Measure | Option 1, Vite | Option 2, Rspack `bundle()` | Option 3, Studio `--rspack` |
| --- | --- | --- | --- |
| Start to first frame, no cache | 610 ms | 604 ms | 1,761 ms |
| Start to first frame, warm cache | 268 ms | 92 ms | 1,022 ms |
| Save to updated frame, median of 5 | 63 ms, state kept | 173 ms: `bundle()` again (59 ms), then a frame reload | 124 ms, state kept |
| Install size added to what renders need (201,352 KiB, 170 packages) | 33,160 KiB, 13 packages | 0 | 18,936 KiB, 63 packages |

Starts are measured in the Node process for options 1 and 2, and from spawning the CLI for option 3, with the browser already open.

Other findings:

- Bundler-specific syntax diverges. `?raw`, `import.meta.glob` and `import.meta.env` ran under Vite and failed under Rspack (`Cannot read properties of undefined (reading 'MODE')`). `require.context` ran under Rspack and failed under Vite (`require is not defined`).
- A prebuilt SPA with its own React and Player could not mount a scene module imported from the Vite dev server (`@vitejs/plugin-react can't detect preamble`). In a page served by Vite itself, the browser requested one `react` chunk and one `remotion` chunk. Option 1 therefore also needs the preview in a page served by the scene bundler.
- `bundle()` has no public watch mode: it runs the compiler once and closes it. `BundlerInternals` gives one, 25 ms faster per save (148 ms).
- Without `Cache-Control: no-store`, reloading the frame after a new `bundle()` showed the previous bundle.
- `bundle()` builds in production mode and Remotion Studio in development mode (read in `@remotion/bundler` 4.0.549).
- Remotion Studio renders scenes in its own document, not in a frame.
- Recursive `node:fs` watch reported a nested file, a file in a folder created after the watch started and an atomic rename, on macOS with Node 25.8.0 and on Linux with Node 22.12.0 (`node:22.12-slim`).

Not measured, so unknown: the pixels of Remotion Studio's preview, browsers with a GPU, Firefox and Safari, Windows hosts, projects larger than the fixtures (4.1 MB bundle), video and audio, and the cost of `bundle()` copying `public/` on each call.

### Option 1: custom SPA, scenes compiled by Vite

A Vite dev server runs in the user's project and serves the preview page, which mounts `@remotion/player`.

- Parity: zero differing pixels against Rspack, but scene code goes through two bundler configurations. Syntax that one bundler accepts fails in the other, so a working preview does not prove a working render. A CI test can guard our fixtures, not the scenes agents write.
- Extensibility: full.
- Upgrade cost: Vite and Remotion majors. Asset rules, aliases and CSS module settings must be aligned again at each Remotion release.
- Effort: SPA, frame protocol, embedded dev server, parity test and a documented list of supported syntax.
- Delay: 63 ms with state kept. Cold start 610 ms.
- Isolation: the preview has its own origin, but the Vite dev server is one more HTTP and WebSocket listener with its own controls (`server.allowedHosts`, `server.fs`).
- Install weight: 33,160 KiB. Vite becomes a runtime dependency.

### Option 2: custom SPA, scenes compiled by Remotion's Rspack bundler

The SPA stays prebuilt with Vite. The preview is a separate frame that mounts `@remotion/player` on a bundle made by the `bundle()` call of renders, without the render entry.

- Parity: one bundler configuration for preview and render, both in production mode. Syntax works or fails in both. The Player still differs from the render on 1 of 18 frames, as in option 1.
- Extensibility: full.
- Upgrade cost: Remotion only. `bundle()` and `bundlerOverride` are documented; the name of the render entry that the override filters is not.
- Effort: SPA, frame protocol and a rebuild on save. No dev server to embed and no parity test between bundlers.
- Delay: 173 ms with a full frame reload. Scene state is lost and the SPA seeks back to the frame. Cold start 604 ms, 92 ms warm.
- Isolation: the preview has its own origin, served by our server.
- Install weight: none.

### Option 3: Remotion Studio as the studio

`remotion studio --rspack` unmodified with our features in a companion UI, or a fork of `@remotion/studio`.

| Studio part | Remotion Studio |
| --- | --- |
| Preview | Covered |
| Timeline | Covered for the sequences of a composition. It cannot show our comments |
| Editing | Covered for props: schema-based editor, `Interactive.create()`, `visualControl()`, saved to the root file when default props are inlined. It does not write the JSON files of [ADR-0003](0003-store-projects-as-json-data-and-tsx-scenes.md) |
| Render | Covered by its own render button, outside the command catalog and its cost and confirmation policy |
| Frame comments, script view, agent panel, chat | Not covered, and it has no extension point to host them |

- Parity: the bundler and configuration of renders, in development mode. Pixels not measured.
- Extensibility: fails. A companion UI means two windows and no shared timeline, and we found no documented way to read or set the Studio's current frame from outside. For a fork, the [Remotion license](https://github.com/remotion-dev/remotion/blob/main/LICENSE.md) allows modification "for the purpose of fulfilling their custom use case or to contribute bug fixes or improvements back to Remotion" and grants no redistribution. It does not say whether a fork may ship inside an Apache-2.0 package.
- Upgrade cost: none unmodified. A fork follows every Remotion release.
- Effort: lowest for preview, timeline and render. The four missing parts have no place.
- Delay: 124 ms with state kept. Cold start 1,761 ms.
- Isolation: scene code runs in the Studio's document, on the origin of the Studio's backend.
- Install weight: 18,936 KiB.

## Decision

Option 2: a custom SPA whose preview is a separate frame compiled by Remotion's Rspack bundler.

Option 1 met the rule of the plan, with the preview page served by Vite, so the three options were compared on the ordered criteria:

- Criterion 1 separates options 1 and 2. Their pixels are identical on the fixtures, but only option 2 compiles the preview with the configuration of renders, so an import that the render would reject fails in the preview first.
- Criterion 2 removes option 3: four of the six studio parts have no place in it.
- Criterion 3 favours option 2: one upstream and no second configuration to align.
- Criterion 5 is the price: 110 ms more per save than Vite and no scene state kept. On the fixtures both stay under the 400 ms limit of the vision's feedback rule.

This refines the "Studio UI" row of ADR-0001 and contradicts none of it: the SPA is built with Vite 8 and served by Hono, and the preview uses `@remotion/player`. ADR-0001 is not superseded.

How it works:

- **Preview iframe.** An `<iframe>` served from its own loopback origin (ADR-0007). Its entry ships inside the package in `src/studio/preview/`, mounts the Player on the scenes of a video, and is compiled in the user's project by `bundle()` with the bundler configuration module that renders use. Its responses carry `Cache-Control: no-store`. ADR-0007 sets what the preview listener serves and the headers of both documents: the SPA sets `frame-ancestors 'none'`, the preview page accepts the exact SPA origin as its only ancestor, and preview subresources carry `Cross-Origin-Resource-Policy: same-origin`. The first version loads bundled assets only.
- **Preview iframe protocol.** The SPA and the preview iframe exchange a few typed `postMessage` messages. The SPA sends load with input props, seek, play and pause. The preview iframe sends ready, current frame and error. Both sides ship in the same package release, so the messages carry no version. Each sender sets the exact `targetOrigin` of the other side. Each receiver checks `event.origin`, `event.source` and the message schema, and drops anything else. A message from the preview iframe changes only what the SPA displays. It cannot run a command or approve an effect (ADR-0007), because scene code can post anything.
- **Reload.** A recursive `node:fs` watch reports changes. In the first version every change reloads the whole frame. A change in scene code calls `bundle()` again first, a change in data files does not. After the reload the SPA sends load with fresh input props and seeks to the current frame. One use case of `render` builds the input props of the preview and of the render from project files. Updating a running frame without a reload is deferred.
- **Fit with [ADR-0002](0002-organize-code-in-bounded-contexts-with-clean-layers.md).** The scene bundler and the file watcher are adapters behind ports of `render` and `project`, wired in `src/catalog/compose.ts`. `src/studio/preview/` is browser code under rule 4. `src/studio/app/` is organized by feature with glossary names, and a feature imports another only through its `index.ts`. No new bounded context.

## Consequences

### Positive

- What the preview compiles, the render compiles: one bundler configuration.
- The parity risk recorded in ADR-0001 is closed without changing its stack.
- Vite is not needed at runtime and nothing is added to a user's install.
- Scene code runs on an origin that never holds the API token (ADR-0007).

### Negative

- We build and maintain the timeline, the player controls and the frame protocol that Remotion Studio provides. Its visual editing is not available in our studio.
- Each save reloads the whole frame. The delay on a large project is unknown.
- The override depends on the name of Remotion's render entry, which a Remotion release can change.
- The Player differed from the render on 1 of 18 frames. The preview is not proof of the render; stills and the contact sheet stay the check.
- The preview runs in the user's browser, whose GPU and fonts were not measured.
- The first version of the preview loads bundled assets only (ADR-0007). A scene that loads a remote font, as the Text fixture did with `@remotion/google-fonts`, needs a local copy under `assets/`.

### Follow-up

- The scene bundler and preview frame tickets add a code path that runs project code, so they hit the risk gate.
- A test builds the preview bundle and fails when the render entry is still in it or the Player does not mount. It runs on every Remotion upgrade.
- The preview frame ticket tests the message checks: a wrong origin, a wrong source and an invalid schema are dropped, and no frame message starts a command.
- A short render test compares Player frames with `renderStill()` on the fixtures and records the accepted difference.
- Measure the rebuild delay on the first example project. Above 400 ms, show a progress state and reconsider a watch mode.
- Decide how the preview serves `staticFile()` assets without copying them on each `bundle()`.
- Find the cause of the Player difference on the slide transition.
- Check the recursive watch on Windows.
- dependency-cruiser rules for a follow-up ticket: `src/studio/preview/` joins `browser-no-node-core` and `browser-no-infrastructure`; `src/studio/app/`, `src/studio/preview/` and `src/studio/server/` do not import each other; a feature of `src/studio/app/` imports another feature only through its `index.ts`.

## Links

- [ADR-0007, local server API](0007-expose-commands-to-the-studio-through-a-loopback-api-with-a-launch-token.md)
- [Remotion bundlers](https://www.remotion.dev/docs/bundlers)
- [Remotion visual editing](https://www.remotion.dev/docs/visual-editing)
- [Vite server options](https://vite.dev/config/server-options)
