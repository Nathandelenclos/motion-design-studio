# Studio design system

Use this guide for the studio shell, preview, timeline, comments, script and render queue. The [wireframes](studio-wireframes.md) show how these parts fit together. Use the [product glossary](../product/glossary.md) for user-facing terms.

## Implementation

- **Component library:** studio-owned React components built on semantic HTML. Use native buttons, links, fields, disclosures, progress indicators and modal dialogs. Keep V1 forms hand-written and call commands through the typed studio client.
- **Animation library:** browser CSS transitions. Keep styles in local, linked stylesheets. Declare the tables below as CSS custom properties when building the shell and consume them in components. Use classes and data attributes for state and appearance. Set dynamic timeline and playhead geometry through the CSSOM with React's `style` prop. CSP allows these property updates without `unsafe-inline`. [CSP style-src reference](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/style-src)
- **Preview:** use the separate-origin iframe and typed messages. The studio owns transport controls and job state. Reload the frame on an accepted file change and seek to the frame shown before the reload, clamped to the new video length, when the new preview is ready. Keep focus in the shell. Treat script text, comments, agent output and frame messages as text. [Studio architecture](../adr/0006-host-the-studio-in-a-custom-spa-with-a-preview-compiled-by-rspack.md) · [Local API and CSP](../adr/0007-expose-commands-to-the-studio-through-a-loopback-api-with-a-launch-token.md)

## Layout and hierarchy

The viewport-height shell has a left rail for Home, Video, Render and Settings. On narrow screens the rail sits above the top bar. The top bar shows the project and screen or video, the command palette trigger, the agent state, the budget and the primary navigation or focus action. An empty Home keeps **Copy prompt** in the empty state. The **Studio options** disclosure expands within the top bar and contains **Appearance** and **Shortcuts**. Closing the Shortcuts dialog, including with Escape, returns focus to **Shortcuts** inside the open disclosure. Dividers mark the shell boundaries. The video workspace keeps its preview, transport, timeline, script and inspector. Preserve the video's aspect ratio with letterboxing and put controls on solid studio surfaces.

The connection pill shows **Connected**, **Reconnecting**, **Expired**, or **Disconnected** as text. The first connection is silent. Reconnecting and reconnection use the polite status region. Expiry, disconnect and command errors use the assertive alert region. Both regions are mounted before feedback arrives and announce changes without including the action labels.

Connection, project-read, Appearance, and Undo notifications stack at the bottom right. The stack wraps messages and actions at narrow widths and scrolls when it reaches half the viewport height. Errors stay until dismissed or recovered. **Retry** is the sole primary top-bar action if the project has never loaded and moves to the notification for refresh failures. **Review latest version** refreshes the affected document and opens its video. Announcements leave focus in place. If a focused notification disappears, focus moves to **Studio options** or the recovery destination.

The top bar calls `readBudget()` on startup, after project changes and reconnects, and when an agent run finishes. Format the recorded spend and limit in dollars. A positive limit uses a meter capped at 100%, with actual spend in the readout. Show **No budget set** for a null limit, **$0** for a configured zero limit and **Budget unavailable** if the read fails. Open reservations count toward spending authorization separately.

At `--layout-wide` (72rem), place Videos, Preview with transport and Inspector in three columns. Use `--layout-nav` and `--layout-inspector` for the side columns and give Preview the flexible width. Timeline spans all three columns below. The breadcrumb contains the video page heading.

Under that width, stack Videos, Preview with transport, Timeline and Inspector in reading and keyboard order. Let panels and controls wrap. At 320 CSS px, keep page controls within the viewport and confine horizontal scrolling to the timeline tracks.

The Inspector opens on Agent, with Script, Comments and Details available. The selected tab is the only tab stop in the list. Left and Right wrap, and Home and End go to the first and last tab. All four keys select immediately. Tab enters the selected panel. Hidden panels preserve local state, including the agent session. File changes preserve the active tab and focus. Opening a video starts on Agent. See the [WAI-ARIA tabs pattern](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/).

Give each screen one coral primary action for the next available step. In an open modal, use its primary action. Place secondary actions close to the objects they affect. Use type weight and spacing to group content and keep advanced settings in a labeled disclosure.

