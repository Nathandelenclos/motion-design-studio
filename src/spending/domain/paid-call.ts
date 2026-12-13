import { type Cost, cost } from "../../shared/domain/cost.js";
import {
	type GenerationKey,
	type ProviderId,
	readGenerationKey,
	readProviderId,
} from "../../shared/domain/provider.js";

const ports = [
	"speech-synthesizer",
	"word-aligner",
	"music-composer",
	"sound-effect-generator",
	"assistant-model",
] as const;
export const commands = [
	"voice",
	"voice-align",
	"music-generate",
	"sfx-generate",
	"assistant",
] as const;
export const entryPoints = [
	"cli",
	"mcp",
	"studio",
	"agent-bridge",
	"assistant",
] as const;
export const outcomes = [
	"succeeded",
	"incomplete",
	"uncertain",
	"missing-key",
	"key-rejected",
	"rate-limited",
	"quota-exhausted",
	"refused-request",
	"cancelled",
	"unreachable",
] as const;

declare const paidCallBrand: unique symbol;
declare const ownerBrand: unique symbol;
declare const usageBrand: unique symbol;

type PaidCallFields = Readonly<{
	generationKey: GenerationKey;
	provider: ProviderId;
	port: (typeof ports)[number];
	command: (typeof commands)[number];
	entryPoint: (typeof entryPoints)[number];
	estimate: Cost;
	video?: string;
	deferred?: boolean;
}>;

export type PaidCall = PaidCallFields & { readonly [paidCallBrand]: true };

export type Owner = Readonly<{
	host: string;
	pid: number;
	runId: string;
	[ownerBrand]: true;
}>;
export type Outcome = (typeof outcomes)[number];
export type Usage = Readonly<{
	characters?: number;
	credits?: number;
	seconds?: number;
	inputTokens?: number;
	outputTokens?: number;
	[usageBrand]: true;
}>;
type RecordedCall = Omit<PaidCallFields, "deferred"> & {
	callId: string;
	time: string;
	grantId?: string;
};
export type Claim = Readonly<
	RecordedCall & {
		owner: Owner;
		deferred: boolean;
		status: "reserved" | "started" | "uncertain";
	}
>;
export type LedgerEntry = Readonly<
	RecordedCall & { outcome: Outcome; usage?: Usage; actualCost?: Cost }
>;

type SpendingErrorCode =
	| "budget-exceeded"
	| "confirmation-required"
	| "conflict"
	| "invalid-input"
	| "not-found"
	| "internal";

export class SpendingError extends Error {
	readonly code: SpendingErrorCode;
	readonly estimate?: Cost;
	readonly remaining?: Cost;

	constructor(
		code: SpendingErrorCode,
		message: string,
		estimate?: Cost,
		remaining?: Cost,
	) {
		super(message);
		this.code = code;
		this.estimate = estimate;
		this.remaining = remaining;
	}
}

export class BilledGenerationError extends SpendingError {
	constructor() {
		super("conflict", "This generation has already been billed. Check the cached output or costs.");
	}
}

export class ReservationPlanChangedError extends SpendingError {
	constructor() {
		super("conflict", "The reservation plan changed.");
	}
}

export function record(input: unknown): Record<string, unknown> {
	if (typeof input !== "object" || input === null || Array.isArray(input)) {
		throw new Error("Invalid spending record.");
	}
	return input as Record<string, unknown>;
}

export function member<T extends string>(input: unknown, values: readonly T[]): T {
	const match = values.find((value) => value === input);
	if (!match) throw new Error("Invalid spending record.");
	return match;
}

export function matching(input: unknown, pattern: RegExp): string {
	if (typeof input !== "string" || !pattern.test(input))
		throw new Error("Invalid spending record.");
	return input;
}

export const callIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export const callId = (input: unknown) => matching(input, callIdPattern);
export const generationKey = readGenerationKey;
export const videoSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function readPaidCall(input: unknown): PaidCall {
	const value = record(input);
	const port = member(value.port, ports);
	if (
		value.deferred !== undefined &&
		(typeof value.deferred !== "boolean" ||
			(value.deferred && port !== "word-aligner"))
	) {
		throw new Error("Invalid deferred claim.");
	}
	return {
		generationKey: generationKey(value.generationKey),
		provider: readProviderId(value.provider),
		port,
		command: member(value.command, commands),
		entryPoint: member(value.entryPoint, entryPoints),
		estimate: cost(value.estimate),
		...(value.video !== undefined && {
			video: matching(value.video, videoSlug),
		}),
		...(value.deferred === true && { deferred: true }),
	} as PaidCall;
}

