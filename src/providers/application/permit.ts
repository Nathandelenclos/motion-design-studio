import type { GenerationKey, ProviderId } from "../../shared/index.js";

export interface Permit {
	readonly callId: string;
	readonly provider: ProviderId;
	readonly generationKey: GenerationKey;
	readonly signal: AbortSignal;
	consume(): Promise<void>;
}