| Token | Value | Use |
| --- | --- | --- |
| `--layout-wide` | `72rem` | Shell breakpoint. Mirror the value in the CSS media query |
| `--layout-nav` / `--layout-inspector` | `13rem` / `19rem` | Wide shell side columns |
| `--layout-content` | `68rem` | Maximum reading width for project home and queue |
| `--space-1` through `--space-8` | `0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4rem` | From label gaps to separation between regions |
| `--radius-sm` / `--radius-md` / `--radius-lg` | `0.25rem` / `0.5rem` / `0.75rem` | Controls, panels, dialogs |
| `--shadow-menu` / `--shadow-dialog` | `0 4px 12px rgb(0 0 0 / 20%)` / `0 12px 32px rgb(0 0 0 / 32%)` | Transient surfaces. Keep panel boundaries readable without shadows |
| `--target-min` / `--target-touch` | `1.5rem` / `2.75rem` | At least 24 × 24 CSS px, 44 × 44 for coarse pointers at the default root size |
| `--focus-width` / `--focus-offset` | `2px` / `2px` | Visible ring outside the control, on the surrounding surface |

### Type and icons

Studio serves the upright variable faces for Geist and Geist Mono locally. They support weights 100 through 900 and use `font-display: swap`. The project Theme controls typography in the scene preview and rendered video. See [ADR-0017](../adr/0017-vendor-geist-and-geist-mono-for-the-studio-ui.md).

| Token | Value |
| --- | --- |
| `--font-ui` | `Geist, system-ui, sans-serif` for editor text |
| `--font-time` | `"Geist Mono", ui-monospace, monospace` with tabular figures for frames, time and costs |
| `--text-caption` | `0.6875rem` (11 px) for captions and timeline ticks |
| `--text-label` | `0.8125rem` (13 px) for secondary labels and controls |
| `--text-body` | `0.875rem` (14 px) for body text, default controls and subsection headings |
| `--text-heading` | `1rem` (16 px) for section headings |
| `--text-title` | `1.25rem` (20 px) for page titles |
| `--weight-normal` / `--weight-strong` | `400` / `600` |
| `--leading-body` / `--leading-heading` | `1.5` / `1.25` |
| `--icon-size` / `--icon-stroke` | `1rem` / `1.75` units on a 24-unit view box |

Pixel equivalents assume a 16 px root. Use 400 for regular text and 600 for emphasis and headings.

Use local outline icons inheriting the surrounding colour. Use familiar symbols for play, pause, step and search. Put text on commands with consequences, such as **Cancel render**. Include the video title in the accessible name of each repeated **Open video** or **Cancel render** control. An icon-only control needs an accessible name and a visual hint available on hover and focus. Hide icons from assistive technology when the control already has a name.

### Colour

Studio chrome uses its own tokens. The project's Theme applies to the video. Default the studio appearance to Dark on first use and offer Light and System in the studio menu. System follows `prefers-color-scheme`. Read and save the appearance in user configuration through the local API because the studio origin's port changes on each launch. The implementing ticket adds a studio-allowlisted catalog command that reads and writes only the appearance in user configuration. Keep native controls in the same colour scheme.

| Token | Dark | Light | Role |
| --- | --- | --- | --- |
| `--color-canvas` | `#121318` | `#f5f6fa` | Studio background |
| `--color-panel` | `#1a1c22` | `#ffffff` | Panels, controls and preview surround |
| `--color-raised` | `#23262e` | `#eceff6` | Raised and hover surfaces |
| `--color-selected` | `#2c3142` | `#e5e9fb` | Selected rows and blocks |
| `--color-text` | `#eef0f4` | `#171c2b` | Main text and functional icons |
| `--color-muted` | `#a3a9b8` | `#4c5671` | Secondary and disabled labels, ruler ticks and ducking hatching |
| `--color-divider` | `#2b2f39` | `#d8dce6` | Structural lines around panels, rows and clips |
| `--color-border` | `#858fa9` | `#66708a` | Control outlines |
| `--color-primary` | `#ff7a5c` | `#a8321b` | Coral fill for the active view's primary action |
| `--color-primary-hover` | `#ff927a` | `#8a2816` | Enabled primary hover fill |
| `--color-on-primary` | `#1a0f0b` | `#ffffff` | Label and icon on a primary fill |
| `--color-selection` | `#8ea2ff` | `#334cb4` | Blue selection indicator or fill, scrubber and playhead |
| `--color-selection-hover` | `#b3c0ff` | `#26398f` | Hover colour for interactive selections |
| `--color-on-selection` | `#141a37` | `#ffffff` | Label and icon on a solid selection fill |
| `--color-agent` | `#b9a6ff` | `#5d3cb7` | Violet text, indicator or fill for labelled agent content |
| `--color-agent-hover` | `#d6ccff` | `#4a2b9d` | Hover colour for interactive agent content |
| `--color-on-agent` | `#1a0f2e` | `#ffffff` | Label and icon on a solid agent fill |
| `--color-agent-surface` | `#211d33` | `#f0eafe` | Tint behind labelled agent output, attributed results and permission content |
| `--color-focus` | `#ffcf76` | `#7a3d00` | Focus ring against the surrounding surface |
| `--color-success` | `#89e0b0` | `#17613d` | Complete or resolved |
| `--color-warning` | `#ffd082` | `#7b4200` | Stale or awaiting attention |
| `--color-danger` | `#ffabb5` | `#a42b42` | Error or destructive action |
| `--color-info` | `#9ad8ff` | `#175a85` | In progress or informational |

