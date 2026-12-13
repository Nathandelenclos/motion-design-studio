import {
	type Claim,
	claimKey,
	generationKey,
	type Outcome,
	type Owner,
	SpendingError,
} from "./paid-call.js";

export function requireOwnedClaim(
	claim: Claim | undefined,
	owner: Owner,
): Claim {
	if (!claim || claim.owner.runId !== owner.runId) {
		throw new SpendingError("conflict", "This process does not own the claim.");
	}
	return claim;
}

export function startClaim(
	current: Claim,
	initial: Claim,
	aborted: boolean,
): Claim {
	if (
		aborted ||
		current.deferred ||
		current.status !== "reserved" ||
		current.generationKey !== initial.generationKey ||
		current.provider !== initial.provider ||
		current.estimate !== initial.estimate ||
		current.grantId !== initial.grantId
	) {
		throw new SpendingError("conflict", "The permit cannot be used.");
	}
	return { ...current, status: "started" };
}

export function bindAlignment(
	claim: Claim,
	initial: Claim | undefined,
	key: string,
	open: readonly Claim[],
): Claim {
	if (
		!initial ||
		!claim.deferred ||
		claim.generationKey !== initial.generationKey
	) {
		throw new SpendingError("conflict", "The alignment cannot be reserved.");
	}
	const next = {
		...initial,
		generationKey: generationKey(key),
		deferred: false,
	};
	if (open.some((candidate) => claimKey(candidate) === claimKey(next))) {
		throw new SpendingError("conflict", "The alignment cannot be reserved.");
	}
	return next;
}

export function requireUnsentClaim(claim: Claim): void {
	if (claim.status !== "reserved") {
		throw new SpendingError("conflict", "A started call must be settled.");
	}
}

export function markUncertain(claim: Claim): Claim {
	return { ...claim, status: "uncertain" };
}

export function rejectedBeforeGeneration(outcome: Outcome): boolean {
	return (
		outcome === "missing-key" ||
		outcome === "key-rejected" ||
		outcome === "rate-limited"
	);
}

export function paidCallSettlement(claim: Claim, outcome: Outcome) {
	if (claim.status === "uncertain" && outcome === "uncertain") return "unchanged";
	if (claim.status !== "started") {
		throw new SpendingError(
			"conflict",
			"Only the owner can settle a started call.",
		);
	}
	if (outcome === "cancelled") return "release";
	if (outcome === "uncertain") return "keep-open";
	return "record";
}

export function maySettleUncertain(
	claim: Claim,
	owner: Owner,
	inactive: boolean,
) {
	return (
		claim.status === "uncertain" || claim.owner.host !== owner.host || inactive
	);
}

export function claimsNotInLedger(
	claims: readonly Claim[],
	ledger: readonly { callId: string }[],
) {
	const recorded = new Set(ledger.map(({ callId }) => callId));
	return claims.filter(({ callId }) => !recorded.has(callId));
}
