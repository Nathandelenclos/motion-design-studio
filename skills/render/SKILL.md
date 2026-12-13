---
name: render
description: Render a motion-design-studio video to MP4 or GIF and report the output path and duration.
---

# Render a video

From the project root with the package installed, identify the video slug and
confirm the desired output format. The video's `video.json` sets the dimensions,
frame rate, and codec. Use `h264` for MP4 or `gif` for short loops.

The renderer executes the project's scene code and writes the video under
`videos/<video-slug>/out/`. Render projects and scenes the user trusts. The
first render may download a browser. Rendering itself has no paid provider
step. Ask the user before requesting any separate paid asset generation.

```sh
npm exec --offline -- motion-design-studio render "$video_slug" --json
```

Use `--subtitles burn` for theme-styled captions in the video, `--subtitles srt`
for a separate SRT beside the video, or `--subtitles both` for both outputs.

```sh
npm exec --offline -- motion-design-studio render "$video_slug" --subtitles both --json
```

MP4 exports normalize the final mix. Set `render.loudnessPreset` in
`video.json` to `youtube` (default, −14 LUFS), `ebu-r128` (−23 LUFS), or
`podcast` (−16 LUFS). Each preset caps true peak at −1 dBTP. If a single
gain cannot meet both targets, the peak ceiling takes priority and a result
more than 1 LU below the target includes a warning with the measured loudness. GIFs have
no audio. The `check` command reports the mix before the export gain.

To override the preset for one export, run:

```sh
npm exec --offline -- motion-design-studio render "$video_slug" --loudness-preset podcast --json
```

A narrated scene lasts through the end of its audio clip, rounded up to a
frame. Word timestamps synchronize cues and animations within that scene.
Without timestamps, the renderer spaces words evenly across the narration clip
or the script's target duration and reports the estimate. A scene component
receives `wordTimings` in scene-local seconds. To start an animation on a word,
find its `startSeconds` and compare it with `useCurrentFrame() / fps`.

Report the returned `path`, `durationSeconds`, and `subtitlesPath` when present.
Include any timing warnings. If the render fails, report the diagnostic and the
relevant scene or setting when the command identifies one. For Remotion rendering
and troubleshooting, follow [Remotion Render](../remotion-render/SKILL.md)
when the skill is installed.

## Fit a music bed

Run `motion-design-studio music-fit <video> --track <track-id> --mode loop --boundary bar --json`.
Use the returned object in `musicBeds` in the video's `video.json`, replacing the previous
placement for that track. Copy its volume and extra fade settings if you want to keep them. Keep the generated WAV under `library/music/`. Use
`--mode trim` to end an excerpt at a beat or bar, or `--boundary beat` for shorter loop
intervals. Fits use the library BPM when supplied and estimate a steady tempo otherwise.
Optional `beatOffsetSeconds` is the first downbeat and `beatsPerBar` defaults to four.
If no beat is found, the command warns and uses trim and fade, padding a short track with silence.
Sources and fitted videos can be up to ten minutes long. Source files can be up to 256 MiB.
A duration or FPS change makes the fit
stale. Run `status <video> --json` to see which fit needs regeneration and apply the new bed.
Refit after changing the source or its beat metadata.
