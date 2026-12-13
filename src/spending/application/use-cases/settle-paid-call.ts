import type { Cost } from "../../../shared/index.js";
import {
	markUncertain,
	paidCallSettlement,
	requireOwnedClaim,
} from "../../domain/claim.js";
import {
	mayRefundBeforeGeneration,
	type Outcome,
	type Usage,
} from "../../domain/paid-call.js";
import type { PaidCallClaims } from "../paid-call-claims.js";

export class SettlePaidCallUseCase {
	readonly #claims: PaidCallClaims;

	constructor(claims: PaidCallClaims) {
		this.#claims = claims;
	}

	execute(
		id: string,
		outcome: Outcome,
		{ usage, actualCost, beforeGeneration = false }: Readonly<{
			usage?: Usage;
			actualCost?: Cost;
			beforeGeneration?: boolean;
		}> = {},
	) {
		const { store, process } = this.#claims;
		return store.withProjectLock(() => {
			const claim = this.#claims.find(id);
			const entry = store.ledger().find((entry) => entry.callId === id);
			if (entry) {
				if (claim) this.#claims.releaseRecordedClaim(claim, entry);
				return;
			}
			const owned = requireOwnedClaim(claim, process.owner);
			switch (paidCallSettlement(owned, outcome)) {
				case "keep-open":
					store.replaceClaim(owned, markUncertain(owned));
					break;
				case "release":
					this.#claims.releaseUnsent(owned, beforeGeneration);
					break;
				case "record":
					this.#claims.recordOutcome(
						owned,
						outcome,
						usage,
						actualCost,
						beforeGeneration &&
							mayRefundBeforeGeneration(outcome) &&
							usage === undefined &&
							actualCost === undefined,
					);
					break;
			}
		});
	}
}
