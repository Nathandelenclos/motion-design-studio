import type { GenerationKey } from "../../../shared/index.js";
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
				if (claim.deferred) this.#claims.releaseUnsent(claim, false, "recovery");
				else missing.push(claim);
			}
			return missing;
		});
		const overruns: GenerationKey[] = [];
		for (const candidate of candidates) {
			const complete = await this.#hasCompletedOutput(candidate);
			await store.withProjectLock(() => {
				const claim = this.#claims.find(candidate.callId);
				if (!claim) return;
				if (complete === true) this.#claims.recordOutcome(claim, "succeeded", undefined, undefined, false, "recovery");
				else if (complete && Object.keys(complete.usage).length > 0) {
					const exceeded = complete.actualCost > claim.estimate;
					this.#claims.recordOutcome(
						claim,
						exceeded ? "refused-request" : "succeeded",
						complete.usage,
						complete.actualCost,
						false,
						"recovery",
					);
					if (exceeded) overruns.push(claim.generationKey);
				} else if (claim.status !== "uncertain") {
					store.replaceClaim(claim, markUncertain(claim));
				}
			});
		}
		return overruns;
	}
}
