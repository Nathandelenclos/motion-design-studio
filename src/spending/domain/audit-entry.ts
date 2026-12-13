import { type Cost, cost } from "../../shared/domain/cost.js";
import {
	type ProviderId,
	readProviderId,
} from "../../shared/domain/provider.js";
import {
	type Claim,
	callId,
	commands,
	entryPoints,
	matching,
	member,
	outcomes,
	readSpendingTime,
	readUsage,
	record,
	videoSlug,
} from "./paid-call.js";

export const auditEvents = [
	"grant-created",
	"grant-raised",
	"grant-replaced",
	"grant-revoked",
	"reservation",
	"settlement",
	"refund",
	"expiry",
	"release",
] as const;
export const auditActors = [...entryPoints, "terminal", "recovery"] as const;
export const auditOutcomes = [
	...outcomes,
	"approved",
	"revoked",
	"reserved",
	"released",
	"refunded",
	"expired",
] as const;

export type SpendingAuditDecision = Readonly<{
	event: (typeof auditEvents)[number];
	actor: (typeof auditActors)[number];
	outcome: (typeof auditOutcomes)[number];
	grantId?: string;
	callId?: string;
	video?: string;
	provider?: ProviderId;
	operation: Claim["command"] | "spending-grant" | "costs-settle" | "recover";
	estimateUsdMicros: Cost;
	settledUsdMicros?: Cost;
	settledCredits?: number;
}>;

export type SpendingAuditEntry = SpendingAuditDecision &
	Readonly<{
		time: string;
		projectId: string;
	}>;

export function readSpendingAuditEntry(
	input: unknown,
	projectId: string,
): SpendingAuditEntry {
	const value = record(input);
	if (value.projectId !== projectId) throw new Error("Invalid audit project.");
	return {
		projectId,
		time: readSpendingTime(value.time),
		event: member(value.event, auditEvents),
		actor: member(value.actor, auditActors),
		outcome: member(value.outcome, auditOutcomes),
		operation: member(value.operation, [
			...commands,
			"spending-grant",
			"costs-settle",
			"recover",
		]),
		estimateUsdMicros: cost(value.estimateUsdMicros),
		...(value.grantId !== undefined && { grantId: callId(value.grantId) }),
		...(value.callId !== undefined && { callId: callId(value.callId) }),
		...(value.video !== undefined && {
			video: matching(value.video, videoSlug),
		}),
		...(value.provider !== undefined && {
			provider: readProviderId(value.provider),
		}),
		...(value.settledUsdMicros !== undefined && {
			settledUsdMicros: cost(value.settledUsdMicros),
		}),
		...(value.settledCredits !== undefined && {
			settledCredits: readUsage({ credits: value.settledCredits }).credits,
		}),
	};
}

export function callAuditFields(claim: Claim) {
	const { callId, grantId, provider, video, command, entryPoint, estimate } =
		claim;
	return {
		callId,
		grantId,
		provider,
		video,
		operation: command,
		actor: entryPoint,
		estimateUsdMicros: estimate,
	};
}
