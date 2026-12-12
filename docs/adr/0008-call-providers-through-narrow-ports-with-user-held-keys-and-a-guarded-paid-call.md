# ADR-0008: Call providers through narrow ports, with user-held keys and a guarded paid call

Date: 2026-12-12

## Status

Proposed

## Context and problem

Voice, music, sound effects, word alignment and the assistant call external APIs billed to the user's own account ([vision](../product/vision.md)). [ADR-0001](0001-build-on-node-typescript-and-remotion-in-one-npm-package.md) chose the providers and `@napi-rs/keyring`. [ADR-0002](0002-organize-code-in-bounded-contexts-with-clean-layers.md) put ports under `application/ports/`, each with a contract suite. [ADR-0003](0003-store-projects-as-json-data-and-tsx-scenes.md) commits generated audio and keeps keys out of the project. None of them fixes the port signatures, where a key is read, what stops a call that costs money, or what a retry may do.

Seven tickets build on those answers in parallel (MDS-23, 24, 27, 28, 33, 44, 45). Without one contract, each adapter would read keys, retry and report costs in its own way.

Facts and constraints:

- Bring your own key. The package ships no key, relays no call through a server of ours and sends no telemetry.
- Coding agents drive the CLI and the MCP server, often in loops, and their command timeouts can kill a process in the middle of a call.
- A project folder can come from a clone, so its files are untrusted input.
- ElevenLabs text to speech with timestamps returns character-level alignment, not words. OpenAI text to speech returns only the audio file. OpenAI transcription returns word timestamps with `verbose_json` and `timestamp_granularities: ["word"]`. (Context7, provider API references, read on 2026-12-12.)
- Unverified: whether ElevenLabs or OpenAI bill a request that ends in a 5xx or that the client aborts, and whether their generation endpoints accept an idempotency key. OpenAI documents `Idempotency-Key` for agent session events and `X-Client-Request-Id` for support lookups. Nothing was found for `/audio/speech` or for ElevenLabs.

Out of scope: the catalog format (MDS-29), the ledger file format and the `costs` command (MDS-44), file names inside `audio/` (MDS-23, 27, 28), typing a key in the studio, and the choice of providers (ADR-0001).

## Decision criteria

1. A key never reaches a project file, a log, a render, the ledger, a fixture, an error message, or an MCP or assistant response. An automated test proves it.
2. No paid call happens without an estimate, a cost ceiling given by the caller and a budget check. A refused call sends zero requests to the provider.
3. Running a command again never pays twice for the same output. The tool never retries a call whose outcome is uncertain.
4. Domain and use cases are testable with no network and no SDK. CI never calls a real API.
5. Adding a provider means one adapter that passes an existing suite, with no change to use cases.
6. It works for `npx` users on macOS, Linux and Windows, including headless shells and CI.
7. No more structure than the seven tickets need.

## Considered options

### Port shape

- **One generic port** (`Provider.generate(kind, payload)`). One interface and one suite. Payloads become untyped unions, a voice adapter must refuse music requests at run time, and the port belongs to no context (criteria 4 and 5 weaken, ADR-0002 naming broken).
- **One port per intention, owned by its context.** Five interfaces with typed values and one suite each. One provider can need several adapters: ElevenLabs needs three.

### Key source

- **Environment variables only.** Works everywhere (criterion 6) and stores nothing. Keys end up in shell profiles and `.env` files that agents read.
- **Environment first, then the OS keychain.** The keychain encrypts at rest and sits outside the project. It needs a native module and has no answer on a headless Linux session.
- **A file in the user's configuration folder.** Works headless with no native module. The key sits in clear text, readable by every process of the user and copied by dotfile sync.
- **`.env` in the project folder.** Familiar. A project file holds the key (criterion 1 fails, and criterion 5 of ADR-0003).

### Where the spending control sits

- **Inside each adapter.** Nothing to wire. Each adapter repeats the budget and confirmation logic, and a new one can forget it (criterion 2).
- **A decorator around each adapter in `compose.ts`.** Use cases stay unaware. The decorator sees one call at a time, so `voice` on twelve scenes asks twelve times and cannot show a total first.
- **A permit issued by `spending`, required by the port signature.** The use case plans its calls, the caller approves the total once, and each call carries a permit. Every paid port depends on `spending`.

### Retry after a failure

- **Retry every transient error** (429, 5xx, timeout), as HTTP clients do by default. Fewer manual reruns. It can pay twice when the first attempt was processed (criterion 3), and billing on 5xx is unverified.
- **Retry only when the provider refused before doing the work.** Our retries never pay twice. The user runs the command again after a 5xx or a timeout.

### Test doubles

