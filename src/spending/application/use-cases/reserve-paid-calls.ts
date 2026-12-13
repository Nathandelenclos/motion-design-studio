import {
	type Authorization,
	authorizeReservation,
} from "../../domain/budget.js";
import {
	type PaidCall,
	readClaim,
	readPaidCall,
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
	) {
		const { store, process, deferred } = this.#claims;
		return store.withProjectLock(() => {
			const requests = calls.map(readPaidCall);
			if (requests.length === 0) return [];
			const ledger = store.ledger();
			const open = this.#claims.releaseRecorded(ledger);
			const { estimate, remaining } = authorizeReservation(
				requests,
				ledger,
				open,
				store.budget(),
				approval,
				signal.aborted,
			);
			const grant =
				approval.kind === "unattended"
					? authorizeGrant(
							refundOrphans(
								store.grant(),
								new Set([...open, ...ledger].map(({ callId }) => callId)),
							),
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
