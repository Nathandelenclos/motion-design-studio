# ADR-0008: Call providers through narrow ports, with user-held keys and a guarded paid call

Date: 2026-12-12

## Status

Accepted (Nathan Delenclos, autonomous V1 session delegated to the coordinator agent, 2026-12-12)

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
2. No paid call happens without an estimate, a cost ceiling given by the caller and a budget check. A refused call sends zero requests to the provider. Two commands running at once cannot spend past the budget together.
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
- **A permit issued by `spending`, required by the port signature.** The use case plans its calls, the caller approves the total once, and each call carries a permit bound to it. Every paid port depends on `spending`.

### Retry after a failure

- **Retry every transient error** (429, 5xx, timeout), as HTTP clients do by default. Fewer manual reruns. It can pay twice when the first attempt was processed (criterion 3), and billing on 5xx is unverified.
- **Retry only when it is proven that no generation started.** Either the transport shows that nothing was sent, or the provider documents the response as a rejection before generation. Our retries never pay twice. The user runs the command again after a 5xx or a timeout.

### Test doubles

- **In-memory fakes only.** Fast. The request building and response parsing of an adapter are never exercised.
- **Recorded exchanges replayed through an injected `fetch`, plus an in-memory fake.** Exercises the adapter without network, on real response shapes. Recording needs a real key and paid calls, the recorder must scrub secrets before it writes, and recordings go stale when an API changes.
- **Synthetic exchanges written from the API reference, served at the injected transport, plus an in-memory fake.** Exercises the adapter without network, and no fixture ever comes near a real key. A fixture encodes our reading of the reference, so a wrong reading passes.
- **Live calls in CI with a repository secret.** Catches API drift. Costs money on every run, is flaky, puts a key in CI and gives forks nothing (criteria 1 and 4).

## Decision

