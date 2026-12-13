import { providerKeyEnvironment } from "../../shared/index.js";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import type { SendSoundEffectRequest, SendTimedSpeechRequest } from "../application/elevenlabs-transport.js";
import type { GenerationKey } from "../../shared/index.js";
import type { Permit } from "../application/permit.js";
import { ProviderKey } from "../domain/provider-key.js";
import type { ProviderFailureKind } from "../domain/provider-result.js";

const endpoint = "https://api.elevenlabs.io/v1";
const deadlineMs = 120_000;
const maxSpeechBytes = 48 * 1024 * 1024;
const maxErrorBytes = 16 * 1024;
const maxAttempts = 3;
const providerError = z.object({
	detail: z.object({
		code: z.string().optional(),
		status: z.string().optional(),
	}),
});
const connectionError = z.object({ cause: z.object({ code: z.string() }) });
const failedBeforeSend = new Set([
	"ENOTFOUND",
	"EAI_AGAIN",
	"ECONNREFUSED",
	"UND_ERR_CONNECT_TIMEOUT",
]);
// https://elevenlabs.io/docs/eleven-api/resources/errors
const retryable429 = new Set(["rate_limit_exceeded", "system_busy"]);
const quotaErrors = new Set(["quota_exceeded", "insufficient_credits"]);
const invalidRequests = new Set([
	"max_character_limit_exceeded",
	"text_too_long",
	"voice_not_found",
	"invalid_voice_id",
	"invalid_model_id",
	"invalid_parameters",
	"unsupported_model",
]);
const final429 = new Set([
	"concurrent_limit_exceeded",
	"too_many_concurrent_requests",
	"daily_generation_limit_reached",
]);

async function readJson(response: Response, limit: number): Promise<unknown> {
	if (!response.body) throw new Error("Missing provider body.");
	const reader = response.body.getReader();
	const decoder = new TextDecoder("utf-8", { fatal: true });
	let bytes = 0;
	let body = "";
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) return JSON.parse(body + decoder.decode());
			bytes += value.byteLength;
			if (bytes > limit)
				throw new Error("Provider response exceeds its size limit.");
			body += decoder.decode(value, { stream: true });
		}
	} finally {
		void reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
}

async function classify(response: Response): Promise<{
	kind: ProviderFailureKind;
	retry?: boolean;
}> {
	switch (response.status) {
		case 401:
			return { kind: "key-rejected" };
		case 402:
			return { kind: "quota-exhausted" };
		case 403:
		case 404:
		case 422:
			return { kind: "refused-request" };
		case 400:
		case 429: {
			const parsed = providerError.safeParse(
				await readJson(response, maxErrorBytes),
			);
			if (!parsed.success) break;
			const code = parsed.data.detail.code ?? parsed.data.detail.status ?? "";
			if (quotaErrors.has(code)) return { kind: "quota-exhausted" };
			if (response.status === 400 && invalidRequests.has(code))
				return { kind: "refused-request" };
			if (response.status === 429 && retryable429.has(code))
				return { kind: "rate-limited", retry: true };
			if (response.status === 429 && final429.has(code))
				return { kind: "rate-limited" };
			break;
		}
	}
	return { kind: "uncertain" };
}

function retryDelay(header: string | null, attempt: number): number {
	if (header !== null && /^\d+$/.test(header)) return Number(header) * 1000;
	const at = header === null ? Number.NaN : Date.parse(header);
	return Number.isFinite(at)
		? Math.max(0, at - Date.now())
		: 250 * 2 ** attempt + Math.random() * 250;
}

export function createGuardedElevenLabsTransport(
	fetcher: typeof fetch,
	readKey: () => string | undefined,
): SendTimedSpeechRequest {
	const send = createGuardedElevenLabsRequest(fetcher, readKey);
	return async (permit, key, { voiceId, text, model }) => {
		if (!/^[A-Za-z0-9]{20}$/.test(voiceId)) return { kind: "refused-request" };
		return send(permit, key, `/text-to-speech/${voiceId}/with-timestamps?output_format=wav_24000`,
			{ text, model_id: model }, async (response) => ({ body: await readJson(response, maxSpeechBytes) }));
	};
}

