import {
	markUncertain,
	paidCallSettlement,
	requireOwnedClaim,
} from "../../domain/claim.js";
import type { Outcome, Usage } from "../../domain/paid-call.js";
import type { PaidCallClaims } from "../paid-call-claims.js";

export class SettlePaidCallUseCase {
	readonly #claims: PaidCallClaims;

	constructor(claims: PaidCallClaims) {
		this.#claims = claims;
	}

	execute(id: string, outcome: Outcome, usage?: Usage) {
		const { store, process } = this.#claims;
		return store.withProjectLock(() => {
			const claim = this.#claims.find(id);
			if (store.ledger().some((entry) => entry.callId === id)) {
				if (claim) store.release(claim);
				return;
			}
			const owned = requireOwnedClaim(claim, process.owner);
			switch (paidCallSettlement(owned, outcome)) {
				case "keep-open":
					store.replaceClaim(owned, markUncertain(owned));
					break;
				case "release":
					this.#claims.releaseUnsent(owned);
					break;
				case "record":
					this.#claims.recordOutcome(owned, outcome, usage);
					break;
			}
		});
	}
}
