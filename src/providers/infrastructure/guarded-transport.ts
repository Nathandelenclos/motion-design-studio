import type { GenerationKey, ProviderId } from "../../shared/index.js";
import type { Permit } from "../application/permit.js";
import type { ProviderKey } from "../domain/provider-key.js";
import type { ProviderFailure } from "../domain/provider-result.js";

const origins = {
	openai: "https://api.openai.com",
	elevenlabs: "https://api.elevenlabs.io",
	anthropic: "https://api.anthropic.com",
	google: "https://generativelanguage.googleapis.com",
} satisfies Record<ProviderId, string>;

type SessionResult =
	| Readonly<{ kind: "succeeded" | "incomplete" }>
	| ProviderFailure;

type SessionOptions = Readonly<{
	authorization: string;
	redirect: "error";
	signal: AbortSignal;
}>;

export function createGuardedTransport<Request, Result extends SessionResult>(
	provider: ProviderId,
	readKey: () => ProviderKey | undefined,
	timeoutMs: number,
	connect: (
		destination: URL,
		options: SessionOptions,
		request: Request,
	) => Promise<Result>,
	protocol: "https" | "wss" = "https",
) {
	if (
		!Number.isSafeInteger(timeoutMs) ||
		timeoutMs <= 0 ||
		timeoutMs > 2_147_483_647
	) {
		throw new Error("Invalid provider session deadline.");
	}
	return async (
		permit: Permit,
		key: GenerationKey,
		path: string,
		request: Request,
	): Promise<Result | ProviderFailure> => {
		const origin = origins[provider].replace(/^https:/, `${protocol}:`);
		if (
			!/^\/(?!\/)/.test(path) ||
			!/^[!-~]+$/.test(path) ||
			path.includes("\\") ||
			permit.provider !== provider ||
			permit.generationKey !== key
		) {
			return { kind: "refused-request" };
		}
		const destination = new URL(path, origin);
		if (
			destination.origin !== origin ||
			destination.username ||
			destination.password ||
			destination.hash
		) {
			return { kind: "refused-request" };
		}
		if (permit.signal.aborted) return { kind: "cancelled" };
		try {
			await permit.consume();
		} catch {
			return { kind: permit.signal.aborted ? "cancelled" : "refused-request" };
		}
		const deadline = AbortSignal.timeout(timeoutMs);
		const signal = AbortSignal.any([deadline, permit.signal]);
		if (signal.aborted) return { kind: "cancelled" };
		let credential: ProviderKey | undefined;
		try {
			credential = readKey();
		} catch {
			return { kind: "missing-key" };
		}
		if (!credential) return { kind: "missing-key" };
		if (signal.aborted) return { kind: "cancelled" };

		let abort: (() => void) | undefined;
		try {
			const stopped = new Promise<never>((_, reject) => {
				abort = () => reject(new Error("Provider session ended."));
				signal.addEventListener("abort", abort, { once: true });
			});
			const result = await Promise.race([
				stopped,
				connect(
					destination,
					{
						authorization: `Bearer ${credential.reveal()}`,
						redirect: "error",
						signal,
					},
					request,
				),
			]);
			return result.kind === "succeeded" || result.kind === "incomplete"
				? result
				: { kind: result.kind };
		} catch {
			return { kind: "uncertain" };
		} finally {
			if (abort) signal.removeEventListener("abort", abort);
		}
	};
}