- **In-memory fakes only.** Fast. The request building and response parsing of an adapter are never exercised.
- **Recorded exchanges replayed through an injected `fetch`, plus an in-memory fake, under one suite.** Exercises the adapter without network. Recordings go stale when an API changes, and recording needs a real key once.
- **Live calls in CI with a repository secret.** Catches API drift. Costs money on every run, is flaky, puts a key in CI and gives forks nothing (criteria 1 and 4).

## Decision

One port per intention, keys from the environment then the OS keychain, a permit from `spending` before every paid call, retries only when the provider did no work, and recorded exchanges plus in-memory fakes under one contract suite per port.

### Ports

| Port | Context | Adapters planned |
| --- | --- | --- |
| `SpeechSynthesizer` | `narration` | `OpenAiSpeechSynthesizer` (MDS-23), `ElevenLabsSpeechSynthesizer` (MDS-24) |
| `WordAligner` | `narration` | `WhisperCppWordAligner` (local), `OpenAiWordAligner` (MDS-45) |
| `MusicComposer` | `music` | `ElevenLabsMusicComposer` (MDS-27) |
| `SoundEffectGenerator` | `sound-effects` | `ElevenLabsSoundEffectGenerator` (MDS-28) |
| `AssistantModel` | `assistant` | `AiSdkAssistantModel` (MDS-33) |

```ts
// src/narration/application/ports/speech-synthesizer.ts
export interface SpeechSynthesizer {
  readonly provider: ProviderId
  readonly timesWords: boolean // false: the use case plans a WordAligner call
  estimate(request: NarrationRequest): Cost // pure: no network, no provider key
  synthesize(request: NarrationRequest, permit: Permit): Promise<Result<NarrationClip, ProviderFailure>>
}
// NarrationRequest: narration, Voice, voice settings, language
// NarrationClip: audio with its format and its word timings when the provider gives them.
// The result also carries the Usage the provider reported, when it reports one.
```

The other ports follow the same two-method shape:

- `WordAligner.align(narration clip audio, narration)` returns `WordTiming[]`. The local adapter estimates zero.
- `MusicComposer.compose(prompt, Duration)` and `SoundEffectGenerator.generate(prompt, optional Duration)` return audio with its format and `Usage`.
- `AssistantModel.reply(turn)` returns a stream of events: text, a proposed command (name and input), the end of the turn with its `Usage`, or a `ProviderFailure`. It never runs a command. The assistant use case validates each proposed command against the catalog schema and runs it through the catalog, under the same rules as any other caller.

Ports take and return domain values only. `WordTiming` is a `narration` value object. ElevenLabs adapters group characters into words, and the conversion to Remotion's `Caption` stays in `interface/remotion/`. No provider or SDK type crosses a port.

`ProviderId`, `ProviderKey`, `WordTiming`, `Usage` and the generation key are immutable value objects in the `domain/` folder of their context. They are compared by value and validated when created: a `ProviderId` is one of the registry's ids, a `ProviderKey` is not empty, a `WordTiming` has a word and a start before its end. They import nothing from infrastructure.

