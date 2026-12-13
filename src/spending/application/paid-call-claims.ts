import { requireOwnedClaim, startClaim } from "../domain/claim.js";
import {
	type Claim,
	callId,
	type LedgerEntry,
	type Outcome,
	readLedgerEntry,
	SpendingError,
	type Usage,
} from "../domain/paid-call.js";
import { finishGrantReservation } from "../domain/spending-grant.js";
import type { SpendingProcess, SpendingStore } from "./ports/spending-store.js";

export class PaidCallClaims {
	readonly store: SpendingStore;
	readonly process: SpendingProcess;
	readonly deferred = new Map<string, Claim>();

	constructor(store: SpendingStore, process: SpendingProcess) {
		this.store = store;
		this.process = process;
	}

	find(id: string) {
		const validId = callId(id);
		return this.store.claims().find((claim) => claim.callId === validId);
	}

	owned(id: string) {
		return requireOwnedClaim(this.find(id), this.process.owner);
	}

	releaseRecorded(ledger: readonly LedgerEntry[]): Claim[] {
		const recorded = new Set(ledger.map(({ callId }) => callId));
		const open: Claim[] = [];
		for (const claim of this.store.claims()) {
			if (recorded.has(claim.callId)) {
				this.store.release(claim);
				this.deferred.delete(claim.callId);
			} else {
				open.push(claim);
			}
		}
		return open;
	}

	recordOutcome(claim: Claim, outcome: Outcome, usage?: Usage) {
		if (!this.store.ledger().some(({ callId }) => callId === claim.callId)) {
			this.store.append(
				readLedgerEntry({ ...claim, outcome, usage, time: this.process.now() }),
			);
		}
		this.store.release(claim);
	}

	releaseUnsent(claim: Claim) {
		this.store.release(claim);
		if (claim.grantId) {
			const grant = finishGrantReservation(this.store.grant(), claim, true);
			if (grant) this.store.saveGrant(grant);
		}
		this.deferred.delete(claim.callId);
	}

	permit(claim: Claim, signal: AbortSignal) {
		return Object.freeze({
			callId: claim.callId,
			provider: claim.provider,
			generationKey: claim.generationKey,
			signal,
			consume: () =>
				this.store.withProjectLock(() => {
					const current = this.owned(claim.callId);
					const started = startClaim(current, claim, signal.aborted);
					if (claim.grantId) {
						const grant = finishGrantReservation(
							this.store.grant(),
							claim,
							false,
						);
						if (!grant) {
							throw new SpendingError(
								"confirmation-required",
								"The spending grant changed.",
							);
						}
						this.store.saveGrant(grant);
					}
					this.store.replaceClaim(current, started);
				}),
		});
	}
}
