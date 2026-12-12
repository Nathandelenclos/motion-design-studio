# Glossary

The ubiquitous language of motion-design-studio. Code, docs, tickets and the studio use these words with these meanings only. When a concept is renamed here, it is renamed in the code.

| Term | Meaning | Context |
| --- | --- | --- |
| Project | A folder created by `init` that holds one theme, a library and several videos. | project |
| Video | One deliverable with a format, a frame rate, a script, scenes, audio and render settings. | project |
| Format | Width, height and aspect ratio of a video (16:9, 9:16, 1:1). | project |
| Brief | The contract of a video: audience, tone, length and `done_when` criteria. | script |
| Script | The ordered scenes of a video with their narration, written and approved before animation. | script |
| Scene | One step of the script and the TSX component that draws it. | script |
| Narration | The text read aloud in a scene. | script |
| Theme | Design tokens and sonic identity shared by every video of a project. | theme |
| Token | One named theme value: colour, font, spacing, duration or easing. | theme |
| Sonic identity | The mapping from animation events to sound effects. | theme |
| Voice | A provider voice used for narration. | narration |
| `voice` | Command that generates missing narration clips and word timings. | narration |
| Narration clip | The generated audio of one scene's narration, with its word timings. | narration |
| Word timing | Start and end time of each spoken word in a narration clip. | narration |
| Caption | A subtitle segment built from word timings. | narration |
| Music bed | A music track placed under a video, with fades and volume. | music |
| Library | Music and sound-effect files the project owns, with source and license. | music |
| Beat grid | The beat positions of a music bed, used to place scene cuts. | music |
| Sound effect | A short sound placed on a frame. | sound-effects |
| `sfx` | Command that places sound effects from the library. | sound-effects |
| Cue | A named animation event emitted by a scene at a frame, which can trigger a sound effect. | sound-effects |
| Ducking | Lowering the music bed while narration plays. | mix |
| Loudness target | The integrated loudness a render must reach for its platform, in LUFS. | mix |
| Bake | Running a physics simulation once and storing its transforms per frame. | staging |
| Render | Encoding a video to a file (MP4, GIF). | render |
| Preview | The frames of a video played in the studio from project files, without encoding a file. | render |
| Still | One rendered frame saved as an image. | render |
| Contact sheet | Stills of every scene assembled in one image, used to check a video. | render |
| Check | The validations a video must pass before it is declared done. | render |
| Comment | A note pinned to a frame or a frame range for the agent to apply. | review |
| Cost | The estimated price of a provider call. | spending |
| Budget | The maximum cost allowed for a project; calls beyond it are refused. | spending |
| Command | One named operation with a public input, result and execution policy shared by the entry points that expose it. | catalog |
| Command catalog | The registry that describes commands and dispatches their invocations under a common policy. | catalog |
| Command invocation | A call to a named command with its input and caller's execution context. | catalog |
| Side effect | A command's project write, paid provider call or execution of code. | catalog |
| Confirmation | Approval of the effects of a specific command invocation, checked before those effects occur. | catalog |
| Agent session | A conversation with the user's coding agent started from the studio. | agent-bridge |
| Assistant | The built-in chat that uses the user's own LLM key. | assistant |
