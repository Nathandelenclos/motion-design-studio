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
			const previous = this.#store.grant();
			if (total === 0) {
				this.#store.revokeGrant();
				if (previous) {
					this.#store.recordAudit([
						{
							event: "grant-revoked",
							grantId: previous.id,
							actor: "terminal",
							operation: "spending-grant",
							estimateUsdMicros: previous.total,
							outcome: "revoked",
						},
					]);
				}
				return;
			}
			this.#store.budget();
			const grant = createSpendingGrant(
				this.#process.newId(),
				this.#store.project,
				total,
			);
			this.#store.saveGrant(grant);
			this.#store.recordAudit([
				{
					event: previous
						? total > previous.total
							? "grant-raised"
							: "grant-replaced"
						: "grant-created",
					grantId: grant.id,
					actor: "terminal",
					operation: "spending-grant",
					estimateUsdMicros: total,
					outcome: "approved",
				},
			]);
		});
	}
}
