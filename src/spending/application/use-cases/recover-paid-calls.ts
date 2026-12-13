import { markUncertain } from "../../domain/claim.js";
import type { PaidCallClaims } from "../paid-call-claims.js";
import type { PaidOutputLookup } from "../ports/spending-store.js";

export class RecoverPaidCallsUseCase {
	readonly #claims: PaidCallClaims;
	readonly #hasCompletedOutput: PaidOutputLookup;

	constructor(claims: PaidCallClaims, hasCompletedOutput: PaidOutputLookup) {
		this.#claims = claims;
		this.#hasCompletedOutput = hasCompletedOutput;
	}

	async execute() {
		const { store, process } = this.#claims;
		const candidates = await store.withProjectLock(() => {
			const open = this.#claims.releaseRecorded(store.ledger());
			const missing = [];
			for (const claim of open) {
				if (
					claim.owner.host !== process.owner.host ||
					!process.isInactive(claim.owner)
				)
					continue;
				if (claim.deferred) this.#claims.releaseUnsent(claim);
				else missing.push(claim);
			}
			return missing;
		});
		for (const candidate of candidates) {
			const complete = await this.#hasCompletedOutput(candidate);
			await store.withProjectLock(() => {
				const claim = this.#claims.find(candidate.callId);
				if (!claim) return;
				if (complete === true) this.#claims.recordOutcome(claim, "succeeded");
				else if (complete && complete.actualCost <= claim.estimate) {
					this.#claims.recordOutcome(
						claim,
						"succeeded",
						complete.usage,
						complete.actualCost,
					);
				} else if (claim.status !== "uncertain") {
					store.replaceClaim(claim, markUncertain(claim));
				}
			});
		}
	}
}
