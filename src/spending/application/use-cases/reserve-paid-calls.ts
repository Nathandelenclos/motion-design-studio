import { cost } from "../../../shared/index.js";
import { callAuditFields } from "../../domain/audit-entry.js";
import {
	type Authorization,
	authorizeReservation,
} from "../../domain/budget.js";
import {
	BilledGenerationError,
	type PaidCall,
	isBilledGeneration,
	readClaim,
	readPaidCall,
	SpendingError,
} from "../../domain/paid-call.js";
import {
	authorizeGrant,
	debitGrant,
	refundOrphans,
} from "../../domain/spending-grant.js";
import type { PaidCallClaims } from "../paid-call-claims.js";

export class ReservePaidCallsUseCase {
	readonly #claims: PaidCallClaims;

	constructor(claims: PaidCallClaims) {
		this.#claims = claims;
	}

	execute(
		calls: readonly PaidCall[],
		approval: Authorization,
		signal = new AbortController().signal,
		requireUnspentGeneration = false,
		checkPlan?: () => Promise<boolean>,
	) {
		const { store, process, deferred } = this.#claims;
		return store.withProjectLock(async () => {
			if (checkPlan && !(await checkPlan()))
				throw new SpendingError("conflict", "The narration plan changed. Request a new quote.");
			const requests = calls.map(readPaidCall);
			if (requests.length === 0) return [];
			const ledger = store.ledger();
			if (requireUnspentGeneration && requests.some((request) =>
				ledger.some((entry) => isBilledGeneration(entry, request.generationKey)),
			)) {
				throw new BilledGenerationError();
			}
			const open = this.#claims.releaseRecorded(ledger);
			const { estimate, remaining } = authorizeReservation(
				requests,
				ledger,
				open,
				store.budget(),
				approval,
				signal.aborted,
			);
			const previousGrant =
				approval.kind === "unattended" ? store.grant() : undefined;
			const knownIds = new Set(
				[...open, ...ledger].map(({ callId }) => callId),
			);
			const grant =
				approval.kind === "unattended"
					? authorizeGrant(
							refundOrphans(previousGrant, knownIds),
							estimate,
							remaining,
						)
					: undefined;
			const claims = requests.map((request) =>
				readClaim({
					...request,
					owner: process.owner,
					callId: process.newId(),
					time: process.now(),
					status: "reserved",
					grantId: grant?.id,
				}),
			);
			// Publish the external debit before any project claim can authorize a call.
			if (grant && previousGrant) {
				store.saveGrant(debitGrant(grant, claims));
				store.recordAudit(
					Object.entries(previousGrant.pending)
						.filter(([id]) => !Object.hasOwn(grant.pending, id))
						.map(([id, amount]) => ({
							event: "refund",
							actor: "recovery",
							operation: "recover",
							outcome: "refunded",
							grantId: grant.id,
							callId: id,
							estimateUsdMicros: amount,
							settledUsdMicros: cost(0),
						})),
				);
			}
			try {
				store.reserve(claims);
			} catch (error) {
				if (grant) store.saveGrant(grant);
				throw error;
			}
			store.recordAudit(
				claims.map((claim) => ({
					...callAuditFields(claim),
					event: "reservation",
					outcome: "reserved",
				})),
			);
			return claims.map((claim) => {
				if (claim.deferred) deferred.set(claim.callId, claim);
				return this.#claims.permit(claim, signal);
			});
		});
	}
}
