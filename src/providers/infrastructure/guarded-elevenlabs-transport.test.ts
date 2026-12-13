import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { readGenerationKey } from "../../shared/index.js";
import type { Permit } from "../application/permit.js";
import { createGuardedElevenLabsTransport } from "./guarded-elevenlabs-transport.js";

const request = {
	voiceId: "6WwXjDDEMyNmFG95zycZ",
	text: "Hello",
	model: "eleven_multilingual_v2",
};

function setup(readKey: () => string | undefined = () => randomUUID()) {
	const key = vi.fn(readKey);
	const fetcher = vi.fn<typeof fetch>();
	const transport = createGuardedElevenLabsTransport(fetcher, key);
	const permit: Permit = {
		callId: randomUUID(),
		provider: "elevenlabs",
		generationKey: readGenerationKey("a".repeat(64)),
		signal: new AbortController().signal,
		consume: vi.fn().mockResolvedValue(undefined),
	};
	return {
		fetcher,
		key,
		permit,
		transport,
		send: () => transport(permit, permit.generationKey, request),
	};
}

it.each([true, false])(
	"retries a proven pre-send failure with recovery %s",
	async (recovers) => {
		const { fetcher, permit, send } = setup();
		const error = new TypeError("fetch failed", {
			cause: { code: "ECONNREFUSED" },
		});
		fetcher.mockRejectedValue(error);
		if (recovers) {
			fetcher
				.mockRejectedValueOnce(error)
				.mockResolvedValueOnce(
					Response.json({}, { headers: { "character-cost": "5" } }),
				);
		}
		await expect(send()).resolves.toMatchObject({
			kind: recovers ? "received" : "unreachable",
		});
		expect(fetcher).toHaveBeenCalledTimes(recovers ? 2 : 3);
		expect(permit.consume).toHaveBeenCalledTimes(1);
	},
);

it.each([
	[undefined, "missing-key"],
	["invalid\nkey", "key-rejected"],
])(
	"refuses an unavailable or invalid credential before fetch (%s)",
	async (value, kind) => {
		const { fetcher, send } = setup(() => value);
		await expect(send()).resolves.toEqual({ kind });
		expect(fetcher).not.toHaveBeenCalled();
	},
);

it("refuses a permit issued to OpenAI before opening the credential", async () => {
	const { fetcher, key, permit, transport } = setup();
	await expect(
		transport({ ...permit, provider: "openai" }, permit.generationKey, request),
	).resolves.toEqual({ kind: "refused-request" });
	expect(permit.consume).not.toHaveBeenCalled();
	expect(key).not.toHaveBeenCalled();
	expect(fetcher).not.toHaveBeenCalled();
});

it("marks an in-flight call uncertain when the total deadline expires", async () => {
	vi.useFakeTimers();
	const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
		const controller = new AbortController();
		setTimeout(() => controller.abort(), ms);
		return controller.signal;
	});
	try {
		const { fetcher, send } = setup();
		fetcher.mockImplementation(
			(_url, options) =>
				new Promise((_resolve, reject) => {
					options?.signal?.addEventListener(
						"abort",
						() => reject(new Error()),
						{ once: true },
					);
				}),
		);
		const pending = send();
		await vi.advanceTimersByTimeAsync(119_999);
		expect(timeout).toHaveBeenCalledExactlyOnceWith(120_000);
		expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await expect(pending).resolves.toEqual({ kind: "uncertain" });
		expect(fetcher).toHaveBeenCalledTimes(1);
	} finally {
		timeout.mockRestore();
		vi.useRealTimers();
	}
});

it("stops an oversized response stream and keeps the outcome uncertain", async () => {
	const { fetcher, send } = setup();
	const cancel = vi.fn();
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new Uint8Array(1));
			controller.enqueue(new Uint8Array(48 * 1024 * 1024));
		},
		cancel,
	});
	fetcher.mockResolvedValue(
		new Response(body, {
			headers: { "character-cost": "5" },
		}),
	);
	await expect(send()).resolves.toEqual({ kind: "uncertain" });
	expect(cancel).toHaveBeenCalledTimes(1);
	expect(fetcher).toHaveBeenCalledTimes(1);
});
