import process from "node:process";

import {
	acceptsOpenAiVoice,
	openAiRealtimeModel,
	type OpenAiRealtimeTransport,
	type RealtimeEvent,
	realtimeSettings,
} from "../application/openai-realtime.js";
import { ProviderKey } from "../domain/provider-key.js";
import type { ProviderFailureKind } from "../domain/provider-result.js";
import { NodeRealtimeSocket } from "./node-realtime-socket.js";

const endpoint = `wss://api.openai.com/v1/realtime?model=${openAiRealtimeModel}`;
const modelEndpoint = `https://api.openai.com/v1/models/${openAiRealtimeModel}`;
const maxMessageChars = 13_120_000;
const maxProbeBytes = 8192;

type Socket = Pick<
	WebSocket,
	"addEventListener" | "removeEventListener" | "close" | "send" | "readyState"
>;
type SocketConstructor = new (
	url: string,
	options: { headers: Record<string, string> },
) => Socket;

function record(value: unknown): Record<string, unknown> | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return;
	return value as Record<string, unknown>;
}

function confirms(expected: unknown, actual: unknown): boolean {
	if (Array.isArray(expected)) {
		return (
			Array.isArray(actual) &&
			actual.length === expected.length &&
			expected.every((value, i) => confirms(value, actual[i]))
		);
	}
	const fields = record(expected);
	if (!fields) return expected === actual;
	const received = record(actual);
	return (
		received !== undefined &&
		Object.entries(fields).every(([key, value]) =>
			confirms(value, received[key]),
		)
	);
}

async function probeFailure(
	fetchModel: typeof fetch,
	headers: Record<string, string>,
	signal: AbortSignal,
): Promise<ProviderFailureKind> {
	const reply = await fetchModel(modelEndpoint, {
		method: "GET",
		headers,
		redirect: "error",
		signal,
	});
	const reader = reply.body?.getReader();
	try {
		if (reply.status === 401) return "key-rejected";
		if (reply.status === 403 || reply.status === 404) return "refused-request";
		if (reply.status !== 429 || !reader) return "unreachable";
		const decoder = new TextDecoder("utf-8", { fatal: true });
		let bytes = 0;
		let body = "";
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			bytes += value.byteLength;
			if (bytes > maxProbeBytes) return "unreachable";
			body += decoder.decode(value, { stream: true });
		}
		const error = record(record(JSON.parse(body + decoder.decode()))?.error);
		if (error?.code === "insufficient_quota") return "quota-exhausted";
		if (error?.code === "rate_limit_exceeded") return "rate-limited";
		return "unreachable";
	} finally {
		void reader?.cancel().catch(() => undefined);
	}
}

