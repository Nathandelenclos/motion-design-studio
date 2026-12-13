import { type Cost, cost } from "../../shared/domain/cost.js";
import { claimsNotInLedger } from "./claim.js";
import {
	type Claim,
	claimKey,
	type LedgerEntry,
	type PaidCall,
	SpendingError,
	total,
} from "./paid-call.js";

export type Authorization = Readonly<{
	kind: "confirmed" | "unattended";
	maxCost?: Cost;
}>;

function budgetBalance(budget: Cost, ledger: readonly LedgerEntry[], claims: readonly Claim[]) {
	return budget - total([...ledger, ...claimsNotInLedger(claims, ledger)]);
}

export function quoteBudget(
	estimate: Cost,
	needsPayment: boolean,
	project: Readonly<{ budget: Cost; ledger: readonly LedgerEntry[]; claims: readonly Claim[] }> | null,
) {
	const balance = project && budgetBalance(project.budget, project.ledger, project.claims);
	return {
		remainingBudget: balance === null ? null : cost(Math.max(0, balance)),
		canExecute: !needsPayment || (balance !== null && estimate <= balance),
	};
}

export function ceilingCoversEstimate(estimate: Cost, ceiling?: number) {
	return ceiling !== undefined && cost(ceiling) >= estimate;
}

export function authorizeReservation(
	requests: readonly PaidCall[],
	ledger: readonly LedgerEntry[],
	open: readonly Claim[],
	budget: Cost,
	approval: Authorization,
	aborted: boolean,
) {
	const estimate = total(requests);
	const balance = budgetBalance(budget, ledger, open);
	const remaining = cost(Math.max(0, balance));
	if (
		aborted ||
		(approval.kind !== "confirmed" && approval.kind !== "unattended") ||
		!ceilingCoversEstimate(estimate, approval.maxCost)
	) {
		throw new SpendingError(
			"confirmation-required",
			"Confirm the quoted cost.",
			estimate,
			remaining,
		);
	}
	const keys = new Set(open.map(claimKey));
	for (const request of requests) {
		const key = claimKey(request);
		if (keys.has(key)) {
			throw new SpendingError(
				"conflict",
				"The generation key already has a claim.",
				estimate,
				remaining,
			);
		}
		keys.add(key);
	}
	if (estimate > balance) {
		throw new SpendingError(
			"budget-exceeded",
			"Project budget exceeded.",
			estimate,
			remaining,
		);
	}
	return { estimate, remaining };
}
