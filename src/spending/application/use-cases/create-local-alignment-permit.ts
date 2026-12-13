import { generationKey, SpendingError } from "../../domain/paid-call.js";
import type { SpendingProcess } from "../ports/spending-store.js";

export class CreateLocalAlignmentPermitUseCase {
	readonly #process: SpendingProcess;

	constructor(process: SpendingProcess) {
		this.#process = process;
	}

	execute(key: string, signal = new AbortController().signal) {
		let consumed = false;
		return Object.freeze({
			callId: this.#process.newId(),
			provider: "whisper-cpp" as const,
			generationKey: generationKey(key),
			signal,
			consume: async () => {
				if (consumed || signal.aborted) {
					throw new SpendingError("conflict", "The permit cannot be used.");
				}
				consumed = true;
			},
		});
	}
}
