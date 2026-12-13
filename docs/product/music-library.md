# Music library

Put audio files you have rights to use in `library/music/` and register each file in `library/music/library.json`. Use a project-relative path, a source and a license or rights statement. Include any credit the license requires in `attribution`. You can also record `bpm` and `mood`.

```json
{
  "$schema": "../../.schemas/music-library.json",
  "tracks": {
    "intro": {
      "file": "library/music/intro.wav",
      "source": "Recorded for this project",
      "license": "Project-owned recording",
      "attribution": "Example Studio"
    }
  }
}
```

Add the `musicBeds` array to a video's `video.json`:

```json
{
  "musicBeds": [
    {
      "trackId": "intro",
      "startSeconds": 0.5,
      "endSeconds": 6,
      "fadeInSeconds": 0.5,
      "fadeOutSeconds": 1,
      "volume": 0.6
    }
  ]
}
```

Start and end are positions on the video timeline. Each bed starts at the beginning of its source and stops at the first of its declared end, the source's end or the video's end. Use a source at least as long as the bed to hear the full fade-out. Both fades default to zero and volume defaults to 1. The volume is between 0 and 1. When fades overlap, the quieter fade determines the volume.

Automatic ducking will take effect once MDS-23 connects narration clips to the video. To configure that reduction, set `theme/tokens.json` under `$extensions.motion-design-studio.musicDucking`. The value must be between 0 and 1. The default `{ "$type": "number", "$value": 0.65 }` leaves 35% of the faded music volume while any declared narration clip plays. Overlapping clips apply the same reduction once.

The five-second example plays `studio-loop.wav` in two consecutive beds. The three-second loop is synthesized locally by `init` and covered by the project's Apache-2.0 license. Its source and license are recorded in the library.

When `init --force` finds an existing `library/music/library.json`, it reports the preserved library and leaves its tracks in place. Choose a track from that library for the regenerated example video.

Music beds use the existing video duration. A bed with no playable frame in the video is reported as an error. For an older project, create the library file using the format above, optionally without `$schema`. To refresh editor validation, copy the relevant files in `.schemas/` from a newly initialized project.
