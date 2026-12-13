import { type Cost, cost } from "../../shared/domain/cost.js";
import {
	type Claim,
	callId,
	record,
	SpendingError,
	total,
} from "./paid-call.js";

export type SpendingGrant = Readonly<{
	id: string;
	project: string;
	total: Cost;
	remaining: Cost;
	pending: Readonly<Record<string, Cost>>;
}>;

export function readSpendingGrant(
	input: unknown,
	project: string,
): SpendingGrant {
	const value = record(input);
	if (value.project !== project)
		throw new Error("Invalid spending grant project.");
	const total = cost(value.total);
	const remaining = cost(value.remaining);
	const pending = Object.fromEntries(
		Object.entries(record(value.pending)).map(([id, amount]) => [
			callId(id),
			cost(amount),
		]),
	);
	const reserved = Object.values(pending).reduce(
		(sum, amount) => sum + amount,
		0,
	);
	if (reserved > total - remaining) throw new Error("Invalid spending grant.");
	return { id: callId(value.id), project, total, remaining, pending };
}

export function createSpendingGrant(
	id: string,
	project: string,
	amount: Cost,
): SpendingGrant {
	return readSpendingGrant(
		{ id, project, total: amount, remaining: amount, pending: {} },
		project,
	);
}

export function refundOrphans(
	grant: SpendingGrant | undefined,
	knownIds: ReadonlySet<string>,
): SpendingGrant | undefined {
	if (!grant) return;
	const pending: Record<string, Cost> = {};
	let remaining = grant.remaining;
	for (const [id, amount] of Object.entries(grant.pending)) {
		if (knownIds.has(id)) pending[id] = amount;
		else remaining = cost(remaining + amount);
	}
	return { ...grant, pending, remaining };
}

export function authorizeGrant(
	grant: SpendingGrant | undefined,
	estimate: Cost,
	remaining: Cost,
): SpendingGrant {
	if (!grant) {
		throw new SpendingError(
			"confirmation-required",
			"Create a spending grant in a terminal.",
			estimate,
			remaining,
		);
	}
	if (estimate > grant.remaining) {
		throw new SpendingError(
			"budget-exceeded",
			"Spending grant exceeded.",
			estimate,
			grant.remaining,
		);
	}
	return grant;
}

export function debitGrant(
	grant: SpendingGrant,
	claims: readonly Claim[],
): SpendingGrant {
	const pending = Object.fromEntries(
		claims.map(({ callId, estimate }) => [callId, estimate]),
	);
	return {
		...grant,
		pending: { ...grant.pending, ...pending },
		remaining: cost(grant.remaining - total(claims)),
	};
}

export function finishGrantReservation(
	grant: SpendingGrant | undefined,
	claim: Claim,
	refund: boolean,
	actualCost?: Cost,
): SpendingGrant | undefined {
	if (!grant || grant.id !== claim.grantId) return;
	const { [claim.callId]: amount, ...pending } = grant.pending;
	if (amount === undefined) return;
	return {
		...grant,
		pending,
		remaining: refund
			? cost(grant.remaining + amount)
			: cost(Math.max(0, grant.remaining - Math.max(0, (actualCost ?? amount) - amount))),
	};
}
