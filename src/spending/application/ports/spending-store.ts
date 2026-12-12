import type { Cost } from "../../../shared/index.js";
import type { Claim, LedgerEntry, Owner } from "../../domain/paid-call.js";

export type SpendingGrant = Readonly<{
	id: string;
	total: Cost;
	remaining: Cost;
	pending: Readonly<Record<string, Cost>>;
}>;

export interface SpendingStore {
	withProjectLock<T>(operation: () => T | Promise<T>): Promise<T>;
	budget(): Cost;
	claims(): Claim[];
	ledger(): LedgerEntry[];
	reserve(claims: readonly Claim[]): void;
	replaceClaim(previous: Claim, next: Claim): void;
	release(claim: Claim): void;
	append(entry: LedgerEntry): void;
	grant(): SpendingGrant | undefined;
	saveGrant(grant: SpendingGrant): void;
}

export interface SpendingProcess {
	readonly owner: Owner;
	isInactive(owner: Owner): boolean;
	newId(): string;
	now(): string;
}

export type PaidOutputLookup = (claim: Claim) => Promise<boolean>;
