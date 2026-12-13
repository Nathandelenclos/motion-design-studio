# Examples

| Project | Demonstrates | Subtitle mode |
| --- | --- | --- |
| [Rain to river](rain-to-river/) | 2D animation and cached narration | `srt` |
| [Signal speaker](signal-speaker/) | Three.js camera motion, a fitted music bed and a frame-timed sound effect | WebVTT for music and sound |
| [Sunset at seven](sunset-social/) | A vertical social clip with cached narration | `both` |

After installing the repository's locked dependencies and running `pnpm build` at the root, open a project with the local CLI:

```sh
cd examples/sunset-social
node ../../dist/main.mjs studio
```

The project's video slug matches its folder name. Use `render <slug>` with the subtitle mode above for the narrated examples and without a subtitle flag for Signal speaker. The documentation workflow renders all three and publishes the MP4s, posters, and caption tracks. It runs `music-fit signal-speaker --track pulse --mode loop` in a temporary project and uses the returned bed for the gallery render.

The narrated examples use OpenAI's AI-generated Marin voice. The adjacent cache records contain word timings aligned locally with Whisper and the usage reported by OpenAI. The narration cache requires PCM WAV. The clips use 16 kHz, 8-bit mono with enough trailing silence to give the visuals three seconds. The music and chime are generated sine tones stored as MP3. The video settings explicitly select the YouTube loudness preset.

## Editor schemas

After building the CLI, run these commands from the repository root to generate the schemas for this checkout and copy them into the example projects:

```sh
schema_dir="$(mktemp -d)"
node dist/main.mjs init "$schema_dir/schema-project" --no-install
for project in rain-to-river signal-speaker sunset-social; do
  cp -R "$schema_dir/schema-project/.schemas" "examples/$project/"
done
```
