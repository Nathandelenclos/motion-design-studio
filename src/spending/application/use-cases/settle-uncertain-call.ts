import { maySettleUncertain } from "../../domain/claim.js";
import { SpendingError } from "../../domain/paid-call.js";
import type { PaidCallClaims } from "../paid-call-claims.js";

export class SettleUncertainCallUseCase {
	readonly #claims: PaidCallClaims;

	constructor(claims: PaidCallClaims) {
		this.#claims = claims;
	}

	execute(id: string) {
		const { store, process } = this.#claims;
		return store.withProjectLock(() => {
			const claim = this.#claims.find(id);
			const entry = store.ledger().find((entry) => entry.callId === id);
			if (entry) {
				if (claim) this.#claims.releaseRecordedClaim(claim, entry, "terminal");
				return;
			}
			if (!claim) throw new SpendingError("not-found", "Unknown call id.");
			if (
				!maySettleUncertain(
					claim,
					process.owner,
					process.isInactive(claim.owner),
				)
			) {
				throw new SpendingError("conflict", "The call is still running.");
			}
			if (claim.deferred) this.#claims.releaseUnsent(claim, false, "terminal");
			else
				this.#claims.recordOutcome(
					claim,
					"uncertain",
					undefined,
					undefined,
					false,
					"terminal",
				);
		});
	}
}
