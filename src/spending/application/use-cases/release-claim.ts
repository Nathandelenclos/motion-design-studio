import { requireUnsentClaim } from "../../domain/claim.js";
import type { PaidCallClaims } from "../paid-call-claims.js";

export class ReleaseClaimUseCase {
	readonly #claims: PaidCallClaims;

	constructor(claims: PaidCallClaims) {
		this.#claims = claims;
	}

	execute(id: string) {
		return this.#claims.store.withProjectLock(() => {
			const claim = this.#claims.owned(id);
			requireUnsentClaim(claim);
			this.#claims.releaseUnsent(claim);
		});
	}
}