Require at least 4.5:1 for text, including secondary and disabled labels. Check each `on-*` token against both fills for its role. Require at least 3:1 for control outlines, focus rings, fill edges, selection indicators, scene control markers, waveforms and ducking hatching against adjacent colours. Structural dividers carry no required information. Test in Dark, Light and System with a light preference.

Keep the focus ring offset from filled controls. Pair colour with an outline or marker and current-state semantics for selection. Use neutral, underlined inline links. Use the existing labels to identify agent content and retain the standard control styles for requests and human decisions. Keep warnings and errors distinct with their status colours and text.

Timeline labels use neutral text. The accents mark lane edges, clips, waveforms and comment markers.

| Lane | Token | Dark | Light |
| --- | --- | --- | --- |
| Scenes | `--color-border` | `#858fa9` | `#66708a` |
| Narration | `--color-selection` | `#8ea2ff` | `#334cb4` |
| Music | `--color-track-music` | `#2dd4bf` | `#11665d` |
| Sound effects | `--color-warning` | `#ffd082` | `#7b4200` |
| Comments | `--color-track-comments` | `#f2a0cb` | `#8c3468` |

### Motion

| Token | Value | Use |
| --- | --- | --- |
| `--duration-instant` | `0ms` | Reduced motion |
| `--duration-feedback` | `80ms` | Button and selection feedback |
| `--duration-enter` / `--duration-exit` | `160ms` / `120ms` | Temporary UI entering or leaving |
| `--ease-enter` / `--ease-exit` | `cubic-bezier(0.2, 0.8, 0.2, 1)` / `cubic-bezier(0.4, 0, 1, 1)` | Ease out on entry, ease in on exit |

Keep transitions under 300 ms. Transition opacity or transforms to clarify an interaction and keep layout steady. In the shared CSS reset, apply the instant duration to nonessential animation and transitions under `prefers-reduced-motion: reduce`, using `!important` at that boundary, and force instant scrolling. Use static progress feedback. Playback is user-initiated and remains available.

## Components and states

