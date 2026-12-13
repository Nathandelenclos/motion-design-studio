import { providerKeyEnvironment } from "../../shared/index.js";
import process from "node:process";
import { z } from "zod";
import { ProviderKey } from "../domain/provider-key.js";
import type { ProviderFailureKind } from "../domain/provider-result.js";

export const openAiOrigin = "https://api.openai.com";

export function readOpenAiKey() {
	const value = process.env[providerKeyEnvironment.openai];
	return value ? new ProviderKey(value) : undefined;
}

export function openAiRequestHeaders(readKey: () => ProviderKey | undefined, callId: string) {
	try {
		const key = readKey();
		if (key) return { Authorization: `Bearer ${key.reveal()}`, "X-Client-Request-Id": callId };
	} catch {
		// Credential errors must not carry the source value.
	}
}

export async function readOpenAiJson(response: Response, limit: number): Promise<unknown> {
	if (!response.body) throw new Error("Missing OpenAI response body.");
	const reader = response.body.getReader();
	const decoder = new TextDecoder("utf-8", { fatal: true });
	let bytes = 0;
	let body = "";
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) return JSON.parse(body + decoder.decode());
			bytes += value.byteLength;
			if (bytes > limit) throw new Error("OpenAI response exceeds its size limit.");
			body += decoder.decode(value, { stream: true });
		}
	} finally {
		void reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
}

const errorSchema = z.object({ error: z.object({ code: z.string() }) });

export async function openAiRejection(reply: Response): Promise<ProviderFailureKind | undefined> {
	if (reply.status === 401) return "key-rejected";
	if (reply.status === 403 || reply.status === 404) return "refused-request";
	if (reply.status !== 429) return;
	const error = errorSchema.safeParse(await readOpenAiJson(reply, 8192));
	if (!error.success) return;
	if (error.data.error.code === "insufficient_quota") return "quota-exhausted";
	if (error.data.error.code === "rate_limit_exceeded") return "rate-limited";
}

export async function probeOpenAiModel(
	fetchModel: typeof fetch,
	model: string,
	headers: Record<string, string>,
	signal: AbortSignal,
): Promise<"available" | ProviderFailureKind> {
	const reply = await fetchModel(`${openAiOrigin}/v1/models/${encodeURIComponent(model)}`, {
		method: "GET", headers, redirect: "error", signal,
	});
	try {
		if (reply.redirected || signal.aborted) return "unreachable";
		if (reply.status === 200) return "available";
		return await openAiRejection(reply) ?? "unreachable";
	} finally {
		void reply.body?.cancel().catch(() => undefined);
	}
}
