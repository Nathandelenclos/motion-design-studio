import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { readGenerationKey } from "../../shared/index.js";
import { ProviderKey } from "../domain/provider-key.js";
import { createGuardedTransport } from "./guarded-transport.js";

const key = readGenerationKey("a".repeat(64));
const permit = (signal = new AbortController().signal) => ({
	callId: randomUUID(),
	provider: "openai" as const,
	generationKey: key,
	signal,
	consume: vi
		.fn()
		.mockResolvedValueOnce(undefined)
		.mockRejectedValue(new Error()),
});

describe("guarded provider transport", () => {
	it("binds the destination and request before looking up a credential or consuming a permit", async () => {
		const connect = vi.fn();
		const readKey = vi.fn();
		const send = createGuardedTransport("openai", readKey, 100, connect);
		const approval = permit();
		const wrongKey = readGenerationKey("b".repeat(64));
		await expect(
			send(approval, wrongKey, "/v1/realtime", null),
		).resolves.toEqual({
			kind: "refused-request",
		});
		await expect(
			send(approval, key, "//example.invalid/v1/realtime", null),
		).resolves.toEqual({
			kind: "refused-request",
		});
		await expect(
			send({ ...approval, provider: "elevenlabs" }, key, "/v1/realtime", null),
		).resolves.toEqual({
			kind: "refused-request",
		});
		expect(approval.consume).not.toHaveBeenCalled();
		expect(readKey).not.toHaveBeenCalled();
		expect(connect).not.toHaveBeenCalled();
	});

	it("uses a single authenticated session and refuses redirects without leaking a canary", async () => {
		const canary = randomUUID();
		const credential = new ProviderKey(canary);
		expect(
			[
				String(credential),
				JSON.stringify(credential),
				inspect(credential),
			].join(),
		).not.toContain(canary);
		const connect = vi.fn(async () => {
			throw new Error(canary);
		});
		const send = createGuardedTransport(
			"openai",
			() => credential,
			100,
			connect,
		);
		const approval = permit();
		const result = await send(approval, key, "/v1/realtime", null);
		expect(result).toEqual({ kind: "uncertain" });
		expect(JSON.stringify(result)).not.toContain(canary);
		expect(connect).toHaveBeenCalledWith(
			new URL("https://api.openai.com/v1/realtime"),
			expect.objectContaining({
				authorization: `Bearer ${canary}`,
				redirect: "error",
			}),
			null,
		);
		await expect(send(approval, key, "/v1/realtime", null)).resolves.toEqual({
			kind: "refused-request",
		});
		expect(connect).toHaveBeenCalledTimes(1);
	});

	it("uses the registered secure WebSocket origin and strips remote failure details", async () => {
		const canary = randomUUID();
		const connect = vi.fn(async () => ({
			kind: "uncertain" as const,
			body: canary,
			headers: { echo: canary },
		}));
		const send = createGuardedTransport(
			"openai",
			() => new ProviderKey(canary),
			100,
			connect,
			"wss",
		);
		expect(await send(permit(), key, "/v1/realtime", null)).toEqual({
			kind: "uncertain",
		});
		expect(connect).toHaveBeenCalledWith(
			new URL("wss://api.openai.com/v1/realtime"),
			expect.objectContaining({ redirect: "error" }),
			null,
		);
		expect(connect).toHaveBeenCalledTimes(1);
	});

	it("bounds a stalled session and cancels an active session via its signal", async () => {
		const connect = vi.fn(
			async (_url: URL, { signal }: { signal: AbortSignal }) =>
				new Promise<never>((_, reject) => {
					signal.addEventListener("abort", () => reject(signal.reason), {
						once: true,
					});
				}),
		);
		const send = createGuardedTransport(
			"openai",
			() => new ProviderKey(randomUUID()),
			10,
			connect,
		);
		await expect(send(permit(), key, "/v1/realtime", null)).resolves.toEqual({
			kind: "uncertain",
		});
		const controller = new AbortController();
		const active = send(permit(controller.signal), key, "/v1/realtime", null);
		await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2), {
			interval: 1,
		});
		controller.abort(new Error(randomUUID()));
		await expect(active).resolves.toEqual({ kind: "uncertain" });
	});

	it("reports missing credentials and preflight cancellation without a connection", async () => {
		const connect = vi.fn();
		const send = createGuardedTransport(
			"openai",
			() => undefined,
			100,
			connect,
		);
		await expect(send(permit(), key, "/v1/realtime", null)).resolves.toEqual({
			kind: "missing-key",
		});
		await expect(
			send(permit(AbortSignal.abort()), key, "/v1/realtime", null),
		).resolves.toEqual({ kind: "cancelled" });
		expect(connect).not.toHaveBeenCalled();
	});
});
