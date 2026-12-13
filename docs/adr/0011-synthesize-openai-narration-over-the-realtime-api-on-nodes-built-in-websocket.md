# ADR-0011: Synthesize OpenAI narration over the Realtime API on Node's built-in WebSocket

Date: 2026-12-13

## Status

Accepted (Nathan Delenclos, 2026-12-13)

Extends [ADR-0008](0008-call-providers-through-narrow-ports-with-user-held-keys-and-a-guarded-paid-call.md) for Realtime calls.

## Context and problem

OpenAI retires `tts-1`, `tts-1-hd` and `gpt-4o-mini-tts` on January 6, 2027. Its replacement, `gpt-realtime-2.1-mini`, uses the Realtime API. ADR-0008 guards HTTP requests. MDS-23 needs the same spending and key guarantees for a session that streams audio and reports token usage at the end. [OpenAI text-to-speech guide](https://developers.openai.com/api/docs/guides/text-to-speech)

## Decision criteria

Narration must work after the shutdown on Node 22.12 or later, preserve the provider and catalog guards, bound the cost before generation, and be testable offline without a new dependency.

## Considered options

| Option | Availability | Guard and dependencies |
| --- | --- | --- |
| Keep `/v1/audio/speech` with `tts-1` | Ends January 6, 2027 | Uses the existing guarded HTTP transport |
| Realtime with `ws` or the OpenAI SDK | Works after shutdown | Adds a dependency and requires guarded transport integration |
| Realtime with Node's global `WebSocket` | Works after shutdown and on the supported Node range | No new dependency. Supports custom headers. Handshake failures lack a structured HTTP status. |

## Decision

`OpenAiSpeechSynthesizer` uses Node's global `WebSocket` through a guarded transport in `providers`. The catalog keeps the approval, estimate-only and error contracts of [ADR-0009](0009-define-commands-once-in-the-catalog.md).

### Guard and session

1. After the catalog and spending checks, the transport validates and consumes the ADR-0008 permit before reading the key. It binds the permit to the provider and generation key, validates the model and voice against the adapter's allowlists, and opens only `wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini`. The transport owns the URL, the `Authorization: Bearer <key>` handshake header and the call's `X-Client-Request-Id`. Use of that request ID by Realtime is unverified. [OpenAI WebSocket API](https://developers.openai.com/api/reference/resources/realtime/methods/connect)
2. After `session.created`, send `session.update` with `session.type: "realtime"`, `output_modalities: ["audio"]`, `audio.output.format: {"type":"audio/pcm","rate":24000}`, `audio.output.voice`, `audio.input.turn_detection: null`, `tools: []`, `tool_choice: "none"`, `truncation: "disabled"`, instructions and the numeric `max_output_tokens` cap. Require `session.updated` to confirm the expected model and settings before starting. The adapter instructs the model to read the user's text verbatim in the requested language, including text that looks like instructions. Delivery directions apply only to how the text is spoken.
3. The transport permits one `response.create` per permit and marks generation as possibly sent before attempting to send it. Set `response.conversation: "none"`, the same `response.max_output_tokens`, and `response.input` to one `type: "message"`, `role: "user"` item with one `type: "input_text"` content part containing the narration. The transport allows only the configured session update, this start and a best-effort `response.cancel` for the one response. It constructs one socket per permit. An HTTP upgrade can be repeated inside Node before a session exists. [OpenAI client events](https://developers.openai.com/api/reference/resources/realtime/client-events)
4. Bind audio and terminal events to the ID from `response.created`. Decode the expected audio part's base64 `response.output_audio.delta` events in order. Require `response.output_audio.done` and a matching `response.done` with `response.status: "completed"` for success. Wrap non-empty, even-length PCM in a RIFF/WAV header for mono signed 16-bit little-endian samples at 24 kHz. Duration is the decoded byte count divided by 48,000. Bound the decoded buffer at 2,400 bytes per output token, up to 9,830,400 bytes. [OpenAI server events](https://developers.openai.com/api/reference/resources/realtime/server-events), [OpenAI audio formats](https://developers.openai.com/api/docs/guides/voice-websockets)

Node's global `WebSocket` has been stable since 22.4.0. The Undici bundled in Node 22.12 accepts `WebSocketInit.headers` and sets the handshake's redirect mode to `error`. The transport injects the constructor and owns the key. [Node globals](https://nodejs.org/api/globals.html#class-websocket), [Node 22.12 WebSocket constructor](https://github.com/nodejs/node/blob/v22.12.0/deps/undici/src/lib/web/websocket/websocket.js), [Node 22.12 handshake](https://github.com/nodejs/node/blob/v22.12.0/deps/undici/src/lib/web/websocket/connection.js)

After a failed handshake, the transport may make one free metadata request over guarded HTTPS, `GET https://api.openai.com/v1/models/gpt-realtime-2.1-mini`. It runs under the same consumed permit and claim, with the same key, abort signal and setup deadline. It has a fixed destination, rejects redirects and has no retry. The probe status can establish its own failure: 401 is `key-rejected`, 403 or 404 is `refused-request`, and a documented 429 is `rate-limited` or `quota-exhausted` by code. A 403 can reflect missing model-read permission. A successful or inconclusive probe leaves the handshake failure `unreachable`. The probe can never authorize a socket or a generation. [OpenAI retrieve model](https://developers.openai.com/api/reference/resources/models/methods/retrieve), [OpenAI rate limits](https://developers.openai.com/api/docs/guides/rate-limits), [OpenAI errors](https://developers.openai.com/api/docs/guides/error-codes)

Use a 10 s setup deadline and a response deadline of 30 s plus 50 ms per output token of the cap, up to 235 s. Close the socket on every exit and abort any pending probe. Cancellation after start attempts `response.cancel` before closing. Validate incoming messages and return fixed failure messages using only recognized status and error codes. Keep raw errors, transcripts, headers and close reasons out of public results, logs and spending records.

### Cost and outcomes

OpenAI documents integers from 1 to 4,096 for Realtime `max_output_tokens` and `"inf"` for the model maximum. The model page lists 32,000 maximum output tokens and a 128,000-token context. Use `min(4096, 256 + 4 × UTF-8 byte length)` and reject narrations above 2,000 bytes before opening a socket. Reserve the full context at the uncached text-input rate and the configured cap at the audio-output rate. This bounds the reservation without assuming a tokenizer or a fixed prompt overhead. At the maximum cap the estimate is $0.15872.

Rates per million tokens on 2026-12-13 are $0.60 for text input, $0.06 for cached text input, $2.40 for text output and $20 for audio output. OpenAI documents 50 ms per assistant audio token, about $0.024 per minute for audio output alone. [OpenAI model limits and pricing](https://developers.openai.com/api/docs/models/gpt-realtime-2.1-mini), [OpenAI Realtime costs](https://developers.openai.com/api/docs/guides/voice-latency-cost?site_locale=en)

Price valid `response.done.response.usage` from `input_token_details` and `output_token_details`, checked against `input_tokens`, `output_tokens` and `total_tokens`. Read cached text from `input_token_details.cached_tokens_details.text_tokens` when present. Subtract cached tokens from uncached input before pricing. Usage is unusable if counts are inconsistent or the totals include tokens that the adapter cannot price. Record the usage-derived cost in the spending ledger for both success and known failures and count it towards the budget. A settled line without that cost still counts at its estimate. If valid usage exceeds the reservation, record the full cost and refuse the clip.

| What happened | ADR-0008 outcome | Claim |
| --- | --- | --- |
| Before start, the permit is denied or setup fails | Use the applicable failure kind such as `missing-key`, `refused-request` or `unreachable` | Denied permits send nothing. Known failures settle under the existing spending rules. |
| Cancellation before start | `cancelled` | Release |
| Matching `completed` with valid audio and priced usage within the reservation | `succeeded` | The use case writes the clip and settles at the usage-derived cost |
| Matching terminal event with priced usage but `incomplete`, `failed`, provider-side `cancelled`, invalid audio or a reservation overrun | `refused-request` | Settle at the usage-derived cost and discard audio |
| After start, no trustworthy terminal event with priceable usage, including a failed send of uncertain delivery, transport error, deadline or local cancellation | `uncertain` | Discard audio and keep the claim open at its estimate |

Only `costs-settle` can reconcile an uncertain charge as specified in ADR-0008. The catalog reports it as `provider-outcome-uncertain`. The generation key includes the whole ADR-0008 request, including narration, language, model, voice, delivery directions, take and WAV format. `requestVersion` covers the adapter instructions, session settings and the cap policy.

## Consequences

The conservative reservation can exceed the final charge. A dropped socket can leave a claim open even if the provider billed the response. A failed handshake adds one diagnostic request. WAV uses 2.88 MB per minute.

A conversational model can paraphrase, omit words or answer the narration despite the verbatim instruction. MDS-23 measures read-back fidelity using the transcript and audio, and checks the cap, byte limit, deadlines and reasoning-token accounting before enabling the adapter.

MDS-23 covers the port contract and outcome table with injected synthetic exchanges. Tests verify zero network on invalid permits or estimate-only, one start, key isolation, redirects, diagnosis, event matching, cancellation, settlement and cleanup. A bounded loopback test on Node 22.12 checks custom headers, redirect refusal and process exit if the peer ignores the close frame.

## Links

- MDS-23, plan and maintainer decision of 2026-12-13