`ProviderFailure` has a fixed set of kinds: `missing-key` (names the variable to set), `key-rejected`, `rate-limited`, `quota-exhausted`, `refused-request` (with the provider's suggestion when it gives one), `cancelled` and `uncertain`. Its message is written by the adapter. It never embeds a response body or a header.

### The `providers` context

This ADR adds one context to the list of ADR-0002: `providers`. It owns `ProviderId`, `ProviderKey`, `ProviderFailure`, the key sources, the generation key and the one function that sends an HTTP request to a provider. Adapters in other contexts import it through its `index.ts`.

- A request goes to a host fixed in code for each `ProviderId`, over HTTPS, with redirects refused. No project file can set a base URL. Voice and model identifiers from project files are validated before they enter a URL path.
- The function adds the authentication header itself, applies the deadline and the retry rule, and maps the response to a `ProviderFailure`. Plain HTTP adapters never see the key.
- SDK adapters (the AI SDK) get a `ProviderKey` and reveal it only where they build the client. `ProviderKey` prints as `[redacted]` through `toString`, `toJSON` and Node's inspect symbol, which needs no import. `reveal()` is called only under `infrastructure/`, which an architecture test checks.

### Keys

In this ADR, "key" alone means a provider key. The hash that identifies an output is always written "generation key".

- Lookup order for each provider: its environment variable (`ELEVENLABS_API_KEY`, `OPENAI_API_KEY`, and the name each LLM provider documents, all listed in one registry), then the OS keychain entry (service `motion-design-studio`, account the provider id) through `@napi-rs/keyring`.
- The key is read when a request is built. No module keeps it in memory between calls, and nothing writes it anywhere.
- `keys set <provider>` reads the key from a hidden terminal prompt or from stdin, never from an argument, and stores it in the keychain. `keys forget` deletes it. `keys status` lists each provider with `environment`, `keychain` or `missing`, and no part of the value. No command takes or returns a key value, so no key crosses the MCP server or the assistant.
- The tool does not load `.env` files. `init` adds `.env*` to `.gitignore`.
- When the keychain is unavailable, the tool uses the environment only and says so. It never falls back to a file.
- Rotation and revocation belong to the user: `keys set` replaces a key, `keys forget` removes it, and a leaked key is revoked at the provider. The tool cannot expire a user's key. The docs tell users to create a key for this tool alone, with the narrowest scope and spending limit the provider offers, so that revoking it breaks nothing else. A `key-rejected` failure names the command that replaces the key.
- Every output sink (logger, CLI and MCP error output, studio events, ledger writer) replaces the exact value of each resolved key with `[redacted]`. This is a second line. The first is that keys and raw provider responses are never passed to a sink.
- Unverified: which keyring-rs stores the `@napi-rs/keyring` build enables. keyring-rs itself maps to macOS Keychain Services, Windows Credential Manager and, on Linux, Secret Service or kernel keyutils (Context7).

### Paid call path

Every paid command accepts two inputs: `estimateOnly` and `maxCost`, the cost ceiling.

1. The use case builds each request and its generation key: the SHA-256 of the canonical JSON of port, provider, model, voice, settings, text or prompt, duration, output format, take number and the adapter's request version.
2. An output that already carries this generation key is reused with no call. Generated audio is its own cache, in the committed folders of ADR-0003: narration clips in `videos/<slug>/audio/`, composed music in `library/music/`, generated sound effects in `library/sfx/`. Each output records its generation key, provider, model and request next to it. Another take of the same request needs a new take number.
3. The use case sums `estimate()` over the remaining calls, alignment included, and asks `spending` for permits.
4. `spending` refuses when the ceiling is missing or lower than the estimate, when the ledger total plus open claims plus the estimate exceeds the budget, or when it cannot read the ledger or the budget. A refusal returns the estimate and the remaining budget, and no request leaves the machine.
5. For each call, `spending` creates a claim: a file named after the generation key under `.mds/paid-calls/`, created with the exclusive flag. The claim holds a call id, the estimate, the command and the time. A claim that already exists means the same call is running or ended without an answer. The command stops and reports it. It does not call again. Once it holds the claim, the use case looks again for an output with this generation key. If another run produced it meanwhile, it removes the claim and reuses the output.
6. The adapter sends the request with the permit, which carries the claim and an `AbortSignal`.
7. On success the use case writes the output with a temporary file and a rename. Then `spending` appends one ledger line (call id, generation key, provider, command, entry point, estimate, reported usage, outcome, time). Then it removes the claim. Settling can run twice safely: a call id already in the ledger gets no second line. A claim found next to its finished output is settled as succeeded.

Where the ceiling comes from: the CLI in a terminal and the studio show the estimate and ask the person. The assistant ignores any ceiling proposed by the model and asks the person. The MCP server and the CLI without a terminal require the caller to pass `maxCost`, and they also require a project budget to exist.

A zero estimate needs no ceiling and leaves no ledger line. Assistant turns are checked against the budget and written to the ledger with their token usage, without a question per turn. Their estimate is the input size plus the output token ceiling.

`Cost` is an estimate in US dollars, computed from a dated rate table shipped with each adapter. ElevenLabs reports a `character-cost` header and the AI SDK reports token usage (Context7). The ledger stores them as `Usage`. The price of an ElevenLabs character depends on the user's plan, which the tool does not know.

### Retries, deadlines and uncertain outcomes

- Each adapter declares a deadline per call, enforced with an `AbortSignal`. Cancelling from the studio aborts the same signal. The figures are unknown until MDS-23 measures them.
- Automatic retry happens only for HTTP 429 and for a connection that was never established: at most two retries, inside the deadline, following `Retry-After` when present and exponential backoff with jitter otherwise. That a 429 is never billed is an assumption.
- Quota, billing and other 4xx answers are final. The AI SDK adapter sets `maxRetries` to 0 so that this rule is the only one.
- A 5xx, a deadline reached after the request left, a dropped connection or a killed process gives an uncertain outcome. The claim stays, `spending` counts its estimate against the budget, and the next run reports it. The person decides whether to pay again, with a new ceiling. The stale claim is then settled as one ledger line with outcome `uncertain`.
- No provider idempotency key is sent, because none is verified for these endpoints. OpenAI requests carry the generation key in `X-Client-Request-Id` so that support can look a call up.

### Contract suites and fakes

- Each port file has a sibling `<port>.contract.ts` that exports one suite. Every adapter's test runs it. An adapter is done when the suite passes.
- Adapters receive `fetch` by injection. Their tests replay recorded exchanges stored under the adapter's `fixtures/` folder. A maintainer records them by hand with a script and a real key, outside tests and CI. The recorder drops authentication headers before writing, and the fixture loader fails on any that remain.
- Each port also has a deterministic in-memory fake under `infrastructure/`, which passes the same suite. Use case, catalog and end-to-end tests use it.
- The Vitest setup replaces the global `fetch` with a function that throws, and CI sets no provider key. A test that reaches for the network fails.
- Every suite checks: `estimate` sends no request and needs no key; a missing key gives `missing-key` and no request; 401 gives `key-rejected`; 429 is retried twice then gives `rate-limited`; a provider that never answers gives `uncertain` at the deadline; aborting the signal stops the call; the same request produces the same bytes on the wire. Speech and alignment suites add: word timings are ordered, do not overlap, stay inside the clip and spell the narration.

### How the key rule is tested

- Each contract suite runs with a random canary key. The canary must appear in the authentication header received by the fake and nowhere else: not in a returned value, an error, a captured log line or any file of the temporary project.
- One catalog test runs every paid command through the CLI and the MCP server with canary keys in the environment and searches their output, the ledger and the project folder for the canaries.
- A command test runs `keys set`, `keys status` and `keys forget` against a fake keychain. After `forget`, the next call fails with `missing-key`.
- The architecture test restricts `reveal()` to `infrastructure/`. gitleaks already scans pull requests in CI.

### Threats covered

Trust boundaries: the process and the provider API, the project folder and the tool, a model or an MCP client and the catalog. Bounded contexts are not trust boundaries. A coding agent with shell access runs as the user and can read the environment, which this design does not prevent.

| Threat | Control | Evidence |
| --- | --- | --- |
| A cloned project points a provider at another host, or injects a path, to steal the key | Hosts fixed in code, identifiers validated, redirects refused | Suite cases with hostile identifiers |
| A key leaks through a log, an error, the ledger, a fixture or an MCP response | `ProviderKey`, fixed failure messages, sink redaction, recorder strips headers | Canary tests, fixture loader check |
| An agent loop, or text injected into the assistant, triggers repeated paid calls | Generation key reuse, ceiling from the caller and never from the model, budget | Guard tests: a refusal sends zero requests |
| A timeout or a kill, then a rerun, pays twice | Claim, no retry after an uncertain outcome | Suite case with a provider that never answers |
| A key typed as an argument stays in shell history and process lists | `keys set` reads a hidden prompt or stdin only | Command test |
| The ledger or the budget cannot be read | `spending` refuses the call | Guard test |

## Consequences

### Positive

- A new provider is one adapter folder and one suite run. Use cases do not change.
- Plain HTTP adapters cannot leak a key they never hold.
- A use case cannot reach a paid adapter without a permit, so budget and ceiling are checked in one place.
- A killed command leaves a claim instead of a silent second bill.

### Negative

- Every paid port depends on `spending` and `providers`. A sixteenth context adds folders.
- After a 5xx or a timeout the user runs the command again and confirms again, even when the provider billed nothing.
- An uncertain call counts against the budget for its full estimate, which can refuse later calls until the person settles it.
- No `.env` loading surprises users who expect it. Headless Linux users have the environment only.
- Recorded exchanges can drift from the real API without a failing test. Nothing detects it before a user does.
- Estimates can be wrong: rate tables age, and plan prices are unknown to the tool.
- A coding agent with shell access can still read keys from the environment or raise the project budget in its file. Only the git diff shows the second.

### Follow-up

- MDS-23 creates `providers`, the first suite and the first deadlines, and ships the permit with the ceiling check.
- MDS-44 adds the ledger, the claims, the budget and the budget requirement for unattended callers. Its criterion "one line per paid call" holds, with the call id and the entry point added to the line. Claims are local state under `.mds/`.
- MDS-29 gives catalog entries the `estimateOnly` and `maxCost` inputs and records that `keys` commands carry no key value.
- MDS-41's dependency-cruiser rules need no change for `providers`, since they are written per layer. The architecture test for `reveal()` comes with MDS-23.
- A studio form to enter keys needs its own threat review before it exists.
- Record whether providers bill on 5xx and aborted requests once observed, and revisit the retry rule in a new ADR if they do not.

## Links

- [Parallel delivery, contracts first](../development/parallel-delivery.md#contracts-first)
- [Vision, security rules](../product/vision.md#security-rules)
- [Glossary](../product/glossary.md)
- [ElevenLabs, text to speech with timestamps](https://elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps)
- [ElevenLabs, tracking generation costs](https://elevenlabs.io/docs/api-reference/introduction)
- [OpenAI, create speech](https://developers.openai.com/api/reference/resources/audio/subresources/speech/methods/create)
- [OpenAI, rate limits and retries](https://developers.openai.com/api/docs/guides/rate-limits)
- [AI SDK, settings](https://ai-sdk.dev/docs/ai-sdk-core/settings)
- [keyring-rs](https://github.com/open-source-cooperative/keyring-rs)