| Level | Components | Status | States and behavior |
| --- | --- | --- | --- |
| Primitives | Button, link, field, label, icon, status | Experimental | Default, hover, pressed or selected as applicable, focus-visible and unavailable. Give unavailable actions a nearby reason and recovery when possible. Keep status text readable |
| Control groups | Frame/time entry, transport, field with error, comment marker, job progress, empty state | Experimental | A shared label and adjacent feedback. Fields show invalid input and preserve the draft. Transport shows playing, paused or unavailable. Progress shows a value when known, otherwise a textual phase. Comment marker: open, resolved, selected, focus-visible |
| Regions | Video list, preview with transport, timeline, inspector, script form, render job list, confirmation dialog, command palette | Experimental | Reuse header, content and action slots where regions share a layout. Each data region shows initial loading, ready, empty and recoverable error. Pending writes, stale data and reconnecting jobs have their own labeled states |
| Region | Studio rail | Experimental | Home, Video, Render and Settings are always available. The active link marks the current page. Video opens the most recently viewed video if it is still listed, or the chooser |
| Region | Studio top bar | Experimental | Breadcrumb follows the current screen or video. The primary action follows the current pipeline step and keeps its label during a status refresh. Loading and empty Home have no header action. A startup project read error offers Retry |
| Region | Studio notification stack | Experimental | Fixed at the bottom right. Announces status politely and errors assertively. Status toasts expire after 10 seconds. Errors stay until dismissed, replaced, or resolved. Actions wrap and remain keyboard reachable |
| Status | Connection pill | Experimental | Shows Connected, Reconnecting, Expired, or Disconnected in text |
| Control group | Studio options disclosure | Experimental | Expands within the top bar to reveal Appearance and Shortcuts. Closing the Shortcuts dialog returns focus to its button inside the open disclosure |
| Control group | Budget gauge | Experimental | Shows loading, unavailable, spent without a limit, spent with a zero limit, or spent with a meter for a positive limit. Unavailability is announced as a status. The meter caps at 100% and the amount shows the actual spend |
| Templates | Project home, video workspace, script review, render queue | Experimental | Use the same placement and labels for the same action at each scope. See the [wireframes](studio-wireframes.md) |
| Region | Timeline | Experimental | Scene and marker buttons seek when the preview is ready. The current scene has an underline. Comments pinned to the same start frame share a marker with a count and an open, resolved or mixed shape. Audio clips show a `--space-5` waveform or report its loading or unavailable state. A dashed block labelled **Stale** marks outdated narration. Music uses hatching and a text legend for ducked frame intervals |
| Screen examples | Populated project and video, empty project, empty script and render queue | Experimental | Exercise a 200-character video title, long localized labels, empty lists and 100-item lists before marking a component stable. Exercise these command palette states: match, no match with Clear search, reopen with an empty query |
| Region | Agent conversation | Experimental | The labelled log stays mounted across Inspector tabs. A reply groups streamed chunks by turn. Tool steps and permission decisions update in place |
| Control group | Agent permission, Studio voice approval and project changes | Experimental | Use padded cards with text states. Agent cards use the violet surface, and Studio voice approval uses the raised surface. A permission decision stays visible after its buttons disappear. Voice approval opens the shared dialog. File disclosures show the source, path and line counts |

Use this guide as the component reference. All components listed above are experimental. Keep states with their component and mark new patterns experimental until exercised in a screen and checked in both Light and Dark appearances.

## Interaction

