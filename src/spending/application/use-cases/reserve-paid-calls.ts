import { cost } from "../../../shared/index.js";
import {
	callAuditFields,
	type SpendingAuditDecision,
} from "../../domain/audit-entry.js";
import {
	type Authorization,
	authorizeReservation,
} from "../../domain/budget.js";
import {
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
	) {
		const { store, process, deferred } = this.#claims;
		return store.withProjectLock(() => {
			const requests = calls.map(readPaidCall);
			if (requests.length === 0) return [];
			const ledger = store.ledger();
			if (requireUnspentGeneration && requests.some((request) =>
				ledger.some((entry) => isBilledGeneration(entry, request.generationKey)),
			)) {
				throw new SpendingError("conflict", "This generation has already been billed. Check the cached output or costs.");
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
			const orphaned = Object.entries(previousGrant?.pending ?? {}).filter(
				([id]) => !knownIds.has(id),
			);
			const reservations = new Map(
				(orphaned.length === 0 ? [] : store.auditLog())
					.filter(({ event }) => event === "reservation")
					.map((entry) => [entry.callId, entry]),
			);
			const refunds: SpendingAuditDecision[] = orphaned.map(([id, amount]) => {
				const reservation = reservations.get(id);
				return {
					event: "refund",
					actor: "recovery",
					operation: reservation?.operation ?? "recover",
					outcome: "refunded",
					grantId: previousGrant?.id,
					callId: id,
					video: reservation?.video,
					provider: reservation?.provider,
					estimateUsdMicros: amount,
					settledUsdMicros: cost(0),
				};
			});
			store.recordAudit([
				...refunds,
				...claims.map((claim) => ({
					...callAuditFields(claim),
					event: "reservation" as const,
					outcome: "reserved" as const,
				})),
			]);
			// Publish the external debit before any project claim can authorize a call.
			if (grant) store.saveGrant(debitGrant(grant, claims));
			try {
				store.reserve(claims);
			} catch (error) {
				if (grant) store.saveGrant(grant);
				throw error;
			}
			return claims.map((claim) => {
				if (claim.deferred) deferred.set(claim.callId, claim);
				return this.#claims.permit(claim, signal);
			});
		});
	}
}
