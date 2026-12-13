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
			if (entry) this.releaseRecordedClaim(claim, entry);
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
			this.store.append(entry);
		}
		this.releaseRecordedClaim(claim, entry);
	}

	releaseRecordedClaim(claim: Claim, entry: LedgerEntry) {
		this.#finishGrant(
			claim,
			(entry.actualCost ?? entry.estimate) === 0 &&
				entry.usage === undefined &&
				mayRefundBeforeGeneration(entry.outcome),
			entry.actualCost,
		);
		this.store.release(claim);
		this.deferred.delete(claim.callId);
	}

	releaseUnsent(
		claim: Claim,
		beforeGeneration = false,
		actor: SpendingAuditDecision["actor"] = claim.entryPoint,
	) {
		const refundable = beforeGeneration || claim.status !== "started";
		this.store.recordAudit([
			{
				...callAuditFields(claim),
				actor,
				operation: actor === "terminal" ? "costs-settle" : claim.command,
				event:
					actor === "terminal"
						? "settlement"
						: actor === "recovery"
							? "expiry"
							: refundable
								? "refund"
								: "release",
				outcome:
					actor === "recovery"
						? "expired"
						: refundable && actor !== "terminal"
							? "refunded"
							: "released",
				settledUsdMicros: refundable ? cost(0) : undefined,
			},
		]);
		this.#finishGrant(claim, refundable, undefined, actor);
		this.store.release(claim);
		this.deferred.delete(claim.callId);
	}

	#finishGrant(
		claim: Claim,
		refund: boolean,
		actualCost?: Cost,
		actor: SpendingAuditDecision["actor"] = claim.entryPoint,
	) {
		if (!claim.grantId) return;
		const grant = finishGrantReservation(this.store.grant(), claim, refund, actualCost);
		if (!grant) return;
		if (refund) {
			this.store.recordAudit([
				{
					...callAuditFields(claim),
					actor,
					event: "refund",
					outcome: "refunded",
					settledUsdMicros: cost(0),
				},
			]);
		}
		this.store.saveGrant(grant);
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
