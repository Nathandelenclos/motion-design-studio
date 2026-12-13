import type { SpendingStore } from "../ports/spending-store.js";

export class ReadSpendingAuditLogUseCase {
	readonly #store: SpendingStore;

	constructor(store: SpendingStore) {
		this.#store = store;
	}

	execute() {
		return this.#store.auditLog();
	}
}
