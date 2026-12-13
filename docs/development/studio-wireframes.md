# Studio wireframes

Brackets mark controls. The bold action described below each wireframe gets the primary style. Names and values illustrate how real project data fits. See the [design system](design-system.md) for states and keyboard behavior.

Use coral for the active view's primary action or the confirmation action in an open dialog. Blue marks current navigation, the selected scene, the scrubber and the playhead. Pair current items with an outline or marker. Violet identifies labelled agent content. The panel, row and clip lines shown below are structural dividers. Buttons and fields retain contrasting outlines.

Home, Video, Render and Settings share a navigation rail and top bar. The bar shows the breadcrumb, **Ask the agent or run a command… ⌘K**, agent state and the budget. A spend of 240,000 USD millionths against a limit of 1,000,000 displays **$0.24 / $1.00** with a meter. The Render and Settings placeholders offer **Back to video** or **Back to Home**.

Use Geist for the Studio UI, with 20 px page titles, 16 px section headings, 14 px body text and controls, 13 px secondary labels and 11 px captions at the default root size. Use weight 400 for regular text and 600 for emphasis. Use Geist Mono with tabular figures for frame, time and cost readouts. The project Theme controls typography inside the preview.

## Project home

```text
+-----------------------------------------------------------------------+
| Launch Film / Home   [⌘K]   Agent available in Video   [Choose a video] |
+-----------------------------------------------------------------------+
| Launch Film                                                           |
|                                                                       |
| Videos                                                                |
| Launch Teaser        16:9    30 fps    Script ready   [Open video]    |
| Portrait Cut          9:16   30 fps    Needs script   [Open video]    |
+-----------------------------------------------------------------------+
```

**Continue [video title]** resumes the last explicitly opened video in this session. **Choose a video** opens the list when there is no video to resume. Each secondary **Open video** link includes the title in its accessible name. An empty project offers **Copy prompt**.

Project Home cards (MDS-73) use the per-video `studio-video-status` response for labels such as **Script ready**, **Voice stale**, or **Not rendered**.

## Video workspace

```text
+---------------------------------------------------------------------------------------+
| Launch Film / Launch Teaser             [⌘K]   Ready   $0.24 / $1.00   [Review script] |
+-----------------+---------------------------------------------------+-----------------+
| Videos          | Preview                              16:9  30 fps | Inspector       |
| [Launch Teaser] | +-----------------------------------------------+ | [Details]       |
| [Portrait Cut]  | |                  Video frame                  | | [Comments (2)]  |
|                 | +-----------------------------------------------+ |                 |
|                 | [Prev] [Play] [Next] Frame [041] Time [1.37]      | Frame 041       |
|                 | [Scrub --------------------o-------------------]  | [Add comment]   |
|                 | Timeline                             Follow [x]   |                 |
|                 | Frames           0      30  |     60       90     | [Review script] |
|                 | Scenes        [Intro] [Product        ] [End]     |                 |
|                 | Narration      /vvv\   /vvvvvvv\                  |                 |
|                 | Music          /vvv___vvvv____vvvvvvvvv\          |                 |
|                 | Sound effects               ^             ^       |                 |
|                 | Comments                    ^             ^       |                 |
+-----------------+---------------------------------------------------+-----------------+
```

**Review script** is primary when the script is the next step. Playback and seeking stay available alongside review. The inspector's Comments view shows the start and end frames, comment text and status and can open a comment at its pinned frame. A preview error replaces the frame area with its status and recovery action. The transport shows when the preview is reloading or unavailable.

The shell uses `nextStep` from `studio-video-status` to choose the primary action. Voice and music lead to the agent request, review leads to Comments and render opens the Render screen. **Review video** focuses the preview while status is loading or unavailable, or when all five reported steps are ready.

## Script review

```text
+------------------------------------------------------------------------------------+
| [Project Home] [Back to video]  Launch Teaser  [Render Queue] [Dark v] [Shortcuts] |
+---------------+----------------------------------+---------------------------------+
| Scenes        | Script                           | Preview                         |
| [Intro]       | Product                          | +---------------------+         |
| [Product]     | Intent                           | |     Video frame     |         |
|   At playhead | Show the feature in use          | +---------------------+         |
| [End]         | Narration                        | [Play]  Frame [041]             |
|               | [Make every cut count.]          |                                 |
|               | Narration clip: Stale            |                                 |
|               | [Save script]                    |                                 |
+---------------+----------------------------------+---------------------------------+
```

**Save script** is primary while there are changes. After saving, the same region shows confirmation and **Undo**. With no unsaved edits and a stale or missing narration clip, **Generate voice** is primary and opens the confirmation with the estimate. The playhead marker updates while narration edits and keyboard focus stay on the selected scene. With no script, the editor area offers an agent prompt to draft it.

## Render queue

```text
+-----------------------------------------------------------------------------+
| [Project Home]  Render Queue                           [Dark v] [Shortcuts] |
+-----------------------------------------------------------------------------+
| Video [Launch Teaser v]  File type [MP4 v]  [Advanced >]  [Start render]    |
|                                                                             |
| Video            State                    Output / Action                   |
| Launch Teaser    Rendering 48%            [Cancel render]                   |
| Portrait Cut     Queued                   [Cancel render]                   |
| Loop             Complete                 out/loop.mp4 [Copy path]          |
| Earlier take     Failed                   [View error]                      |
+-----------------------------------------------------------------------------+
```

**Start render** is primary when the selected video can render. The queue lives below the form and keeps results visible during other work. Include the video title in each **Cancel render** accessible name. An empty queue shows an icon, the title **No renders yet**, a note that renders appear here after they start, and **Back to video**. An output conflict opens the shared confirmation dialog with the exact file and replacement effect.