One port per intention, keys from the environment then the OS keychain, a permit from `spending` bound to a claim before every request to a provider, retries only when it is proven that no generation started, and synthetic exchanges plus in-memory fakes under shared suites.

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
  readonly requestVersion: string
  readonly timesWords: boolean // false: the use case plans a WordAligner call
  estimate(request: NarrationRequest): Cost // pure: no network, no provider key
  synthesize(request: NarrationRequest, permit: Permit): Promise<Result<{ clip: NarrationClip; usage?: Usage }, ProviderFailure>>
}
// NarrationRequest: narration, Voice, model, voice settings, language, output format, take
// NarrationClip: audio with its format and its word timings when the provider gives them.
```

The other ports follow the same two-method shape:

- `WordAligner.estimate(narration)` needs no audio. `WordAligner.align(request, permit)` takes the clip audio, the narration, the language, the model and the take, and returns `WordTiming[]`. The local adapter estimates zero and sends nothing.
- `MusicComposer.compose(prompt, Duration)` and `SoundEffectGenerator.generate(prompt, optional Duration)` return audio with its format and `Usage`.
- `AssistantModel.reply(turn)` returns a stream of events: text, a proposed command (name and input), the end of the turn with its `Usage`, or a `ProviderFailure`. It never runs a command. The assistant use case validates each proposed command against the catalog schema and runs it through the catalog, under the same rules as any other caller.

Ports take and return domain values only. `WordTiming` is a `narration` value object. ElevenLabs adapters group characters into words, and the conversion to Remotion's `Caption` stays in `interface/remotion/`. No provider or SDK type crosses a port.

Every port's request value carries its model and, for a generated output, its output format and take, and every port exposes `readonly requestVersion`. The use case and the adapter compute the generation key with one function of `providers` from the port, the provider, `requestVersion` and the request. The adapter computes it from the request it received and never reads it from the permit.

`ProviderId`, `ProviderKey`, `WordTiming`, `Usage` and the generation key are immutable value objects in the `domain/` folder of their context. They are compared by value and validated when created: a `ProviderId` is one of a fixed list of ids, which the registry maps to hosts, a `ProviderKey` is not empty, a `WordTiming` has a word and a start before its end. They import nothing from infrastructure.

`ProviderFailure` has a fixed set of kinds: `missing-key` (names the variable to set), `key-rejected`, `rate-limited`, `quota-exhausted`, `refused-request` (with the provider's suggestion when it gives one), `cancelled`, `unreachable` (nothing was sent after the retries) and `uncertain`. Its message is written by the adapter. It never embeds a response body or a header.

### The `providers` context

This ADR adds one context to the list of ADR-0002: `providers`. It owns `ProviderKey`, `ProviderFailure`, the `Permit` contract (call id, provider, generation key, signal and `consume()`), the provider registry, the key sources and the guarded transport, which is the one function that sends an HTTP request to a provider. This ADR adds `ProviderId` and `GenerationKey` to the shared kernel of ADR-0002. The transport and key sources live in `providers/infrastructure/` and are not exported by `index.ts`: `compose.ts` passes each adapter a function `(permit, generationKey) => fetch`, whose type the adapter declares itself. `spending` implements `Permit`, and `providers` imports nothing from `spending`. `consume()` fails when the claim is gone or the permit already served. Only `spending` creates a permit in production code; suites use a test permit that no production module imports.

- The registry lists each `ProviderId` with its host, the variable that holds its key and the header that carries it. A local provider such as whisper.cpp has no host, so the transport cannot send for it.
- An adapter gets its `fetch` from the transport by presenting the permit and the generation key of the request it was given. It has no other way to reach the network.
- Before the transport reads the key, it checks three things. The permit is valid for this call (see the paid call path). The URL is HTTPS on the registry host of the permit's provider. Redirects are refused (`redirect: "error"`). A failed check sends nothing. No project file can set a base URL. Voice and model identifiers from project files are validated before they enter a URL path.
- The transport then sets the authentication header itself, applies the deadline and the retry rule, and maps the response to a `ProviderFailure`. No adapter sees the key.
- SDK adapters (the AI SDK) build their client with the transport as its `fetch` option and a placeholder in place of the key. The transport removes any authentication header the SDK set and writes the real one after its checks. Every SDK request, streaming included, therefore passes the same checks as a plain HTTP request. An architecture test checks that provider SDK packages are imported only by the module that builds the client this way. The AI SDK documents `fetch` on its provider factories for intercepting requests and adding authentication headers (Context7). Unverified until MDS-33: that each provider package accepts a placeholder key.
- The transport passes the `AbortSignal` of the SDK's request to the underlying `fetch`, combined with the permit's signal. An abort from either side closes the connection instead of only dropping the response.
- `ProviderKey` prints as `[redacted]` through `toString`, `toJSON` and Node's inspect symbol, which needs no import. `reveal()` is called only in the transport, which an architecture test checks.

### Keys

In this ADR, "key" alone means a provider key. The hash that identifies an output is always written "generation key".

- Lookup order for each provider: its environment variable (`ELEVENLABS_API_KEY`, `OPENAI_API_KEY`, and the name each LLM provider documents, all listed in one registry), then the OS keychain entry (service `motion-design-studio`, account the provider id) through `@napi-rs/keyring`.
- The transport reads the key for each request, after its checks. The transport registers each key it reads with a redactor in `providers`, the only module that keeps key values, for the life of the process. Nothing writes them anywhere.
- `keys set <provider>` reads the key from a hidden terminal prompt or from stdin, never from an argument, and stores it in the keychain. `keys forget` deletes it. `keys status` lists each provider with `environment`, `keychain` or `missing`, and no part of the value. No command takes or returns a key value, so no key crosses the MCP server or the assistant.
- The tool does not load `.env` files. `init` adds `.env*` to `.gitignore`.
- When the keychain is unavailable, the tool uses the environment only and says so. It never falls back to a file.
- On Linux, `@napi-rs/keyring` can report success while it stores the key in memory only: keyring-rs uses kernel keyutils on Linux unless told to prefer Secret Service, and an in-memory sample store on a platform with no OS store (Context7). The key then disappears with the session or the process, with no error. `keys set` therefore stores a key only where it persists. On Linux it requires a reachable Secret Service, and on every platform it reads the entry back from a new process after writing. When a check fails, it deletes what it wrote, refuses to store the key and names the environment variable to set instead.
- Rotation and revocation belong to the user: `keys set` replaces a key, `keys forget` removes it, and a leaked key is revoked at the provider. The tool cannot expire a user's key. The docs tell users to create a key for this tool alone, with the narrowest scope and spending limit the provider offers, so that revoking it breaks nothing else. A `key-rejected` failure names the command that replaces the key.
- Every output sink (logger, CLI and MCP error output, studio events, ledger writer) calls that redactor, which replaces the exact value of each resolved key with `[redacted]`. This is a second line. The first is that keys and raw provider responses are never passed to a sink.
- Unverified: which keyring-rs stores the `@napi-rs/keyring` build enables, and whether it can be told to use Secret Service. keyring-rs itself maps to macOS Keychain Services, Windows Credential Manager and, on Linux, Secret Service or kernel keyutils (Context7). MDS-23 checks it and fits the Linux check to what it finds.

### Paid call path

Every paid command accepts two inputs: `estimateOnly` and `maxCost`, the cost ceiling.

1. The use case builds each request and its generation key: the SHA-256 of the canonical JSON of the port, the provider, the adapter's request version, the take number and the whole request value the port receives. Every input that can change the output is in that value: model, voice, voice settings, language, text or prompt, duration and output format. For `WordAligner` the request holds the SHA-256 of the clip's audio bytes in place of the audio, so new audio never reuses old word timings. A suite case changes each field in turn and expects a different generation key.
2. An output that already carries this generation key is reused with no call. Generated audio is its own cache, in the committed folders of ADR-0003: narration clips in `videos/<slug>/audio/`, composed music in `library/music/`, generated sound effects in `library/sfx/`. An output is an artifact file and a metadata record next to it. The metadata holds the generation key, the provider, the model, the request, and the SHA-256 and size of the artifact. The use case writes the artifact first and the metadata last, each with a temporary file and a rename. It reuses an output only when both parts exist, the metadata's generation key equals the computed one and the artifact's bytes match the recorded digest and size. Anything else counts as no output. Another take of the same request needs a new take number. The metadata of a narration clip also holds its word timings and, when an aligner produced them, the alignment generation key. An alignment output is complete when both are present and the key matches. A clip without timings is reused with no synthesis call, and only the alignment remains.
3. The use case sums `estimate()` over the remaining calls, alignment included, and asks `spending` to reserve the batch. An alignment whose clip does not exist yet has no generation key. Its estimate, `WordAligner.estimate(narration)`, counts in the batch, and `spending` reserves it under the same lock as a claim named `<synthesis generation key>.align`. Once the clip is written, the use case computes the alignment generation key, and `spending` renames that claim under the lock and issues its permit within the reserved amount. If synthesis does not succeed, the alignment claim is released, since nothing was sent for it. Recovery releases an `.align` claim too: no alignment is sent before its claim is renamed.
4. `spending` takes the project lock, a file created with the exclusive flag under `.mds/` that every process working on the project respects. Under the lock it reads the budget, the ledger and the open claims. It refuses when the ceiling is missing or lower than the batch estimate, when the ledger total plus open claims plus the batch estimate exceeds the budget, when a claim already exists for one of the generation keys, or when it cannot read the ledger or the budget. A refusal writes nothing and returns the estimate and the remaining budget, and no request leaves the machine. Otherwise it writes one claim per call, all of them or none, flushes them to disk and releases the lock. `spending` issues no permit to an unattended caller without the spending grant. Each generation key is reserved once per batch.
5. A claim is a file named after the generation key under `.mds/paid-calls/`. It holds a call id, the port, the provider, the generation key, the estimate, the command, the entry point, the time and its owner: host name, process id and a random run id. A claim that already exists means the same call is running or ended without an answer. The command stops and reports it. It does not call again.
6. Once it holds its claims, the use case looks again for outputs with these generation keys. If another run produced one meanwhile, the use case releases that claim under the lock, with no ledger line because nothing was sent, and reuses the output.
7. `spending` returns one permit per claim. A permit authorizes one logical call: one request to the provider plus the retries the retry rule allows. It names the call id, the provider, the generation key and the claim, and carries an `AbortSignal`. Only `spending` can create a permit. The transport sends nothing when the permit's provider is not the destination's, when the generation key presented by the adapter is not the permit's, when the claim is gone, or when the permit already served a call.
8. The adapter sends the request through the transport. No process holds the lock during a request.
9. On success the use case writes the output as in step 2. Then the owner settles the call. Under the lock, `spending` appends one ledger line (call id, generation key, provider, command, entry point, estimate, reported usage, outcome, time) unless the ledger already has this call id, flushes it, and only then removes the claim. A call that failed with a known outcome is settled the same way. The outcome of a call is therefore recorded once, and always before its claim disappears.

The lock covers only these local reads and writes. A command that cannot take it within a short wait refuses and sends nothing. Because the budget check and the claims happen under one lock, two commands on different generation keys cannot both pass the check against the same remaining amount.

Who may settle a claim:

- The owner, which is the process that wrote it. A long-lived process (the studio, the MCP server) keeps the list of its calls in flight, so it tells its finished calls from its running ones.
- Recovery, run by a later command, once it has verified that the owner is inactive: the claim comes from this host and no process has the owner's process id. It records `succeeded` when a complete output with this generation key exists. Otherwise the claim is an uncertain outcome, handled as described below. It finds outputs through a port that `spending` declares and `compose.ts` implements, and first removes a claim whose call id is already in the ledger.
- Otherwise only a person, with `costs-settle` (see below). A claim whose owner is running is reported and left alone. A claim from another host cannot be checked. It stays until a person settles it with `costs-settle`. A reused process id makes a dead owner look alive, which blocks a call and never pays twice.

Where the ceiling comes from: the CLI in a terminal and the studio show the estimate and ask the person. The MCP server and the CLI without a terminal require `maxCost`, a project budget and the spending grant of [ADR-0009](https://github.com/Nathandelenclos/motion-design-studio/pull/10). The budget and `maxCost` alone authorize nothing. A paid command proposed by the assistant's model gets its ceiling from the person, never from the model.

Assistant turns draw from a ceiling the person approves for the session when it starts. Each request to the model is one paid call with its own claim and permit. Its estimate is the input size plus the output token ceiling. `spending` reserves it against both the session ceiling and the project budget, then settles the call with its token usage. No question is asked per turn. When what is left of the session ceiling is lower than the next estimate, the assistant stops and asks the person for a new ceiling. The model cannot set or raise it. Assistant replies are not stored as outputs, so the generation key of a turn names its claim and nothing is reused.

Only operations that send nothing to a provider skip the guard: `estimate()`, the reuse of an existing output and local adapters such as `WhisperCppWordAligner`. For a local provider `spending` issues a permit with no claim and no ledger line, and the transport has no host to send to. Every request to a provider needs a ceiling, a claim and a ledger line, even when its estimate is zero.

A remote adapter is enabled only once the whole guard exists: the lock, the budget check, the claims and the ledger. Until then `spending` issues no permit for a remote provider, so an adapter that is already merged cannot send.

`Cost` is an estimate in US dollars, computed from a dated rate table shipped with each adapter. ElevenLabs reports a `character-cost` header and the AI SDK reports token usage (Context7). The ledger stores them as `Usage`. The price of an ElevenLabs character depends on the user's plan, which the tool does not know.

### Retries, deadlines and uncertain outcomes

- Each adapter declares a deadline per call, enforced with an `AbortSignal`. Cancelling from the studio aborts the same signal. The figures are unknown until MDS-23 measures them.
- The transport retries in two cases only. In the first, it can prove that nothing was sent: name resolution failed, the connection was refused, or the connection attempt timed out. In the second, the provider answered with a response that its documentation describes as a rejection before generation that the client may retry, such as a rate-limit 429. Each adapter lists these responses by status and error code, with a link to the provider's page. A response absent from the list is never retried.
- A retry happens at most twice, inside the deadline, following `Retry-After` when present and exponential backoff with jitter otherwise.
- Documented rejections that a retry cannot fix are final: a rejected key, an invalid request, an exhausted quota. The owner settles them with their outcome. The AI SDK adapter sets `maxRetries` to 0 so that this rule is the only one.
- Every other outcome is uncertain: a 5xx, a status the adapter does not list, a deadline reached or a connection dropped once the request started to leave, a response that cannot be parsed, a killed process. There is no retry after a 5xx. Cancelling before the request leaves gives `cancelled` and releases the claim. Cancelling later is uncertain too.
- An uncertain outcome keeps its claim. `spending` counts its estimate against the budget, and the next run reports it. The owner marks its claim `uncertain`. Only a person settles it, with `costs-settle <call id>` run in a terminal or confirmed in the studio. That command accepts a claim marked `uncertain`, one whose owner is inactive or one from another host, and is never exposed to MCP or the assistant. Neither a rerun, `maxCost` nor the spending grant releases a claim. The claim is settled as one ledger line with outcome `uncertain`, and a later run may pay again with a new ceiling.
- No provider idempotency key is sent, because none is verified for these endpoints. Each attempt of an OpenAI request carries its own `X-Client-Request-Id`, made of the call id and the attempt number, so that support can look one attempt up.

### Contract suites and fakes

- Each port file has a sibling `<port>.contract.ts` that exports the shared behaviour suite of the port. It runs against every implementation: HTTP adapters, the SDK adapter, local adapters and the in-memory fake.
- `providers` exports a second suite, the transport suite, with the cases that only make sense over HTTP. It runs against HTTP and SDK adapters only. An adapter is done when the suites that apply to it pass.
- The transport receives its `fetch` by injection. Adapter tests inject a fake provider there: a function that answers with synthetic exchanges stored under the adapter's `fixtures/` folder. A maintainer writes each fixture by hand from the provider's API reference, with made-up values. V1 has no recorder. No fixture comes from a real call, so writing one needs no key and no paid request. The fixture loader still fails on any authentication header.
- Each port also has a deterministic in-memory fake under `infrastructure/`. Use case, catalog and end-to-end tests use it.
- The Vitest setup replaces the global `fetch` with a function that throws, and CI sets no provider key. A test that reaches for the network fails, and so does an SDK request that bypasses the injected `fetch`.
- The shared suite checks: `estimate` sends no request and needs no key; a call without a valid permit does nothing; aborting the signal stops the call; returned values respect the domain rules. Speech and alignment suites add: word timings are ordered, do not overlap, stay inside the clip and spell the narration.
- The transport suite checks: a missing key gives `missing-key` and no request; a permit for another provider or another request sends nothing; a redirect is refused; 401 gives `key-rejected`; a documented rate-limit response is retried twice then gives `rate-limited`; a 5xx gives `uncertain` after a single request; a provider that never answers gives `uncertain` at the deadline; the same request produces the same method, URL and body fields.

### How the spending guard is tested

- Two processes reserve different generation keys at once against a budget that fits one of them. One gets its claims and the other is refused with no request sent.
- Two processes settle the same call at once. The ledger holds one line for its call id and the claim is gone.
- Recovery leaves the claim of a running owner alone, and settles the claim of a dead one.
- A refusal, whatever its reason, sends zero requests and writes no claim.
- A remote adapter gets no permit while the guard is incomplete.

### How the key rule is tested

- The transport suite runs with a random canary key. The canary must appear in the authentication header received by the fake provider and nowhere else: not in a returned value, an error, a captured log line or any file of the temporary project.
- In one case the fake provider echoes the canary in an error response, in its body and in a header, as a careless provider could. The test asserts that the canary reaches no observable sink: the returned failure, a log line, CLI or MCP output, a studio event, the ledger, a claim or a file of the temporary project.
- One catalog test runs every paid command through the CLI and the MCP server with canary keys in the environment and searches their output, the ledger and the project folder for the canaries.
- A command test runs `keys set`, `keys status` and `keys forget` against a fake keychain. After `forget`, the next call fails with `missing-key`. Against a fake keychain that forgets what it stored, `keys set` refuses and names the environment variable.
- The architecture test restricts `reveal()` to the transport. gitleaks already scans pull requests in CI.

### Threats covered

Trust boundaries: the process and the provider API, the project folder and the tool, a model or an MCP client and the catalog. Bounded contexts are not trust boundaries. A coding agent with shell access runs as the user and can read the environment, which this design does not prevent.

| Threat | Control | Evidence |
| --- | --- | --- |
| A cloned project points a provider at another host, or injects a path, to steal the key | Hosts fixed in code, identifiers validated, redirects refused, all checked before the key is read, for SDK requests too | Transport suite cases with hostile identifiers and a redirect |
| A key leaks through a log, an error, the ledger, a fixture or an MCP response | `ProviderKey` read only by the transport, fixed failure messages, sink redaction, synthetic fixtures | Canary tests, including a provider that echoes the key, and the fixture loader check |
| An agent loop, or text injected into the assistant, triggers repeated paid calls | Generation key reuse, ceiling from the caller and never from the model, session ceiling for assistant turns, budget | Guard tests: a refusal sends zero requests |
| Two commands at once pass the budget check together and overspend | Budget check and claims under one project lock | Guard test with two processes on different generation keys |
| A call is recorded twice, or settled by a process that does not own it | Ledger line once per call id under the lock, owner rule for claims | Guard tests on concurrent settlement and recovery |
| A permit approved for one call pays for another | Permit bound to provider, generation key and claim, usable once | Transport suite cases with a foreign permit |
| A changed input reuses a stale output, such as word timings of older audio | Generation key over the whole request and the audio digest, reuse only of a complete matching output | Suite case that changes each field in turn |
| A timeout, a 5xx or a kill, then a rerun, pays twice | Claim kept, no retry after an uncertain outcome | Transport suite cases with a 5xx and with a provider that never answers |
| A key typed as an argument stays in shell history and process lists | `keys set` reads a hidden prompt or stdin only | Command test |
| The ledger or the budget cannot be read | `spending` refuses the call | Guard test |
| A paid adapter ships before the budget, the claims and the ledger exist | `spending` issues no remote permit until the guard is complete | Guard test |
| On Linux a key stored in memory only is lost without an error | `keys set` refuses a store that does not persist | Command test with a forgetful fake keychain |

## Consequences

### Positive

- A new provider is one adapter folder and one suite run. Use cases do not change.
- No adapter, plain HTTP or SDK, can leak a key it never holds.
- A use case cannot reach a paid adapter without a permit, so budget and ceiling are checked in one place, and commands running at once share one budget.
- A killed command leaves a claim instead of a silent second bill.

### Negative

- Every paid port depends on `providers`, and every paid use case on `spending`. A sixteenth context adds folders.
- After a 5xx or a timeout the user runs the command again and confirms again, even when the provider billed nothing.
- A claim whose owner cannot be shown inactive blocks its call until the owner ends or the person acts.
- Every paid command takes the project lock at least twice, and a command that cannot take it refuses.
- An uncertain call counts against the budget for its full estimate, which can refuse later calls until the person settles it.
- No `.env` loading surprises users who expect it. Linux users without a Secret Service have the environment only.
- Synthetic fixtures encode our reading of the API reference. A wrong reading or an API change passes the tests, and nothing detects it before a user does.
- Estimates can be wrong: rate tables age, and plan prices are unknown to the tool.
- A coding agent with shell access can still read keys from the environment or raise the project budget in its file. Only the git diff shows the second.

### Follow-up

- MDS-23 creates `providers`, the transport, the first suites and the first deadlines. Ticket order follows from the enabling rule: either MDS-44's guard merges before MDS-23 ships a paid adapter, or MDS-23 ships its adapter disabled. MDS-23 does not wait. Its adapter merges with its suites green and no remote permit available, and MDS-44 enables it.
- MDS-44 adds the project lock, the claims, the ledger, the budget, the settlement and recovery rules and the budget requirement for unattended callers, with the guard tests above. It chooses how a lock left by a killed process is taken over, with a test that two processes cannot both hold it. It then lets `spending` issue remote permits. Its criterion "one line per paid call" holds, with the call id and the entry point added to the line. Claims are local state under `.mds/`.
- MDS-33 adds the session ceiling of the assistant and verifies that each AI SDK provider package works with a placeholder key and sends every request through the injected `fetch`.
- MDS-29 gives catalog entries the `estimateOnly` and `maxCost` inputs and records that `keys` commands carry no key value.
- MDS-41's dependency-cruiser rules need no change for `providers`, since they are written per layer. The architecture tests for `reveal()` and for SDK imports come with MDS-23 and MDS-33.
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
- [AI SDK, intercepting fetch requests](https://ai-sdk.dev/cookbook/node/intercept-fetch-requests)
- [keyring-rs](https://github.com/open-source-cooperative/keyring-rs)
