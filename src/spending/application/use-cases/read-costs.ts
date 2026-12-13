import { claimsNotInLedger } from "../../domain/claim.js";
import { costSummary } from "../../domain/paid-call.js";
import type { SpendingStore } from "../ports/spending-store.js";

export class ReadCostsUseCase {
	readonly #store: SpendingStore;

	constructor(store: SpendingStore) {
		this.#store = store;
	}

	execute() {
		return this.#store.withProjectLock(() => {
			const ledger = this.#store.ledger();
			const open = claimsNotInLedger(this.#store.claims(), ledger);
			return {
				...costSummary(ledger, open),
				openCalls: open.map(({ callId, provider, estimate, status }) => ({
					callId,
					provider,
					estimate,
					status,
				})),
			};
		});
	}
}
