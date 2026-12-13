# ADR-0011: Synthesize OpenAI narration over the Realtime API on Node's built-in WebSocket

Date: 2026-12-13

## Status

Proposed

Extends [ADR-0008](0008-call-providers-through-narrow-ports-with-user-held-keys-and-a-guarded-paid-call.md), which stays in force. Where the two differ for a WebSocket call, this ADR applies.

## Context and problem

ADR-0008 planned `OpenAiSpeechSynthesizer` on `POST /v1/audio/speech`. OpenAI shuts down `tts-1`, `tts-1-hd` and `gpt-4o-mini-tts` on 2027-01-06 and names `gpt-realtime-2.1-mini` on the Realtime API as the replacement, which `/v1/audio/speech` does not serve ([text to speech guide](https://developers.openai.com/api/docs/guides/text-to-speech)). The maintainer refused a temporary `tts-1` adapter on MDS-23.

ADR-0008 guards one kind of call: an HTTP request sent through an injected `fetch`, priced before it leaves. A Realtime call is a WebSocket session with several client events, priced in tokens that the provider reports at the end. ADR-0008 does not say how a permit binds to a session, what bounds the cost, or which outcome a dropped socket has.

Facts read in the OpenAI documentation on 2026-12-13 (Context7 and developers.openai.com, see Links):

- The endpoint is `wss://api.openai.com/v1/realtime?model=<model>`, authenticated with `Authorization: Bearer` in the opening handshake.
- `session.update` sets `output_modalities` (`["audio"]` or `["text"]`, never both), `instructions`, `audio.output.voice`, `audio.output.format` and `max_output_tokens`, an integer from 1 to 4,096 or `inf`. The server answers `session.updated` with the effective configuration.
- `response.create` triggers inference. With `conversation: "none"` and an `input` array, the response uses only the items given.
- Audio arrives as base64 in `response.output_audio.delta`. The format `{"type":"audio/pcm","rate":24000}` is mono signed 16-bit little-endian PCM at 24 kHz. Audio output always comes with a text transcript.
- `response.done` is always emitted, with a status (`completed`, `cancelled`, `failed`, `incomplete`) and a `usage` object that "will correspond to billing": input and output tokens, split into text, audio and cached.
- An assistant audio token is 50 ms of audio. A session lasts at most 60 minutes.
- `gpt-realtime-2.1-mini` costs, per million tokens: text input $0.60, cached text input $0.06, text output $2.40, audio output $20.00. One minute of audio is 1,200 audio tokens, so $0.024. `tts-1` cost $15 per million characters, about $0.0135 per minute at 900 characters per minute (our assumption).
- Built-in voices: `alloy`, `ash`, `ballad`, `coral`, `echo`, `sage`, `shimmer`, `verse`, `marin`, `cedar`.

Facts about Node's global `WebSocket` (undici):

- It is stable since Node 22.4.0, and `engines` requires 22.12.0.
- Its second argument accepts a `WebSocketInit` object with `headers`, an undici extension absent from browsers ([undici docs](https://github.com/nodejs/undici/blob/main/docs/docs/api/WebSocket.md)).
- A probe on Node 25.8.0 against a local raw TCP server showed three things. The `Authorization` header and the query string reach the server. A 302 answer fails the connection and the redirect target receives nothing, as the WHATWG handshake requires (redirect mode `error`). A 401 answer gives an `error` event with no status, message or body.
- Not probed on Node 22.12: the container run did not complete.

Unknown: rate limits for this model on a user's tier, whether a response closed before `response.done` is billed, and how reasoning tokens count (the model page lists reasoning token support).

Out of scope: ElevenLabs (MDS-24), word timings (MDS-45), custom voices, splitting a long narration into several calls, and any other Realtime use.

## Decision criteria

1. OpenAI narration works after 2027-01-06.
2. The guarantees of ADR-0008 hold on the new transport: the key reaches the handshake header and nothing else, no generation starts without a permit, and no rerun or retry pays twice.
3. The cost is bounded before the call by a number the provider enforces, and the ledger records what the provider reports.
4. No new dependency, on Node 22.12 and later.
5. Adapter and transport are testable with no network.

## Considered options

### Temporary `tts-1` adapter on `/v1/audio/speech`

It fits ADR-0008 unchanged and prices by character. It stops working 24 days after this ADR and would still need a full review and a migration (criterion 1 fails).

### Realtime API through the `ws` package or the `openai` SDK

Both expose the HTTP status of a failed handshake, so a rejected key is told apart from a network failure. Each adds a runtime dependency (criterion 4 fails), and the SDK opens its own socket outside the guarded transport unless it is wrapped (criterion 2).

### Realtime API through Node's built-in `WebSocket`

No dependency, custom headers and no redirect following. A failed handshake is opaque, so the status must be found another way. The `headers` option is an undici extension, not a web standard.

## Decision

`OpenAiSpeechSynthesizer` calls `gpt-realtime-2.1-mini` on the Realtime API through Node's global `WebSocket`, behind a second guarded primitive of `providers`. One permit pays for one socket and one response.

### Session

1. Open the socket and wait for `session.created`.
2. Send `session.update`: type `realtime`, `output_modalities: ["audio"]`, output format `audio/pcm` at 24,000 Hz, the voice, the instructions, `max_output_tokens`, no tools and no turn detection.
3. Wait for `session.updated` and check that it echoes the model, modality, format, voice and token cap that were asked. Otherwise close without starting.
4. Send one `response.create` with `conversation: "none"` and one user message holding the narration as `input_text`.
5. Collect `response.output_audio.delta` until `response.done`, then close.

The instructions are a fixed text of the adapter that tells the model to read the user message word for word, in the request's language, followed by the delivery instructions of the request when it has some.

### Transport rules

- `providers` adds a guarded socket next to the guarded `fetch`. `compose.ts` passes the adapter a function `(permit, generationKey) => socket`. The transport receives the `WebSocket` constructor by injection, and an architecture test restricts the global `WebSocket` to it.
- Before it reads the key, the transport checks the permit as in ADR-0008 and consumes it, and checks that the URL is `wss:` on the registry host of the permit's provider, on the default port. The path is fixed in the adapter. The model and the voice are validated against the adapter's lists before they enter the URL or an event. No project file sets a host.
- The transport sets `Authorization` itself through `headers`. The key never goes into the URL, a subprotocol or an event, and the adapter cannot set headers. The handshake also carries the `X-Client-Request-Id` of ADR-0008. It is unverified that the Realtime endpoint records it.
- Redirects are refused by the platform. A transport suite case answers the handshake with a 302 and asserts that the target receives nothing.
- The socket has `send` for events that generate nothing and `start` for the one event that begins generation. `start` works once per permit. Our reading of the reference is that billing is per response and that a response exists only after `response.create`, so every failure before `start` is a known outcome with nothing generated.
- The transport does not retry a socket. This narrows the retry rule of ADR-0008.
- A failed handshake reports no status. The transport then sends one `GET /v1/models/<model>` through the guarded `fetch` to name the failure: 401 gives `key-rejected`, 403 or 404 `refused-request`, 429 `rate-limited`, anything else `unreachable`. This request generates nothing.
- Deadlines, enforced with the permit's `AbortSignal`: 10 s from the constructor to `session.updated`, then 30 s plus 50 ms per token of the cap for the response, at most 235 s. These are initial values that MDS-23 measures.
- Cancelling before `start` closes the socket and gives `cancelled`. Cancelling after `start` sends `response.cancel`, closes, and gives `uncertain`.
- The adapter closes the socket in a `finally` block on every path, and the transport closes it when the signal aborts.
- Failure messages are fixed texts of the adapter. It reads `error.type` and `error.code` of a server `error` event only to pick a failure kind. No event payload, close reason, transcript or `error.message` reaches a failure, a log, the ledger or a command output.

### Cost

- The adapter ships a rate table for `gpt-realtime-2.1-mini`, dated 2026-12-13, with the four rates above.
- The token cap sent as `max_output_tokens` is `min(4096, 256 + 4 × n)`, where `n` is the UTF-8 byte length of the narration. The adapter refuses a narration above 2,000 bytes with `refused-request` before it asks for a socket. Both figures are initial values that MDS-23 measures.
- `estimate()` is an upper bound, with no network and no tokenizer. Output: the cap, priced entirely at the audio output rate, the highest one. Input: the UTF-8 byte length of the instructions and the narration plus 64, priced at the text input rate, on the assumption that a token covers at least one byte. A narration of 600 bytes estimates at about $0.054 and should cost about $0.017.
- After `start`, the outcome comes from `response.done`:

| What the adapter received | Outcome | Claim |
| --- | --- | --- |
| `completed`, with usage and a valid audio stream | `succeeded`, clip returned | Settled with usage |
| `incomplete`, `failed`, or an empty or odd-length audio stream, with usage | `refused-request`, no clip | Settled with usage |
| `response.done` without usage | `uncertain`, no clip | Stays open |
| Socket closed, deadline reached, unreadable event or cancellation before `response.done` | `uncertain`, no clip | Stays open |

- The adapter prices the reported usage with the same rate table (text input, cached input, text output, audio output) and returns that cost with `usage`. `spending` records it on the ledger line and counts it against the budget in place of the estimate. A line without it counts at its estimate, as today.
- An uncertain call follows ADR-0008: the claim counts for its full estimate until a person settles it with `costs-settle`.

### Audio

- The adapter decodes each delta of the started response in arrival order and stops with `uncertain` when the stream exceeds what the cap allows (cap × 50 ms × 48,000 bytes per second, at most 9.83 MB).
- On `completed` it prepends a 44-byte RIFF header: PCM, 1 channel, 24,000 Hz, 16 bits. The clip is a `.wav` file. Its duration is the PCM byte count divided by 48,000, with no decoder.
- The generation key keeps the rule of ADR-0008. The request value holds the narration, the language, the model, the voice, the delivery instructions, the take and the output format (`wav`, `pcm_s16le`, 24,000 Hz, mono). `requestVersion` covers what the adapter adds: the fixed instructions text and the session fields. The token cap and the deadlines are outside the key, since they do not change a completed output.

### Testing

- A fake `WebSocket` class is injected in the transport. It plays synthetic exchanges written by hand from the API reference, stored under the adapter's `fixtures/` folder, and records the URL, the handshake headers, every client event and the close. The fixture loader fails on any authentication value.
- The Vitest setup replaces the global `WebSocket` with a constructor that throws, as it does for `fetch`. CI sets no provider key.
- The adapter passes the `SpeechSynthesizer` contract suite and these socket cases:
  - a canary key appears in the handshake header and in no URL, event, failure, log or file, even when the fake server echoes it in an `error` event;
  - a foreign, used or missing permit, or another host or scheme, never constructs a socket;
  - a failed handshake sends no event and maps each probe status to its failure kind;
  - a wrong `session.updated` echo or an `error` before `start` sends no `response.create`;
  - a second `start` is refused;
  - a completed exchange returns the header plus the decoded deltas byte for byte, with its duration, usage and cost;
  - each row of the outcome table, including a server that never answers;
  - cancellation before and after `start`;
  - the socket is closed at the end of every case;
  - the estimate is at least the settled cost of every fixture;
  - changing the model, the voice, the instructions, the format, the text or the take changes the generation key.

## Consequences

### Positive

- OpenAI narration outlives the shutdown with no new dependency.
- The provider enforces the cost bound, and the ledger records the reported cost.
- The key and the paid event pass through one guarded function, as for HTTP.

### Negative

- A conversational model reads the text, and the reference says instructions are "not guaranteed to be followed". It can paraphrase, answer the text or change its delivery between takes. The transcript shows it only after the call is paid.
- The estimate is about three times the expected cost, so a batch reserves more budget than it spends until it settles. Narration costs about twice `tts-1` per minute.
- One call is limited to 4,096 output tokens, about three minutes of audio. A longer scene is refused until narration is split.
- A dropped socket or a missing `usage` leaves an open claim and no clip, even if the audio was complete and billed.
- A failed handshake costs one more request to name its cause.
- WAV at 24 kHz mono is 2.88 MB per minute in the committed project.
- `headers` is an undici extension. A Node release that removed it would break the adapter, and CI would catch it only with a test against the real constructor.
- Fixtures encode our reading of the reference, as in ADR-0008.

### Follow-up

- MDS-23 implements the guarded socket, the adapter and the cases above, measures the deadlines, the cap formula and the length limit, and runs the local probe of this ADR on Node 22.12 as a test against a local server.
- MDS-23 checks whether the session accepts a reasoning effort and sets the lowest one.
- MDS-23 measures how often the transcript differs from the narration and proposes a check, a warning or a failure, with those numbers.
- `spending` adds the settled cost to the ledger line and to the budget total.
- MDS-23 tests a peer that never answers the close frame, to confirm the process still exits.
- Record whether a response closed before `response.done` is billed, and revisit the uncertain rule in a new ADR if it is not.
- Splitting a long narration into several calls needs its own ticket.

## Links

- MDS-23, plan and maintainer decision of 2026-12-13
- [ADR-0008](0008-call-providers-through-narrow-ports-with-user-held-keys-and-a-guarded-paid-call.md), [ADR-0009](0009-define-commands-once-in-the-catalog.md)
- [OpenAI, Realtime WebSocket connection](https://developers.openai.com/api/reference/resources/realtime/methods/connect)
- [OpenAI, Realtime client events](https://developers.openai.com/api/reference/resources/realtime/client-events)
- [OpenAI, Realtime server events](https://developers.openai.com/api/reference/resources/realtime/server-events)
- [OpenAI, Realtime over WebSockets, audio formats](https://developers.openai.com/api/docs/guides/voice-websockets)
- [OpenAI, Realtime conversations, session lifecycle](https://developers.openai.com/api/docs/guides/realtime-conversations)
- [OpenAI, voice latency and cost, audio token durations](https://developers.openai.com/api/docs/guides/voice-latency-cost)
- [OpenAI, `gpt-realtime-2.1-mini`](https://developers.openai.com/api/docs/models/gpt-realtime-2.1-mini)
- [OpenAI, pricing](https://developers.openai.com/api/docs/pricing)
- [OpenAI, text to speech deprecation](https://developers.openai.com/api/docs/deprecations#2026-10-01-text-to-speech-models)
- [undici, WebSocket](https://github.com/nodejs/undici/blob/main/docs/docs/api/WebSocket.md)
- [Node.js, global WebSocket](https://nodejs.org/api/globals.html#class-websocket)
- [WHATWG WebSockets, opening handshake](https://websockets.spec.whatwg.org/#websocket-opening-handshake)
