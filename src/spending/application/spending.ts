import { PaidCallClaims } from "./paid-call-claims.js";
import type {
	PaidOutputLookup,
	SpendingProcess,
	SpendingStore,
} from "./ports/spending-store.js";
import { ActivateAlignmentUseCase } from "./use-cases/activate-alignment.js";
import { CreateLocalAlignmentPermitUseCase } from "./use-cases/create-local-alignment-permit.js";
import { ReadBudgetUseCase } from "./use-cases/read-budget.js";
import { ReadCostsUseCase } from "./use-cases/read-costs.js";
import { ReadSpendingAuditLogUseCase } from "./use-cases/read-spending-audit-log.js";
import { RecoverPaidCallsUseCase } from "./use-cases/recover-paid-calls.js";
import { ReleaseClaimUseCase } from "./use-cases/release-claim.js";
import { ReservePaidCallsUseCase } from "./use-cases/reserve-paid-calls.js";
import { SettlePaidCallUseCase } from "./use-cases/settle-paid-call.js";
import { SettleUncertainCallUseCase } from "./use-cases/settle-uncertain-call.js";
import { UpdateSpendingGrantUseCase } from "./use-cases/update-spending-grant.js";

export function createSpending(
	store: SpendingStore,
	process: SpendingProcess,
	hasCompletedOutput: PaidOutputLookup,
) {
	const claims = new PaidCallClaims(store, process);
	return {
		project: store.project,
		reserve: new ReservePaidCallsUseCase(claims),
		localAlignment: new CreateLocalAlignmentPermitUseCase(process),
		activateAlignment: new ActivateAlignmentUseCase(claims),
		release: new ReleaseClaimUseCase(claims),
		settle: new SettlePaidCallUseCase(claims),
		settleUncertain: new SettleUncertainCallUseCase(claims),
		recover: new RecoverPaidCallsUseCase(claims, hasCompletedOutput),
		costs: new ReadCostsUseCase(store),
		budget: new ReadBudgetUseCase(store),
		auditLog: new ReadSpendingAuditLogUseCase(store),
		grant: new UpdateSpendingGrantUseCase(store, process),
	};
}

export type Spending = ReturnType<typeof createSpending>;

export { callIdPattern, SpendingError } from "../domain/paid-call.js";

export { auditActors, auditEvents, auditOutcomes } from "../domain/audit-entry.js";
