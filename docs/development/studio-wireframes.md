# Studio wireframes

Brackets mark controls. The bold action described below each wireframe gets the primary style. Names and values illustrate how real project data fits. See the [design system](design-system.md) for states and keyboard behavior.

Use coral for the active view's primary action or the confirmation action in an open dialog. Blue marks current navigation, the selected scene, the scrubber and the playhead. Pair current items with an outline or marker. Violet identifies labelled agent content. The panel, row and clip lines shown below are structural dividers. Buttons and fields retain contrasting outlines.

Home, Video, Render and Settings share a navigation rail and top bar. The bar shows the breadcrumb, **Ask the agent or run a command… ⌘K**, agent state, the budget and a connection pill labeled Connected, Reconnecting, Expired, or Disconnected. A spend of 240,000 USD millionths against a limit of 1,000,000 displays **$0.24 / $1.00** with a meter. Render and Settings offer **Back to video** or **Back to Home**.

**Studio options** expands within the top bar and contains the Appearance selector and the Shortcuts button. The Shortcuts dialog returns focus to its button on Close or Escape, leaving the disclosure open.

Project feedback stacks at the bottom right without moving the content. Reconnect and recovery are polite. Status toasts expire after 10 seconds. Expiry, disconnect and command failures are assertive. Actions wrap at narrow widths and stay keyboard accessible in the scrollable stack. Dismiss or recover from a persistent error using **Retry** for failed refreshes or **Review latest version** for undo conflicts. When the project has never loaded, the main area shows an error state and the top bar offers **Retry**.

Use Geist for the Studio UI, with 20 px page titles, 16 px section headings, 14 px body text and controls, 13 px secondary labels and 11 px captions at the default root size. Use weight 400 for regular text and 600 for emphasis. Use Geist Mono with tabular figures for frame, time and cost readouts. The project Theme controls typography inside the preview.

## Project home

```text
+-----------------------------------------------------------------------+
| Launch Film / Home  [⌘K]  Agent available in Video   [Choose a video] |
| Connection: Connected                              [Studio options v] |
+-----------------------------------------------------------------------+
| Launch Film                                                           |
|                                                                       |
| Suggested next steps   [Generate voice · Launch Teaser]               |
| Videos                                                                |
| [16:9 placeholder]    [9:16 placeholder]     New video                 |
| Launch Teaser         Portrait Cut           [Copy prompt]            |
| Script ready          Script ready                                    |
| Voice stale           Voice ready                                     |
| Render missing        Render ready                                    |
| [Open video]          [Open video]                                    |
| Waiting for you       2 open comments   [Launch Teaser]               |
+-----------------------------------------------------------------------+
```

**Continue [video title]** resumes the last explicitly opened video in this session. **Choose a video** opens the list when there is no video to resume. Each secondary **Open video** link includes the title in its accessible name. An empty project offers **Copy prompt** as its only primary action and tells users where to paste it.

Cards keep project order and show the full title, aspect ratio, dimensions, fps and duration. They wrap into one column at 320 CSS pixels. Pipeline chips and suggestions appear as reads complete. Suggestions link to the first three actionable videos in project order and use the reported next step. A failed status read offers **Retry** beside **Open video**. Invalid files appear in diagnostics. A failed project read keeps the project-level **Retry** action.

**Waiting for you** counts open frame comments and links each affected video. It distinguishes loading, no open comments, and unavailable reads. If only some reads succeed, it labels the count partial and offers **Retry comments** for failed reads. Permission requests appear in the Video Agent panel. Home has no project-wide permission or activity feed.

## Video workspace

```text
+------------------------------------------------------------------------------------------+
| Launch Film / Launch Teaser            [⌘K]   Ready   $0.24 / $1.00   [Review script]    |
| Connection: Connected                                              [Studio options v]    |
+-----------------+--------------------------------+---------------------------------------+
| Videos          | Preview                        | Inspector                             |
| [Launch Teaser] | +----------------------------+ | [Agent] [Script] [Comments] [Details] |
| [Portrait Cut]  | |        Video frame         | | Agent request                     |
|                 | +----------------------------+ | [Review launch]                   |
|                 | [⏪] [⏮] [▶] [⏭] [⏩]  00:03.12 / 00:12.00  Frame [87]             |
|                 | ──────────●──────────────     |                                   |
+-----------------+--------------------------------+-----------------------------------+
| Timeline                                                                Follow [x]  |
| Seconds     0s              1s                  2s                 3s                |
| Comments                    [● 1]                                [✓ 1]               |
| Scenes      [Intro]         [Product                             ] [End]              |
| Narration    /vvv\           [- Product, Stale -]                                    |
| Music        /vvv///vvvv////vvvvvvvvv\                                                |
| Sound effects                ^                                    ^                  |
+---------------------------------------------------------------------------------------+
```

Below 72rem, the order is Videos, Preview and transport, Timeline, then Inspector. Inspector opens on Agent. Left, Right, Home and End select tabs, and Tab enters the selected panel. Selecting another tab keeps the current agent session and draft.

