import { cost } from "../../../shared/index.js";
import { createSpendingGrant } from "../../domain/spending-grant.js";
import type {
	SpendingProcess,
	SpendingStore,
} from "../ports/spending-store.js";

export class UpdateSpendingGrantUseCase {
	readonly #store: SpendingStore;
	readonly #process: SpendingProcess;

	constructor(store: SpendingStore, process: SpendingProcess) {
		this.#store = store;
		this.#process = process;
	}

	execute(amount: number) {
		const total = cost(amount);
		return this.#store.withProjectLock(() => {
			if (total === 0) {
				this.#store.revokeGrant();
			} else {
				this.#store.budget();
				this.#store.saveGrant(
					createSpendingGrant(
						this.#process.newId(),
						this.#store.project,
						total,
					),
				);
			}
		});
	}
}
