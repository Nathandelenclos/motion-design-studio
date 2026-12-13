import type { GenerationKey, ProviderId } from "../../shared/index.js";

export interface Permit {
	readonly callId: string;
	readonly provider: ProviderId;
	readonly generationKey: GenerationKey;
	readonly signal: AbortSignal;
	consume(): Promise<void>;
}

export function trackPermitConsumption(permit: Permit) {
	let consumed = false;
	return {
		get consumed() { return consumed; },
		permit: Object.freeze({
			...permit,
			async consume() {
				await permit.consume();
				consumed = true;
			},
		}),
	};
}
