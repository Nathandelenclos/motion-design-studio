import type { Cost } from "../../shared/domain/cost.js";

export type ProviderFailureKind =
	| "missing-key"
	| "key-rejected"
	| "rate-limited"
	| "quota-exhausted"
	| "refused-request"
	| "cancelled"
	| "unreachable"
	| "uncertain";

export type ProviderFailure = Readonly<{ kind: ProviderFailureKind }>;

export type ReportedUsage = Readonly<{
	cost: Cost;
	units: Readonly<{
		characters?: number;
		credits?: number;
		seconds?: number;
		inputTokens?: number;
		outputTokens?: number;
	}>;
}>;
