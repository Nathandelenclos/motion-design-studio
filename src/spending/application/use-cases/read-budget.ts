import { total } from "../../domain/paid-call.js";
import type { SpendingStore } from "../ports/spending-store.js";

export class ReadBudgetUseCase {
	readonly #store: SpendingStore;

	constructor(store: SpendingStore) {
		this.#store = store;
	}

	execute() {
		return this.#store.withProjectLock(() => ({
			spent: total(this.#store.ledger()),
			budget: this.#store.configuredBudget() ?? null,
			currency: "USD" as const,
		}));
	}
}
