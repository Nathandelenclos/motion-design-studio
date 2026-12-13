import type {
	SpendingAuditDecision,
	SpendingAuditEntry,
} from "../../domain/audit-entry.js";
import type { Cost } from "../../../shared/index.js";
import type {
	Claim,
	LedgerEntry,
	Owner,
	Usage,
} from "../../domain/paid-call.js";

import type { SpendingGrant } from "../../domain/spending-grant.js";

export interface SpendingStore {
	readonly project: string;
	withProjectLock<T>(operation: () => T | Promise<T>): Promise<T>;
	budget(): Cost;
	configuredBudget(): Cost | undefined;
	claims(): Claim[];
	ledger(): LedgerEntry[];
	auditLog(): SpendingAuditEntry[];
	recordAudit(decisions: readonly SpendingAuditDecision[]): void;
	reserve(claims: readonly Claim[]): void;
	replaceClaim(previous: Claim, next: Claim): void;
	release(claim: Claim): void;
	append(entry: LedgerEntry): void;
	grant(): SpendingGrant | undefined;
	saveGrant(grant: SpendingGrant): void;
	revokeGrant(): void;
}

export interface SpendingProcess {
	readonly owner: Owner;
	isInactive(owner: Owner): boolean;
	newId(): string;
	now(): string;
}

export type PaidOutputLookup = (
	claim: Claim,
) => Promise<boolean | Readonly<{ usage: Usage; actualCost: Cost }>>;
