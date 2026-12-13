import { bindAlignment } from "../../domain/claim.js";
import type { PaidCallClaims } from "../paid-call-claims.js";

export class ActivateAlignmentUseCase {
	readonly #claims: PaidCallClaims;

	constructor(claims: PaidCallClaims) {
		this.#claims = claims;
	}

	execute(id: string, key: string, signal: AbortSignal) {
		const { store, deferred } = this.#claims;
		return store.withProjectLock(() => {
			const claim = this.#claims.owned(id);
			const next = bindAlignment(claim, deferred.get(id), key, store.claims());
			store.replaceClaim(claim, next);
			deferred.delete(id);
			return this.#claims.permit(next, signal);
		});
	}
}
