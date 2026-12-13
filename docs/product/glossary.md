# Glossary

The ubiquitous language of motion-design-studio. Code, docs, tickets and the studio use these words with these meanings only. When a concept is renamed here, it is renamed in the code.

| Term | Meaning | Context |
| --- | --- | --- |
| Project | A folder created by `init` that holds one theme, a library and several videos. | project |
| Video | One deliverable with a format, a frame rate, a script, scenes, audio and render settings. | project |
| Format | Width, height and aspect ratio of a video (16:9, 9:16, 1:1). | project |
| Brief | The contract of a video: audience, tone, length and `done_when` criteria. | script |
| Script | The ordered scenes of a video with their narration, written and approved before animation. | script |
| `script` | Command that reads and validates a video's script. | script |
| Scene | One step of the script and the TSX component that draws it. | script |
| Narration | The text read aloud in a scene. | script |
| Theme | Design tokens and sonic identity shared by every video of a project. | theme |
| Token | One named theme value: colour, font, spacing, duration or easing. | theme |
| Sonic identity | The mapping from animation events to sound effects. | theme |
| Voice | A provider voice used for narration. | narration |
| `voice` | Command that generates missing narration clips and word timings. | narration |
| `voice-align` | Command that supplies missing word timings for narration audio. | narration |
| `voice-align-install` | Command that installs Whisper and its pinned model for offline alignment. | narration |
| Narration clip | The audio of one scene's narration, with word timings when available. | narration |
| Word timing | Start and end time of each spoken word in a narration clip. | narration |
| Caption | A subtitle segment built from word timings. | narration |
| Alignment | Computing the word timings of a narration clip from its audio and its narration, when the provider returns none. | narration |
| Music bed | A music track placed under a video, with fades and volume. | music |
| Library | Music and sound-effect files the project owns, with source and license. | music |
| Music fit | A generated music bed adjusted to the video length, with trim or loops and a final fade. | music |
| Beat grid | The beat positions of a music bed, used to place scene cuts. | music |
| Sound effect | A short sound placed on a frame. | sound-effects |
| `sfx` | Command that places sound effects from the library. | sound-effects |
| `sfx-generate` | Command that generates and caches a local sound effect. | sound-effects |
| Cue | A named animation event emitted by a scene at a frame, which can trigger a sound effect. | sound-effects |
| Ducking | Lowering the music bed while narration plays. | mix |
| Loudness target | The integrated loudness a render must reach for its platform, in LUFS. | mix |
| Bake | Running a physics simulation once and storing its transforms per frame. | staging |
| Render | Encoding a video to a file (MP4, GIF). | render |
| Render job | A request queued by Studio to render a target, with an ID scoped to the current launch. | render |
| Render target | The canonical output for a render inside a project. | render |
| Render receipt | Versioned record that binds a render's project inputs to the exact exported media bytes. | render |
| `status` | Read-only command that reports the freshness of a video's pipeline steps. | project |
| Preview | The frames of a video played in the studio from project files, without encoding a file. | render |
| Still | One rendered frame saved as an image. | render |
| Contact sheet | Stills of every scene assembled in one image, used to check a video. | render |
| Check | The validations a video must pass before it is declared done. | render |
| Comment | A note pinned to a frame or a frame range for the agent to apply. | review |
| Provider | An external service that generates speech, music, sound effects, word timings or text, called with the user's key. | providers |
| Provider key | The user's API key for a provider, read from the environment or the OS keychain. | providers |
| Generation key | The hash of every input that can change a generated output: port, provider, adapter request version, take and the whole request, with the digest of the source audio for alignment. It identifies one output. | providers |
| Take | One of several outputs generated for the same request. | providers |
| Cost | The estimated price of a provider call. | spending |
| Budget | The maximum cost allowed for a project; calls beyond it are refused. | spending |
| Paid call | One logical call billed to the user: one request and its allowed retries. | spending |
| Cost ceiling | The highest cost a caller accepts for one command; a higher estimate is refused. | spending |
| Permit | The approval that `spending` issues for one call, bound to its provider, its generation key and its claim; every provider port requires it. | spending |
| Claim | The local reservation of a paid call's estimate, written before the request is sent and kept until the outcome is recorded in the ledger. | spending |
| Ledger | The record of the paid calls of a project, one line per call, written once the outcome is known. | spending |
| Spending audit journal | Append-only local record of applied spending outcomes for a project, stored in the user configuration and read with `spending-log`. | spending |
| Usage | What a provider reports having billed for a call: characters, seconds or tokens. | spending |
| `costs-settle` | Command that records an uncertain paid call in the ledger and releases its claim after a person confirms settlement. | spending |
| Command | One named operation with a public input, result and execution policy shared by the entry points that expose it. | catalog |
| Command catalog | The registry that describes commands and dispatches their invocations under a common policy. | catalog |
| Command invocation | A call to a named command with its input and caller's execution context. | catalog |
| Side effect | A command's project write, paid provider call or execution of code. | catalog |
| Confirmation | Approval of the effects of a specific command invocation, checked before those effects occur. | catalog |
| Agent session | A conversation with the user's coding agent started from the studio. | agent-bridge |
| Assistant | The built-in chat that uses the user's own LLM key. | assistant |
