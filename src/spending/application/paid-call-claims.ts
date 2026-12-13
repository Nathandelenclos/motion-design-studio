import { type Cost, cost } from "../../shared/index.js";
import {
	callAuditFields,
	type SpendingAuditDecision,
} from "../domain/audit-entry.js";
import {
	rejectedBeforeGeneration,
	requireOwnedClaim,
	startClaim,
} from "../domain/claim.js";
import {
	type Claim,
	callId,
	type LedgerEntry,
	mayRefundBeforeGeneration,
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
		const recorded = new Map(ledger.map((entry) => [entry.callId, entry]));
		const open: Claim[] = [];
		for (const claim of this.store.claims()) {
			const entry = recorded.get(claim.callId);
			if (entry) this.releaseRecordedClaim(claim, entry, "recovery");
			else open.push(claim);
		}
		return open;
	}

	recordOutcome(
		claim: Claim,
		outcome: Outcome,
		usage?: Usage,
		actualCost?: Cost,
		beforeGeneration = false,
		actor: SpendingAuditDecision["actor"] = claim.entryPoint,
	) {
		let entry = this.store
			.ledger()
			.find(({ callId }) => callId === claim.callId);
		if (!entry) {
			entry = readLedgerEntry({
				...claim,
				estimate:
					!beforeGeneration && rejectedBeforeGeneration(outcome)
						? 0
						: claim.estimate,
				outcome,
				usage,
				actualCost: beforeGeneration ? cost(0) : actualCost,
				time: this.process.now(),
			});
			this.store.append(entry);
			this.store.recordAudit([
				{
					...callAuditFields(claim),
					event: "settlement",
					actor,
					operation: actor === "terminal" ? "costs-settle" : entry.command,
					outcome,
					settledUsdMicros: entry.actualCost ?? entry.estimate,
					settledCredits: entry.usage?.credits,
				},
			]);
		}
		this.releaseRecordedClaim(claim, entry, actor);
	}

	releaseRecordedClaim(
		claim: Claim,
		entry: LedgerEntry,
		actor: SpendingAuditDecision["actor"] = claim.entryPoint,
	) {
		const refunded = this.#finishGrant(
			claim,
			(entry.actualCost ?? entry.estimate) === 0 &&
				entry.usage === undefined &&
				mayRefundBeforeGeneration(entry.outcome),
			entry.actualCost,
		);
		if (refunded !== undefined)
			this.store.recordAudit([this.#refund(claim, refunded, actor)]);
		this.store.release(claim);
		this.deferred.delete(claim.callId);
	}

	releaseUnsent(
		claim: Claim,
		beforeGeneration = false,
		actor: SpendingAuditDecision["actor"] = claim.entryPoint,
	) {
		const refunded = this.#finishGrant(
			claim,
			beforeGeneration || claim.status !== "started",
		);
		const refund =
			refunded === undefined ? undefined : this.#refund(claim, refunded, actor);
		try {
			this.store.release(claim);
		} catch (error) {
			if (refund) this.store.recordAudit([refund]);
			throw error;
		}
		this.deferred.delete(claim.callId);

		if (actor === "terminal") {
			this.store.recordAudit([
				{
					...callAuditFields(claim),
					event: "settlement",
					operation: "costs-settle",
					actor,
					outcome: refund ? "refunded" : "released",
					settledUsdMicros: cost(0),
				},
			]);
		} else if (actor === "recovery") {
			this.store.recordAudit([
				{
					...callAuditFields(claim),
					actor,
					event: "expiry",
					outcome: "expired",
				},
				...(refund ? [refund] : []),
			]);
		} else {
			this.store.recordAudit([
				refund ?? {
					...callAuditFields(claim),
					event: "release",
					outcome: "released",
				},
			]);
		}
	}

	#refund(
		claim: Claim,
		amount: Cost,
		actor: SpendingAuditDecision["actor"],
	): SpendingAuditDecision {
		return {
			...callAuditFields(claim),
			actor,
			operation: actor === "terminal" ? "costs-settle" : claim.command,
			event: "refund",
			outcome: "refunded",
			estimateUsdMicros: amount,
			settledUsdMicros: cost(0),
		};
	}

	#finishGrant(claim: Claim, refund: boolean, actualCost?: Cost): Cost | undefined {
		if (!claim.grantId) return;
		const previous = this.store.grant();
		const grant = finishGrantReservation(previous, claim, refund, actualCost);
		if (!grant) return;
		this.store.saveGrant(grant);
		return refund ? previous?.pending[claim.callId] : undefined;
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
						const grant = this.store.grant();
						if (
							grant?.id !== claim.grantId ||
							grant.pending[claim.callId] === undefined
						) {
							throw new SpendingError(
								"confirmation-required",
								"The spending grant changed.",
							);
						}
					}
					this.store.replaceClaim(current, started);
				}),
		});
	}
}
