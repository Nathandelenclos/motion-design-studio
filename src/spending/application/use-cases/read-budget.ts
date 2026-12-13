import type { Cost } from "../../../shared/index.js";
import { remainingBudget } from "../../domain/budget.js";
import { SpendingError, total } from "../../domain/paid-call.js";
import type { SpendingStore } from "../ports/spending-store.js";

export class ReadBudgetUseCase {
	readonly #store: SpendingStore;

	constructor(store: SpendingStore) {
		this.#store = store;
	}

	available() {
		let budget: Cost | undefined;
		try {
			budget = this.#store.configuredBudget();
		} catch (error) {
			if (!(error instanceof SpendingError) || !["invalid-input", "not-found"].includes(error.code))
				throw error;
		}
		if (budget === undefined) return null;
		const claims = this.#store.claims();
		const ledger = this.#store.ledger();
		return remainingBudget(budget, ledger, claims);
	}

	execute() {
		return this.#store.withProjectLock(() => ({
			spent: total(this.#store.ledger()),
			budget: this.#store.configuredBudget() ?? null,
			currency: "USD" as const,
		}));
	}
}