- **Feedback:** show a pressed state, pending label or other visible acknowledgement within 100 ms. At 400 ms show a loading or progress state in the affected region. For voice and render jobs, show phase, progress when known, cost or ceiling when applicable and **Cancel** when supported. Distinguish cancellation requested, canceled and outcome uncertain. Reconnect and refresh status before offering another attempt on an uncertain job. An uncertain paid call is offered again only after a person settles it with `costs-settle` (ADR-0008). Keep success and error messages near the last action. Announce meaningful state changes without reading every frame or progress tick.
- **Empty states:** show an icon, a title naming what is missing and one next step. For work owned by the agent, offer **Copy prompt** with the video or project context. A successful copy gives immediate feedback. Reserve images for explaining a layout or action.
- **Edits and undo:** drafts stay editable on validation errors and conflicts. Saving the script or adding or resolving a comment overwrites the corresponding project file when it already exists. Follow [ADR-0009](../adr/0009-define-commands-once-in-the-catalog.md#dispatch-and-confirmation). Show the file in the dialog and ask the person in the studio to confirm the overwrite. After saving script text, comments or render settings, offer **Undo** next to the success message and in the palette. Undo uses the same revision-checked command path and confirmation rules as any other write. If the file changed on disk, keep the draft, explain the conflict and offer to review the latest version. Undo covers the studio's project edits. A billed call remains billed.
- **Timeline and comments.** A seconds ruler and a shared playhead align with Comments, Scenes, Narration, Music and Sound effects. On long videos the ruler skips whole seconds to keep the ticks readable. Labels stay visible while the tracks scroll. Tab into Timeline tracks and use the arrow keys to scroll, or tab to a scene or comment marker and press Enter or Space to seek to its first frame. Clip labels and marker descriptions give exact frame ranges. Follow playhead starts enabled and pauses during playback while keyboard focus is inside the tracks. Use Frame in the preview transport for exact positioning.
- **Stale narration.** A saved script change can make a recorded clip stale. Keep its known placement while the preview refreshes, then show its Stale block over the current scene interval if the preview drops the clip. This block shows the scene name and frame range and has no waveform or seek action. Empty narration has its own message. Saving, undoing or editing the file refreshes the state from the saved script.
- **Script review:** show one disclosure per scene. The scene under the playhead opens automatically, and its summary identifies it as **Under playhead**. A stale narration status appears below the disclosure, even when the scene is collapsed. Open or close a scene with click, Enter or Space. Playhead changes keep the focused editor and pending approvals open. Collapsing a scene keeps its draft and conflict recovery. Use the script write command so the project's key order stays stable.
- **Render queue:** distinguish queued, rendering, cancel requested, canceled, failed and complete. Show the project-relative output path and offer **Copy path** when available. When the queue reports that rendering is unavailable, show **Rendering unavailable** and disable **Start render**. Show the selected video's saved MP4 or GIF format. Ask for confirmation before replacing either the media or its receipt, and list both paths in the dialog. After reconnecting, refresh the queue and keep the latest revision if progress arrived first.
- **Agent conversation:** announce pending decisions without reading each reply fragment. Focus the first pending card heading if focus is in the visible log or composer. While another tab is selected, announce the request and preserve focus. Wrap paths, actions and diff lines. Show additions and removals with line prefixes and list untracked files separately. Keep notices for prior edits, uncertain attribution and unavailable text diffs.

### Settings

Settings groups read-only values into cards with a native **Settings scope**
radio group. **This computer** shows Agent, Providers & keys, Shortcuts and
Appearance. Agent shows recognized adapter and executable names, forwarded
variable names and the MCP allowlist. It distinguishes missing and invalid
settings. Providers show **Configured · Environment** or **Not configured**.
Presence describes local configuration.

**Project** shows Spending in USD, per-video Render defaults (size, frame rate
and codec from `video.json`), and Theme (background, text and sound count from
the theme files). Spending distinguishes an unset budget, a zero limit and an
unavailable read. Render defaults show an empty state when there are no videos.
Theme distinguishes missing from invalid files.

Use **Loading settings…** during a scope read and **Settings unavailable.** with
**Retry settings** on failure. Appearance offers Dark, Light and System through
the shared Studio preference and applies the saved value immediately.

### Video pipeline status

Use **Ready** for `fresh`, **Stale** for `stale`, and **Missing** for `missing`. Labels can name the stage, such as **Script ready**, **Voice stale**, or **Not rendered**.

Request `studio-video-status` for the open video on demand. Receipt verification can hash source and media files. The response reports script, voice, music, review and render in that order. A stage is missing if any item is missing. Otherwise it is stale if any item is stale. The primary action uses `nextStep` to navigate or focus a control. When `nextStep` is null, those five stages are ready. Captions, timing, physics and ducking can still be stale.

Home shows video metadata immediately and fills in pipeline chips and next steps as status reads complete. Ready uses the success token, stale uses warning and missing uses muted text on a raised surface. Every chip also names the stage and its state. Keep Open video available during loading and errors, and offer Retry beside a failed read. The top bar owns the primary action for a populated Home. The New video card uses a secondary Copy prompt with adjacent feedback. In a valid empty project, Copy prompt becomes the only primary action.

Home shares two read slots between pipeline status and frame comments. Successful project refreshes and comment revisions replace queued work. Pending reads fill the page progressively and failed reads offer an explicit retry. The Waiting for you summary counts only open comments, labels partial counts, and points to the Video Agent panel for permission requests. The summary has no permission count or agent activity data.

### Confirm exact effects

Use a labeled modal dialog when the catalog returns `confirmation-required`. For paid branches request `estimateOnly` through the catalog. Show the command's safe effect summary in plain language. For overwrites, identify the project or video and each project-relative target and its observed revision. For paid calls, show the provider, operation, affected content, estimate and accepted ceiling in the same currency, with remaining budget when supplied. If both effects apply, show them together.

For example, **Replace narration clip and spend up to $0.24** can show that the command sends Scene 2 narration to a named provider, replaces the listed narration file and is estimated at $0.24 USD. Use live data from the catalog in production. A free cache hit skips paid-call approval, and an overwrite or replacement of paid audio still follows the corresponding confirmation policy. If the estimate is unknown or the budget is insufficient, explain the refusal with the available cost and budget details and leave execution unavailable.

Put initial focus on **Cancel**. Enter activates only the focused button. Confirming sends the catalog approval through the studio API and the agreed ceiling as `maxCost`. Changed inputs, targets or revisions, or an estimate above the ceiling, require a fresh summary and confirmation. Cancel and Escape dismiss the dialog before a side effect. On close return focus to the trigger, or its nearest logical replacement. [Approval and spending policy](../adr/0009-define-commands-once-in-the-catalog.md#dispatch-and-confirmation)

Voice generation uses one confirmation for the whole narration plan. The top bar shows the live quote on **Generate voice** when narration is next and the script has no unsaved draft. Selecting it requests a Studio challenge and opens the Agent log. **Approve** opens the shared confirmation dialog. Closing the dialog returns focus to the card heading. Cancel and Escape discard the challenge. Expired or changed approvals require a fresh quote. The card records the approval outcome, while Script shows budget refusals, invocation progress and generation results. Only the Studio voice flow can create or submit the challenge. [Studio voice approval](../adr/0020-confirm-studio-voice-generation-once-per-narration-plan.md)

### Keyboard and focus

| Input | Action |
| --- | --- |
| Tab / Shift+Tab | Move in reading order, starting with **Skip to main content** |
| Space | Play or pause when focus is in the preview transport shortcut region |
| J / K / L | Shuttle backward, pause, or shuttle forward in the same region. The implementing ticket must add a typed playback-rate message to the [ADR-0006 iframe protocol](../adr/0006-host-the-studio-in-a-custom-spa-with-a-preview-compiled-by-rspack.md) |
| Left / Right | Step one frame in the same region |
| Ctrl+K / Cmd+K | Open the command palette with its search focused |
| Ctrl+Z / Cmd+Z | Undo the last Studio edit outside editable fields |
| Escape | Close the active dialog or palette and restore focus to the trigger |

Make the named preview transport region focusable for playback shortcuts. Let focused fields, range inputs and buttons retain native key behavior. Give every shortcut a control or command palette action as a pointer and keyboard alternative. List shortcuts together in a help sheet. Provide a visible path from the timeline and iframe to the surrounding controls. Keep the iframe titled and test Tab entry and exit. Set the document language, use landmarks and ordered headings, and associate field labels and error text with their inputs. Give informative images equivalent alt text and decorative images empty alt text. Use modal dialog semantics to make the background inert, and contain focus only while the dialog is open. Make status announcements polite except for errors that require immediate attention.

The preview bar groups Shuttle backward, Previous frame, Play/Pause, Next frame and Shuttle forward, followed by the timecode disclosure and editable Frame field. Wrap in that order. Each icon has a named native button with a hint on hover or keyboard focus. Escape hides the hint and keeps focus on the button. Buttons are disabled while the preview loads, reloads or fails. Keep the native Scrub slider below the bar and announce playback or availability changes in the status.

Show current and total time as `MM:SS.FF / MM:SS.FF` in Geist Mono with tabular figures. Use the active frame rate to count whole seconds and remaining frames, with at least two frame digits. The total uses the full duration, and seeking stops at the last playable frame. Open the timecode disclosure to enter seconds. The Frame field uses the same monospace figures.

## Checks for studio tickets

Run these checks in CI as each screen is delivered. Use isolated fixtures and fake providers. Find controls by role and accessible name, assert on observable results and use conditions instead of fixed waits.

| Check | What must pass |
| --- | --- |
| Axe in Playwright | Run on the four delivered screens in both Light and Dark appearances, including empty and error states and open dialogs. Fail on WCAG A/AA violations. Audit the studio-owned preview document separately |
| Keyboard workflows | Open a video, play, pause, seek by frame, select a timeline scene, save and undo an edit, visit resolved comments, and cancel a confirmation without an effect. Check visible focus, native typing behavior, modal containment and focus restoration |
| Token contrast | Evaluate every permitted pair in the colour section and new state-specific pairs in both Light and Dark appearances. Require 4.5:1 for text, including secondary labels, and 3:1 for essential graphics, control boundaries and focus against adjacent surfaces |
| Reduced motion and reflow | Emulate reduced motion and verify that the UI still communicates changes without transitions or smooth scrolling. Check 200% zoom and 320 CSS px reflow, no obscured focus and equivalent narrow-layout controls |
| Confirmation and recovery | Use a fake paid provider. Canceling leaves files and calls untouched. Confirmed cost and target match the invocation. Exercise zero and unknown estimates, budget refusal, revision conflicts, updated quotes and reconnecting jobs |

Review keyboard and screen-reader behavior manually as well as running automation. The contrast thresholds, visible focus, target size and reflow requirements follow [WCAG 2.2](https://www.w3.org/TR/2023/REC-WCAG22-20231005/).
