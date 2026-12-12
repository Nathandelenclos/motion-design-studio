import { type Cost, cost } from "../../../shared/index.js";
import {
	type Claim,
	type Outcome,
	type PaidCall,
	type Usage,
	SpendingError,
	callId,
	claimKey,
	costSummary,
	generationKey,
	readClaim,
	readLedgerEntry,
	readPaidCall,
	total,
} from "../../domain/paid-call.js";
import type {
	PaidOutputLookup,
	SpendingProcess,
	SpendingStore,
} from "../ports/spending-store.js";

type Authorization = Readonly<{
	kind: "confirmed" | "unattended";
	maxCost?: Cost;
}>;

export function createSpending(
	store: SpendingStore,
	process: SpendingProcess,
	hasCompletedOutput: PaidOutputLookup,
) {
	const deferredReservations = new Map<string, Claim>();

	function claimFor(id: string) {
		return store.claims().find((claim) => claim.callId === callId(id));
	}

	function ownedClaim(id: string): Claim {
		const claim = claimFor(id);
		if (!claim || claim.owner.runId !== process.owner.runId) {
			throw new SpendingError(
				"conflict",
				"This process does not own the claim.",
			);
		}
		return claim;
	}

	function permit(claim: Claim, signal: AbortSignal) {
		return Object.freeze({
			callId: claim.callId,
			provider: claim.provider,
			generationKey: claim.generationKey,
			signal,
			consume: () =>
				store.withProjectLock(() => {
					const current = ownedClaim(claim.callId);
					if (
						signal.aborted ||
						current.deferred ||
						current.status !== "reserved" ||
						current.generationKey !== claim.generationKey ||
						current.provider !== claim.provider ||
						current.estimate !== claim.estimate ||
						current.grantId !== claim.grantId
					) {
						throw new SpendingError("conflict", "The permit cannot be used.");
					}
					if (claim.grantId && !finishGrantReservation(claim, false)) {
						throw new SpendingError(
							"confirmation-required",
							"The spending grant changed.",
						);
					}
					store.replaceClaim(current, { ...current, status: "started" });
				}),
		});
	}

	function recordOutcome(claim: Claim, outcome: Outcome, usage?: Usage) {
		if (!store.ledger().some(({ callId }) => callId === claim.callId)) {
			store.append(
				readLedgerEntry({ ...claim, outcome, usage, time: process.now() }),
			);
		}
		store.release(claim);
	}

	// Only the external grant can attest that a call still holds a refundable amount.
	function finishGrantReservation(claim: Claim, refund: boolean): boolean {
		if (!claim.grantId) return false;
		const grant = store.grant();
		if (grant?.id !== claim.grantId) return false;
		const { [claim.callId]: amount, ...pending } = grant.pending;
		if (amount === undefined) return false;
		store.saveGrant({
			...grant,
			pending,
			remaining: refund ? cost(grant.remaining + amount) : grant.remaining,
		});
		return true;
	}

	function releaseUnsent(claim: Claim) {
		store.release(claim);
		finishGrantReservation(claim, true);
	}

	return {
		reserve(
			calls: readonly PaidCall[],
			approval: Authorization,
			signal = new AbortController().signal,
		) {
			return store.withProjectLock(() => {
				const requests = calls.map(readPaidCall);
				if (requests.length === 0) return [];
				const estimate = total(requests);
				const ledger = store.ledger();
				const open = store.claims();
				const recorded = new Set(ledger.map(({ callId }) => callId));
				const budget = store.budget();
				const used = total([
					...ledger,
					...open.filter(({ callId }) => !recorded.has(callId)),
				]);
				const remaining = cost(Math.max(0, budget - used));
				if (
					signal.aborted ||
					(approval.kind !== "confirmed" && approval.kind !== "unattended") ||
					approval.maxCost === undefined ||
					cost(approval.maxCost) < estimate
				) {
					throw new SpendingError(
						"confirmation-required",
						"Confirm the quoted cost.",
						estimate,
						remaining,
					);
				}
				const keys = new Set(open.map(claimKey));
				for (const request of requests) {
					const key = claimKey(request);
					if (keys.has(key)) {
						throw new SpendingError(
							"conflict",
							"The generation key already has a claim.",
							estimate,
							remaining,
						);
					}
					keys.add(key);
				}
				if (used > budget || estimate > remaining) {
					throw new SpendingError(
						"budget-exceeded",
						"Project budget exceeded.",
						estimate,
						remaining,
					);
				}
				const grant =
					approval.kind === "unattended" ? store.grant() : undefined;
				if (approval.kind === "unattended" && !grant) {
					throw new SpendingError(
						"confirmation-required",
						"Create a spending grant in a terminal.",
						estimate,
						remaining,
					);
				}
				if (grant && estimate > grant.remaining) {
					throw new SpendingError(
						"budget-exceeded",
						"Spending grant exceeded.",
						estimate,
						grant.remaining,
					);
				}
				const claims = requests.map((request) =>
					readClaim({
						...request,
						owner: process.owner,
						callId: process.newId(),
						time: process.now(),
						status: "reserved",
						grantId: grant?.id,
					}),
				);
				// Publish the external debit before any project claim can authorize a call.
				if (grant) {
					const pending = Object.fromEntries(
						claims.map(({ callId, estimate }) => [callId, estimate]),
					);
					store.saveGrant({
						...grant,
						pending: { ...grant.pending, ...pending },
						remaining: cost(grant.remaining - estimate),
					});
				}
				try {
					store.reserve(claims);
				} catch (error) {
					if (grant) store.saveGrant(grant);
					throw error;
				}
				return claims.map((claim) => {
					if (claim.deferred) deferredReservations.set(claim.callId, claim);
					return permit(claim, signal);
				});
			});
		},

		localAlignment(key: string, signal = new AbortController().signal) {
			let consumed = false;
			return Object.freeze({
				callId: process.newId(),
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
		},

		activateAlignment(id: string, key: string, signal: AbortSignal) {
			return store.withProjectLock(() => {
				const claim = ownedClaim(id);
				const initial = deferredReservations.get(id);
				if (
					!initial ||
					!claim.deferred ||
					claim.generationKey !== initial.generationKey
				) {
					throw new SpendingError(
						"conflict",
						"The alignment cannot be reserved.",
					);
				}
				const next = {
					...initial,
					generationKey: generationKey(key),
					deferred: false,
				};
				if (store.claims().some((open) => claimKey(open) === claimKey(next))) {
					throw new SpendingError(
						"conflict",
						"The alignment cannot be reserved.",
					);
				}
				store.replaceClaim(claim, next);
				deferredReservations.delete(id);
				return permit(next, signal);
			});
		},

		release(id: string) {
			return store.withProjectLock(() => {
				const claim = ownedClaim(id);
				if (claim.status !== "reserved") {
					throw new SpendingError(
						"conflict",
						"A started call must be settled.",
					);
				}
				releaseUnsent(claim);
				deferredReservations.delete(id);
			});
		},

		settle(id: string, outcome: Outcome, usage?: Usage) {
			return store.withProjectLock(() => {
				const claim = claimFor(id);
				if (store.ledger().some((entry) => entry.callId === id)) {
					if (claim) store.release(claim);
					return;
				}
				const owned = ownedClaim(id);
				if (owned.status !== "started") {
					throw new SpendingError(
						"conflict",
						"Only the owner can settle a started call.",
					);
				}
				if (outcome === "uncertain")
					store.replaceClaim(owned, { ...owned, status: "uncertain" });
				else if (outcome === "cancelled") releaseUnsent(owned);
				else recordOutcome(owned, outcome, usage);
			});
		},

		settleUncertain(id: string) {
			return store.withProjectLock(() => {
				const claim = claimFor(id);
				if (store.ledger().some((entry) => entry.callId === id)) {
					if (claim) store.release(claim);
					return;
				}
				if (!claim) throw new SpendingError("not-found", "Unknown call id.");
				if (
					claim.status !== "uncertain" &&
					claim.owner.host === process.owner.host &&
					!process.isInactive(claim.owner)
				) {
					throw new SpendingError("conflict", "The call is still running.");
				}
				if (claim.deferred) releaseUnsent(claim);
				else recordOutcome(claim, "uncertain");
			});
		},

		async recover() {
			const absent = await store.withProjectLock(() => {
				const recorded = new Set(store.ledger().map(({ callId }) => callId));
				const candidates = [];
				for (const claim of store.claims()) {
					if (recorded.has(claim.callId)) store.release(claim);
					else if (
						process.isInactive(claim.owner) &&
						claim.owner.host === process.owner.host
					) {
						if (claim.deferred) releaseUnsent(claim);
						else candidates.push(claim);
					}
				}
				return candidates;
			});
			for (const candidate of absent) {
				const complete = await hasCompletedOutput(candidate);
				await store.withProjectLock(() => {
					const claim = claimFor(candidate.callId);
					if (!claim) return;
					if (complete) recordOutcome(claim, "succeeded");
					else if (claim.status !== "uncertain") {
						store.replaceClaim(claim, { ...claim, status: "uncertain" });
					}
				});
			}
		},

		costs() {
			return store.withProjectLock(() => {
				const ledger = store.ledger();
				const recorded = new Set(ledger.map(({ callId }) => callId));
				const open = store
					.claims()
					.filter(({ callId }) => !recorded.has(callId));
				return {
					...costSummary(ledger, open),
					openCalls: open.map(({ callId, provider, estimate, status }) => ({
						callId,
						provider,
						estimate,
						status,
					})),
				};
			});
		},

		grant(amount: Cost) {
			return store.withProjectLock(() => {
				store.budget();
				store.saveGrant({
					id: process.newId(),
					total: cost(amount),
					remaining: cost(amount),
					pending: {},
				});
			});
		},
	};
}

export type Spending = ReturnType<typeof createSpending>;
export { SpendingError, callId, cost };
