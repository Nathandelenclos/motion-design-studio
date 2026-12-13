import type { Cost } from "../../../shared/index.js";
import { quoteBudget } from "../../domain/budget.js";
import { SpendingError, total } from "../../domain/paid-call.js";
import type { SpendingStore } from "../ports/spending-store.js";

export class ReadBudgetUseCase {
	readonly #store: SpendingStore;

	constructor(store: SpendingStore) {
		this.#store = store;
	}

	quote(estimate: Cost, needsPayment: boolean) {
		let budget: Cost | undefined;
		try {
			budget = this.#store.configuredBudget();
		} catch (error) {
			if (!(error instanceof SpendingError) || !["invalid-input", "not-found"].includes(error.code))
				throw error;
		}
		const project = budget === undefined ? null
			: { budget, claims: this.#store.claims(), ledger: this.#store.ledger() };
		return quoteBudget(estimate, needsPayment, project);
	}

	execute() {
		return this.#store.withProjectLock(() => ({
			spent: total(this.#store.ledger()),
			budget: this.#store.configuredBudget() ?? null,
			currency: "USD" as const,
		}));
	}
}