export function createGuardedOpenAiRealtime(
	socketConstructor: () => SocketConstructor,
	fetchModel: typeof fetch,
	readKey: () => ProviderKey | undefined,
	setupMs = 10_000,
	responseMs = (cap: number) => 30_000 + 50 * cap,
): OpenAiRealtimeTransport {
	return async (permit, key, request, receive) => {
		if (
			permit.provider !== "openai" ||
			permit.generationKey !== key ||
			request.model !== openAiRealtimeModel ||
			!acceptsOpenAiVoice(request.voice) ||
			!Number.isInteger(request.maxOutputTokens) ||
			request.maxOutputTokens < 1 ||
			request.maxOutputTokens > 4096
		)
			return { kind: "refused-request" };
		if (permit.signal.aborted) return { kind: "cancelled" };
		try {
			await permit.consume();
		} catch {
			return { kind: permit.signal.aborted ? "cancelled" : "refused-request" };
		}
		if (permit.signal.aborted) return { kind: "cancelled" };
		let credential: ProviderKey | undefined;
		try {
			credential = readKey();
		} catch {
			return { kind: "missing-key" };
		}
		if (!credential) return { kind: "missing-key" };
		const headers = {
			Authorization: `Bearer ${credential.reveal()}`,
			"X-Client-Request-Id": permit.callId,
		};
		const setup = new AbortController();
		const expected = realtimeSettings(request);
		const Socket = socketConstructor();
		let socket: Socket;
		try {
			socket = new Socket(endpoint, { headers });
		} catch {
			return { kind: "unreachable" };
		}
		return new Promise((resolve) => {
			let opened = false;
			let updated = false;
			let started = false;
			let probing = false;
			let finished = false;
			let currentEvent: RealtimeEvent | undefined;
			let responseId: string | undefined;
			let deadline = setTimeout(expired, setupMs);

			function finish(result: Parameters<typeof resolve>[0]) {
				if (finished) return;
				finished = true;
				clearTimeout(deadline);
				setup.abort();
				permit.signal.removeEventListener("abort", cancel);
				socket.removeEventListener("open", open);
				socket.removeEventListener("message", message);
				socket.removeEventListener("error", connectionLost);
				socket.removeEventListener("close", connectionLost);
				try {
					socket.close();
				} catch {
					// The lifetime has ended even when the socket is already closed.
				}
				resolve(result);
			}

			function stop(kind: ProviderFailureKind) {
				finish({ kind: started ? "uncertain" : kind });
			}

			function expired() {
				stop("unreachable");
			}

			function open() {
				opened = true;
			}

			function connectionLost() {
				if (opened) {
					stop("unreachable");
				} else if (!probing) {
					probing = true;
					void probeFailure(fetchModel, headers, setup.signal).then(stop, () =>
						stop("unreachable"),
					);
				}
			}

			function cancel() {
				if (started && socket.readyState === 1) {
					try {
						socket.send(
							JSON.stringify({
								type: "response.cancel",
								...(responseId && { response_id: responseId }),
							}),
						);
					} catch {
						// A local cancellation still leaves the charge uncertain.
					}
				}
				stop("cancelled");
			}

			const controls = Object.freeze({
				send() {
					if (finished || updated || currentEvent?.type !== "session.created")
						throw new Error("Session update refused.");
					updated = true;
					socket.send(
						JSON.stringify({ type: "session.update", session: expected }),
					);
				},
				start() {
					if (
						finished ||
						started ||
						!updated ||
						currentEvent?.type !== "session.updated" ||
						!confirms(
							{ ...expected, model: request.model },
							currentEvent.session,
						)
					) {
						throw new Error("Generation start refused.");
					}
					const payload = JSON.stringify({
						type: "response.create",
						response: {
							conversation: "none",
							max_output_tokens: request.maxOutputTokens,
							input: [
								{
									type: "message",
									role: "user",
									content: [{ type: "input_text", text: request.narration }],
								},
							],
						},
					});
					started = true;
					clearTimeout(deadline);
					deadline = setTimeout(expired, responseMs(request.maxOutputTokens));
					socket.send(payload);
				},
			});

			function message(event: Event) {
				if (finished || probing) return;
				try {
					const data: unknown = (event as MessageEvent).data;
					if (typeof data !== "string" || data.length > maxMessageChars)
						throw new Error("Invalid session message.");
					const fields = record(JSON.parse(data));
					if (!fields || typeof fields.type !== "string")
						throw new Error("Invalid session event.");
					if (started && !responseId && fields.type === "response.created") {
						const id = record(fields.response)?.id;
						if (typeof id === "string" && /^[\w-]{1,128}$/.test(id))
							responseId = id;
					}
					currentEvent = { ...fields, type: fields.type };
					const result = receive(currentEvent, controls);
					if (result !== undefined) finish(result);
				} catch {
					stop("refused-request");
				} finally {
					currentEvent = undefined;
				}
			}

			socket.addEventListener("open", open);
			socket.addEventListener("message", message);
			socket.addEventListener("error", connectionLost);
			socket.addEventListener("close", connectionLost);
			permit.signal.addEventListener("abort", cancel, { once: true });
			if (permit.signal.aborted) cancel();
		});
	};
}

export const openAiRealtimeTransport = createGuardedOpenAiRealtime(
	() => NodeRealtimeSocket,
	(...args) => fetch(...args),
	() => {
		const value = process.env.OPENAI_API_KEY;
		return value ? new ProviderKey(value) : undefined;
	},
);