The shell's `nextStep` from `studio-video-status` determines the primary action. **Review script** selects Script and focuses its heading. **Generate voice** prepares the narration plan and focuses the Agent conversation. Music selects Agent and focuses the request field or the Agent heading. **Review comments** selects Comments and focuses its heading. A failed inspector panel receives focus on its container. **Open Render** navigates to Render. **Review video** focuses the Preview heading while status is loading or unavailable, or when all reported steps are ready.

### Agent Inspector

```text
| [Agent] [Script] [Comments] [Details] |
| You · Review the intro              |
| Agent reply · I found one edit      |
| Edit intro · Tool · Completed       |
| Agent permission · Awaiting decision|
| Edit · videos/intro/scene.tsx        |
| [Deny] [Allow once]                  |
| Voice approval · Awaiting approval  |
| Provider, scenes, paths, costs      |
| [Approve] [Cancel]                   |
| Project changes                     |
| Unstaged diff                       |
| ▸ videos/intro/scene.tsx +1 / −1     |
| Follow-up message [                ]|
| [Send message] [Stop agent]          |
```

The conversation retains permission and voice decisions in place. A file summary opens its plain-text hunks with Enter or Space. Show staged and unstaged diffs separately, then untracked files. Long paths and lines wrap at narrow widths.

The ruler, clips and comment markers share the preview playhead. The five lane labels stay visible while the tracks scroll horizontally. Tab into the tracks to scroll with the arrow keys. Press Enter or Space on a scene or marker to seek. Music uses hatching and a legend for ducking. A preview error replaces the frame area with its status and recovery action. The transport shows when the preview is reloading or unavailable.

A dashed **Stale** block stays visible for outdated narration after the preview drops the audio. It shows the scene name and frame range. The label follows the saved script and updates after Undo.

The preview bar wraps in reading order. Its icons shuttle backward, step back, play or pause, step forward and shuttle forward. Hover or tab to a button to see its action and shortcut, and press Escape to dismiss the hint. Space, J/K/L and the arrow keys act in the focused Preview transport region. Buttons, fields and the scrubber keep their native keys. The monospace readout shows the current and full duration as minutes, seconds and remaining frames. Open it to enter seconds, or edit Frame directly.

## Script review

```text
+--------------------------------------+
| [Agent] [Script] [Comments] [Details] |
| Script                               |
| > Intro                              |
| v Product  Under playhead            |
|   Narration [Make every cut count.]  |
|   Intent    [Show the feature.]      |
|   [Save scene]                       |
|   Narration clip: Stale              |
| > End                                |
+--------------------------------------+
```

The playhead opens its scene. Select any scene summary to edit it. A focused editor or a pending approval keeps the scene open as the playhead moves. Collapsing a scene preserves its draft. If a scene with a draft changes on disk or is removed, its editor stays open until the draft conflict is resolved. After saving, the editor shows confirmation and **Undo**.

The top bar shows **Review script** when the script needs attention or has an unsaved draft. When narration is next, **Generate voice ≈ $0.24** uses the live estimate. The Agent card and its shared confirmation show the provider, operation, scenes, replacement files, estimate, ceiling and remaining budget. Script shows generation progress and the outcome. **Save scene** applies to its scene.

## Render queue

```text
+-----------------------------------------------------------------------------+
| [Project Home]  Render Queue                           [Studio options v]   |
+-----------------------------------------------------------------------------+
| Video [Launch Teaser v]  Saved format: MP4                [Start render]     |
|                                                                             |
| Video            State                    Output / Action                   |
| Launch Teaser    Rendering 48%            [Cancel render]                   |
| Portrait Cut     Queued                   [Cancel render]                   |
| Loop             Complete                 out/loop.mp4 [Copy path]          |
| Earlier take     Failed                   [View error]                      |
+-----------------------------------------------------------------------------+
```

**Start render** uses the video's saved MP4 or GIF format. When rendering is unavailable, disable the action and show **Rendering unavailable**. The queue lives below the form and keeps results visible during other work. Include the video title in each **Cancel render** accessible name. An empty queue shows an icon, the title **No renders yet**, a note that renders appear here after they start, and **Back to video**. If the media or its receipt already exists, show both paths and their replacement effects in the shared confirmation dialog. On reconnect, refresh the queue and resume progress from the latest revision.

## Settings

```text
Settings                                           [Back to video]
Settings scope  (•) This computer  ( ) Project

Agent                         Providers & keys
Adapter         Codex         OpenAI        Configured · Environment
Executable      codex-acp     ElevenLabs    Not configured
Forwarded variables
MCP allowlist

Shortcuts                     Appearance
Studio and preview bindings   Color scheme [Dark v]
```

Project scope shows **Spending**, **Render defaults** per video, and **Theme**.
Cards stack on narrow screens. The scope switch supports Tab and arrow keys.
A failed scope read offers **Retry settings**. The color scheme applies immediately
and shares the saved preference with the top bar.