export function readOwner(input: unknown): Owner {
	const value = record(input);
	const { pid } = value;
	if (
		typeof pid !== "number" ||
		!Number.isInteger(pid) ||
		pid <= 0 ||
		pid > 2_147_483_647
	) {
		throw new Error("Invalid process id.");
	}
	return {
		host: matching(value.host, /^[\w.-]{1,253}$/),
		pid,
		runId: callId(value.runId),
	} as Owner;
}

export function readSpendingTime(time: unknown): string {
	if (
		typeof time !== "string" ||
		!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(time) ||
		!Number.isFinite(Date.parse(time))
	) {
		throw new Error("Invalid spending time.");
	}
	return time;
}

function readRecordedCall(value: Record<string, unknown>): RecordedCall {
	const { deferred: _, ...call } = readPaidCall(value);
	return {
		...call,
		callId: callId(value.callId),
		time: readSpendingTime(value.time),
		...(value.grantId !== undefined && { grantId: callId(value.grantId) }),
	};
}

export function readClaim(input: unknown): Claim {
	const value = record(input);
	return {
		...readRecordedCall(value),
		owner: readOwner(value.owner),
		deferred: value.deferred === true,
		status: member(value.status, ["reserved", "started", "uncertain"]),
	};
}

export function readUsage(input: unknown): Usage {
	const units = record(input);
	const usage: Record<string, number> = {};
	for (const unit of ["characters", "credits", "seconds", "inputTokens", "outputTokens"]) {
		const amount = units[unit];
		if (amount === undefined) continue;
		if (
			typeof amount !== "number" ||
			!Number.isFinite(amount) ||
			amount < 0 ||
			(unit !== "seconds" && !Number.isSafeInteger(amount))
		) {
			throw new Error("Invalid usage.");
		}
		usage[unit] = amount;
	}
	return Object.freeze(usage) as Usage;
}

export function mayRefundBeforeGeneration(outcome: Outcome): boolean {
	return (
		outcome === "missing-key" ||
		outcome === "key-rejected" ||
		outcome === "rate-limited" ||
		outcome === "unreachable" ||
		outcome === "refused-request" ||
		outcome === "quota-exhausted"
	);
}

export function readLedgerEntry(input: unknown): LedgerEntry {
	const value = record(input);
	const call = readRecordedCall(value);
	const outcome = member(value.outcome, outcomes);
	const usage = value.usage === undefined ? undefined : readUsage(value.usage);
	const actualCost =
		value.actualCost === undefined ? undefined : cost(value.actualCost);
	const zeroBeforeGeneration =
		usage === undefined &&
		actualCost === 0 &&
		mayRefundBeforeGeneration(outcome);
	if (
		actualCost !== undefined &&
		!zeroBeforeGeneration &&
		(!usage ||
			Object.keys(usage).length === 0 ||
			(outcome !== "succeeded" &&
				outcome !== "incomplete" &&
				outcome !== "refused-request"))
	) {
		throw new Error("Invalid settled cost.");
	}
	return {
		...call,
		outcome,
		...(usage !== undefined && { usage }),
		...(actualCost !== undefined && { actualCost }),
	};
}

export function claimKey(
	claim: Pick<PaidCall, "generationKey" | "deferred">,
): string {
	return claim.deferred ? `${claim.generationKey}.align` : claim.generationKey;
}

export function isBilledGeneration(entry: LedgerEntry, key: GenerationKey): boolean {
	return entry.generationKey === key &&
		entry.outcome !== "uncertain" &&
		(entry.actualCost ?? entry.estimate) > 0;
}

export function total(
	calls: readonly { estimate: Cost; actualCost?: Cost }[],
): Cost {
	return cost(
		calls.reduce((sum, call) => sum + (call.actualCost ?? call.estimate), 0),
	);
}

export function costSummary(
	ledger: readonly LedgerEntry[],
	claims: readonly Claim[],
) {
	const group = (dimension: "video" | "provider") => {
		const categories = new Map<string | null, number>();
		for (const call of ledger) {
			const id = call[dimension] ?? null;
			categories.set(
				id,
				(categories.get(id) ?? 0) + (call.actualCost ?? call.estimate),
			);
		}
		return [...categories].map(([id, amount]) => ({ id, total: cost(amount) }));
	};
	return {
		total: total(ledger),
		reserved: total(claims),
		byVideo: group("video"),
		byProvider: group("provider"),
	};
}
