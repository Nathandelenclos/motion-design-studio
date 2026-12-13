import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { readGenerationKey } from "../../shared/index.js";
import { openAiRealtimeModel } from "../application/openai-realtime.js";
import { ProviderKey } from "../domain/provider-key.js";
import { createGuardedOpenAiRealtime } from "./guarded-openai-realtime.js";

const key = readGenerationKey("a".repeat(64));
const request = {
	model: openAiRealtimeModel,
	voice: "marin",
	instructions: "Read the text verbatim.",
	narration: "Test audio.",
	maxOutputTokens: 300,
};
const permit = (signal = new AbortController().signal) => ({
	callId: randomUUID(),
	provider: "openai" as const,
	generationKey: key,
	signal,
	consume: vi.fn().mockResolvedValueOnce(undefined).mockRejectedValue(new Error()),
});

function harness({ failHandshake = false, missingKey = false } = {}) {
	const canary = randomUUID();
	const readKey = vi.fn(() => missingKey ? undefined : new ProviderKey(canary));
	const dial = vi.fn();
	const close = vi.fn();
	const fetchModel = vi.fn<typeof fetch>(async () => {
		throw new Error(canary);
	});
	class Socket extends EventTarget {
		readonly readyState = 1;
		constructor(url: string, options: { headers: Record<string, string> }) {
			super();
			dial(url, options);
			queueMicrotask(() => {
				if (failHandshake) {
					this.dispatchEvent(new Event("error"));
					this.dispatchEvent(new Event("close"));
					return;
				}
				this.dispatchEvent(new Event("open"));
				this.dispatchEvent(new MessageEvent("message", {
					data: JSON.stringify({ type: "session.created" }),
				}));
			});
		}
		send() {}
		close = close;
	}
	const send = createGuardedOpenAiRealtime(() => Socket, fetchModel, readKey, 25);
	return { send, readKey, dial, close, fetchModel, canary };
}

describe("guarded provider transport", () => {
	it("validates the provider, generation key and fixed model before reading a key or consuming the permit", async () => {
		const { send, readKey, dial } = harness();
		const receive = vi.fn();
		const approval = permit();
		const wrongKey = readGenerationKey("b".repeat(64));
		await expect(send(approval, wrongKey, request, receive)).resolves.toEqual({ kind: "refused-request" });
		await expect(send({ ...approval, provider: "elevenlabs" }, key, request, receive)).resolves.toEqual({ kind: "refused-request" });
		await expect(send(approval, key, { ...request, model: "//example.invalid" }, receive)).resolves.toEqual({ kind: "refused-request" });
		expect(approval.consume).not.toHaveBeenCalled();
		expect(readKey).not.toHaveBeenCalled();
		expect(dial).not.toHaveBeenCalled();
	});

	it("authorizes one socket and gives the adapter only the parsed event and narrow controls", async () => {
		const { send, dial, canary, close } = harness();
		const receive = vi.fn(() => ({ done: true }));
		const approval = permit();
		await expect(send(approval, key, request, receive)).resolves.toEqual({ done: true });
		expect(dial).toHaveBeenCalledWith(
			`wss://api.openai.com/v1/realtime?model=${openAiRealtimeModel}`,
			{ headers: { Authorization: `Bearer ${canary}`, "X-Client-Request-Id": approval.callId } },
		);
		expect(receive.mock.calls).toEqual([
			[{ type: "session.created" }, { send: expect.any(Function), start: expect.any(Function) }],
		]);
		expect(JSON.stringify(receive.mock.calls)).not.toContain(canary);
		await expect(send(approval, key, request, receive)).resolves.toEqual({ kind: "refused-request" });
		expect(dial).toHaveBeenCalledTimes(1);
		expect(close).toHaveBeenCalledTimes(1);
	});

	it("owns the redirect-free probe under the same permit and strips thrown details", async () => {
		const { send, dial, fetchModel, canary } = harness({ failHandshake: true });
		const approval = permit();
		const result = await send(approval, key, request, vi.fn());
		expect(result).toEqual({ kind: "unreachable" });
		expect(JSON.stringify(result)).not.toContain(canary);
		expect(fetchModel).toHaveBeenCalledExactlyOnceWith(
			`https://api.openai.com/v1/models/${openAiRealtimeModel}`,
			expect.objectContaining({
				redirect: "error",
				headers: { Authorization: `Bearer ${canary}`, "X-Client-Request-Id": approval.callId },
			}),
		);
		expect(approval.consume).toHaveBeenCalledTimes(1);
		expect(dial).toHaveBeenCalledTimes(1);
	});

	it("closes a stalled socket at the deadline and cancels an active setup", async () => {
		const { send, close } = harness();
		await expect(send(permit(), key, request, () => undefined)).resolves.toEqual({ kind: "unreachable" });
		const controller = new AbortController();
		const active = send(permit(controller.signal), key, request, () => {
			controller.abort(new Error(randomUUID()));
		});
		await expect(active).resolves.toEqual({ kind: "cancelled" });
		expect(close).toHaveBeenCalledTimes(2);
	});

	it("reports missing credentials and preflight cancellation without a connection", async () => {
		const { send, dial, readKey } = harness({ missingKey: true });
		await expect(send(permit(), key, request, vi.fn())).resolves.toEqual({ kind: "missing-key" });
		await expect(send(permit(AbortSignal.abort()), key, request, vi.fn())).resolves.toEqual({ kind: "cancelled" });
		expect(readKey).toHaveBeenCalledTimes(1);
		expect(dial).not.toHaveBeenCalled();
	});
});
