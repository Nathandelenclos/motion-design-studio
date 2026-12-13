import { cost } from "../../../shared/index.js";
import { claimsNotInLedger } from "../../domain/claim.js";
import { SpendingError, total } from "../../domain/paid-call.js";
import type { SpendingStore } from "../ports/spending-store.js";

export class ReadBudgetUseCase {
	readonly #store: SpendingStore;

	constructor(store: SpendingStore) {
		this.#store = store;
	}

	available() {
		let budget: number | undefined;
		try {
			budget = this.#store.configuredBudget();
		} catch (error) {
			if (!(error instanceof SpendingError) || !["invalid-input", "not-found"].includes(error.code))
				throw error;
		}
		if (budget === undefined) return null;
		const claims = this.#store.claims();
		const ledger = this.#store.ledger();
		return cost(Math.max(0, budget - total([...ledger, ...claimsNotInLedger(claims, ledger)])));
	}

	execute() {
		return this.#store.withProjectLock(() => ({
			spent: total(this.#store.ledger()),
			budget: this.#store.configuredBudget() ?? null,
			currency: "USD" as const,
		}));
	}
}
