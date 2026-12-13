import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import { OpenAiSpeechSynthesizer } from "../../src/narration/infrastructure/openai-speech-synthesizer.js";
import { ProviderKey } from "../../src/providers/index.js";
import { createGuardedOpenAiRealtime } from "../../src/providers/infrastructure/guarded-openai-realtime.js";

export const usage = {
	total_tokens: 24,
	input_tokens: 20,
	output_tokens: 4,
	input_token_details: { text_tokens: 20, cached_tokens: 13, cached_tokens_details: { text_tokens: 13 } },
	output_token_details: { text_tokens: 2, audio_tokens: 2, reasoning_tokens: 1 },
};

export function openAiSpeechFixture(options: {
	receipt?: unknown;
	status?: string;
	probeStatus?: number;
	probeCode?: string;
	handshakeFailure?: boolean;
	badSession?: boolean;
	duplicateSessionUpdate?: boolean;
	stopBeforeStart?: boolean;
	stopAfterStart?: boolean;
	stopAfterAudio?: boolean;
	failStart?: boolean;
	audio?: string[];
	setupMs?: number;
	responseMs?: number;
} = {}) {
	const canary = randomUUID();
	const handshakes: { url: string; headers: Record<string, string> }[] = [];
	const updates: unknown[] = [];
	const starts: unknown[] = [];
	const cancels: unknown[] = [];
	const connected = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	let closed = 0;
	const fetch = vi.fn<typeof globalThis.fetch>(async () =>
		new Response(JSON.stringify({ error: { code: options.probeCode, message: canary } }), {
			status: options.probeStatus ?? 500,
			headers: { "X-Echo": canary },
		}),
	);

	class FakeSocket extends EventTarget {
		readyState: WebSocket["readyState"] = 0;

		constructor(url: string, { headers }: { headers: Record<string, string> }) {
			super();
			handshakes.push({ url, headers });
			queueMicrotask(() => {
				if (options.handshakeFailure) {
					this.dispatchEvent(new Event("error"));
					this.dispatchEvent(new Event("close"));
					return;
				}
				this.readyState = 1;
				this.dispatchEvent(new Event("open"));
				connected.resolve();
				if (!options.stopBeforeStart) this.emit({ type: "session.created" });
			});
		}

		emit(event: unknown) {
			this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
		}

		send(message: string) {
			const event = JSON.parse(message);
			if (event.type === "response.cancel") {
				cancels.push(event);
			} else if (event.type === "session.update") {
				updates.push(event);
				const updated = {
					type: "session.updated",
					session: {
						...event.session, model: options.badSession ? "wrong" : "gpt-realtime-2.1-mini",
					},
				};
				queueMicrotask(() => {
					this.emit(updated);
					if (options.duplicateSessionUpdate) this.emit(updated);
				});
			} else if (event.type === "response.create") {
				starts.push(event);
				if (options.failStart) throw new Error(canary);
				queueMicrotask(() => {
					started.resolve();
					const audioPart = { response_id: "resp_fake", item_id: "item_fake", output_index: 0, content_index: 0 };
					this.emit({ type: "response.created", response: { id: "resp_fake" } });
					if (options.stopAfterStart) return;
					this.emit({
						type: "response.done", response: { id: "mismatched", status: "failed", usage },
					});
					this.emit({
						type: "response.output_audio.delta", ...audioPart, response_id: "mismatched", delta: "AA==",
					});
					for (const delta of options.audio ?? ["AQA=", "AgA="]) {
						this.emit({ type: "response.output_audio.delta", ...audioPart, delta });
					}
					this.emit({ type: "response.output_audio.done", ...audioPart, transcript: canary });
					if (options.stopAfterAudio) return;
					this.emit({
						type: "response.done",
						response: {
							id: "resp_fake",
							status: options.status ?? "completed",
							usage: Object.hasOwn(options, "receipt") ? options.receipt : usage,
							status_details: { error: { message: canary } },
						},
					});
				});
			} else throw new Error("Unexpected test event.");
		}

		close() {
			closed++;
			this.readyState = 3;
		}
	}

	const transport = createGuardedOpenAiRealtime(
		() => FakeSocket, fetch, () => new ProviderKey(canary), options.setupMs, () => options.responseMs ?? 250,
	);
	return {
		synthesizer: new OpenAiSpeechSynthesizer(transport), started: started.promise, connected: connected.promise,
		fetch, canary, handshakes, updates, starts, cancels, get closed() { return closed; },
	};
}
