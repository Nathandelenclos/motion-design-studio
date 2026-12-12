# Studio wireframes

Brackets mark controls. The bold action described below each wireframe gets the primary style. These templates are submitted for maintainer approval. Names and values illustrate how real project data fits. See the [design system](design-system.md) for states and keyboard behavior.

## Project home

```text
+-----------------------------------------------------------------------+
| [Project Home]  [Render Queue]                  [Dark v]  [Shortcuts] |
+-----------------------------------------------------------------------+
| Launch Film                                                           |
|                                                                       |
| Videos                                                                |
| Launch Teaser        16:9    30 fps    Script ready   [Open video]    |
| Portrait Cut          9:16   30 fps    Needs script   [Open video]    |
+-----------------------------------------------------------------------+
```

**Open video** on the selected row resumes work. Other video links stay secondary. With no videos, use the list region for “Create the first video with your agent” and **Copy prompt**.

## Video workspace

```text
+---------------------------------------------------------------------------------------+
| [Project Home]  Launch Teaser          [Render Queue] [Dark v] [Shortcuts]            |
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

## Script review

```text
+----------------------------------------------------------------------------+
| [Back to video]  Launch Teaser  [Render Queue] [Shortcuts]                 |
+---------------+----------------------------------+-------------------------+
| Scenes        | Script                           | Preview                 |
| [Intro]       | Product                          | +---------------------+ |
| [Product]     | Intent                           | |     Video frame     | |
|   At playhead | Show the feature in use          | +---------------------+ |
| [End]         | Narration                        | [Play]  Frame [041]     |
|               | [Make every cut count.]          |                         |
|               | Narration clip: Stale            |                         |
|               | [Save script]                    |                         |
+---------------+----------------------------------+-------------------------+
```

**Save script** is primary while there are changes. After saving, the same region shows confirmation and **Undo**. When there are no edits and approval is available, **Approve script** takes the primary position. The playhead marker updates while narration edits and keyboard focus stay on the selected scene. With no script, the editor area offers an agent prompt to draft it.

## Render queue

```text
+-----------------------------------------------------------------------------+
| [Project Home]  Render Queue                           [Dark v] [Shortcuts] |
+-----------------------------------------------------------------------------+
| Video [Launch Teaser v]  Format [MP4 v]  [Advanced >]  [Start render]       |
|                                                                             |
| Video            State                    Output / Action                   |
| Launch Teaser    Rendering 48%            [Cancel render]                   |
| Portrait Cut     Queued                   [Cancel render]                   |
| Loop             Complete                 [Open MP4]                        |
| Earlier take     Failed                   [View error]                      |
+-----------------------------------------------------------------------------+
```

**Start render** is primary when the selected video can render. The queue lives below the form and keeps results visible during other work. An empty queue explains that renders will appear here after they start. An output conflict opens the shared confirmation dialog with the exact file and replacement effect.