export function createGuardedSoundEffectTransport(
	fetcher: typeof fetch,
	readKey: () => string | undefined,
): SendSoundEffectRequest {
	const send = createGuardedElevenLabsRequest(fetcher, readKey);
	return (permit, key, { text, model, durationSeconds, settings }) =>
		send(permit, key, "/sound-generation?output_format=wav_24000",
			{ text, model_id: model, duration_seconds: durationSeconds, loop: settings.loop, prompt_influence: settings.promptInfluence },
			async (response) => {
				if (!response.body) throw new Error("Missing audio.");
				const reader = response.body.getReader();
				const audio = new Uint8Array(4 * 1024 * 1024);
				let length = 0;
				try {
					for (;;) {
						const { value, done } = await reader.read();
						if (done) return { audio: audio.slice(0, length) };
						audio.set(value, length);
						length += value.length;
					}
				} finally {
					void reader.cancel().catch(() => undefined);
					reader.releaseLock();
				}
			});
}

function createGuardedElevenLabsRequest(fetcher: typeof fetch, readKey: () => string | undefined) {
	return async <T extends object>(
		permit: Permit,
		key: GenerationKey,
		path: string,
		payload: object,
		readBody: (response: Response) => Promise<T>,
	): Promise<({ kind: "received"; credits: number } & T) | { kind: ProviderFailureKind }> => {
		if (permit.signal.aborted) return { kind: "cancelled" };
		if (
			permit.provider !== "elevenlabs" ||
			permit.generationKey !== key
		)
			return { kind: "refused-request" };
		try {
			await permit.consume();
		} catch {
			return { kind: "refused-request" };
		}
		let credential: ProviderKey;
		try {
			const value = readKey();
			if (!value) return { kind: "missing-key" };
			credential = new ProviderKey(value);
		} catch {
			return { kind: "key-rejected" };
		}
		const signal = AbortSignal.any([
			permit.signal,
			AbortSignal.timeout(deadlineMs),
		]);
		const stopAt = Date.now() + deadlineMs;
		const url = `${endpoint}${path}`;
		const body = JSON.stringify(payload);
		for (let attempt = 0; attempt < maxAttempts; attempt++) {
			if (permit.signal.aborted) return { kind: "cancelled" };
			let response: Response;
			try {
				response = await fetcher(url, {
					method: "POST",
					body,
					headers: {
						"content-type": "application/json",
						"xi-api-key": credential.reveal(),
					},
					redirect: "error",
					signal,
				});
			} catch (error) {
				const parsed = connectionError.safeParse(error);
				if (
					signal.aborted ||
					!parsed.success ||
					!failedBeforeSend.has(parsed.data.cause.code)
				)
					return { kind: "uncertain" };
				if (attempt + 1 === maxAttempts || !(await backoff(null, attempt)))
					return { kind: permit.signal.aborted ? "cancelled" : "unreachable" };
				continue;
			}
			try {
				if (signal.aborted || response.redirected) return { kind: "uncertain" };
				if (response.status === 200) {
					const reported = response.headers.get("character-cost");
					if (reported === null || !/^\d{1,12}$/.test(reported))
						return { kind: "uncertain" };
					const body = await readBody(response);
					return signal.aborted
						? { kind: "uncertain" }
						: { kind: "received", credits: Number(reported), ...body };
				}
				const { kind, retry } = await classify(response);
				if (!retry || attempt + 1 === maxAttempts) return { kind };
				if (!(await backoff(response.headers.get("retry-after"), attempt)))
					return { kind: permit.signal.aborted ? "cancelled" : kind };
			} catch {
				return { kind: "uncertain" };
			} finally {
				void response.body?.cancel().catch(() => undefined);
			}
		}
		return { kind: "uncertain" };

		async function backoff(header: string | null, attempt: number) {
			const delay = retryDelay(header, attempt);
			if (Date.now() + delay >= stopAt) return false;
			try {
				await wait(delay, undefined, { signal });
				return true;
			} catch {
				return false;
			}
		}
	};
}

export const elevenLabsTransport = createGuardedElevenLabsTransport(
	(...args) => fetch(...args),
	() => process.env[providerKeyEnvironment.elevenlabs],
);
export const elevenLabsSoundEffectTransport = createGuardedSoundEffectTransport(
	(...args) => fetch(...args),
	() => process.env[providerKeyEnvironment.elevenlabs],
);
