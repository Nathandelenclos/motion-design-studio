import {
	type Spending,
	SpendingError,
	callId,
	cost,
} from "../application/use-cases/spending.js";

export type Confirm = (message: string) => Promise<boolean>;

function dollars(micros: number): string {
	return `$${(micros / 1_000_000).toFixed(6)}`;
}

export const spendingHelp = [
	"  costs                          Show estimated totals by video and provider",
	"  costs-settle <call-id>          Record an unresolved paid call",
	"  spending-grant <usd-micros>     Authorize unattended spending for this project",
].join("\n");

export function spendingCommands(spending: Spending) {
	async function confirmAction(confirm: Confirm | undefined, message: string) {
		if (!confirm) {
			throw new SpendingError(
				"confirmation-required",
				"Run this command in an interactive terminal.",
			);
		}
		if (!(await confirm(message))) {
			throw new SpendingError(
				"confirmation-required",
				"The action was declined.",
			);
		}
	}

	return {
		async costs() {
			const result = await spending.costs();
			return [
				`Total: ${dollars(result.total)}`,
				`Reserved: ${dollars(result.reserved)}`,
				"By video",
				...result.byVideo.map(
					({ id, total }) => `  ${id ?? "(no video)"}: ${dollars(total)}`,
				),
				"By provider",
				...result.byProvider.map(
					({ id, total }) => `  ${id}: ${dollars(total)}`,
				),
				...result.openCalls.map(
					(call) =>
						`  ${call.callId} ${call.provider} ${dollars(call.estimate)} (${call.status})`,
				),
			].join("\n");
		},
		async settle(value: string, confirm?: Confirm) {
			let id: string;
			try {
				id = callId(value);
			} catch {
				throw new SpendingError("invalid-input", "Provide a valid call id.");
			}
			const { openCalls } = await spending.costs();
			const open = openCalls.find((call) => call.callId === id);
			await confirmAction(
				confirm,
				`Record call ${id}${open ? ` (${dollars(open.estimate)})` : ""} as uncertain?`,
			);
			await spending.settleUncertain(id);
			return "Call settled.";
		},
		async grant(value: string, confirm?: Confirm) {
			const amount = Number(value);
			if (
				!/^[0-9]+$/.test(value) ||
				!Number.isSafeInteger(amount) ||
				amount === 0
			) {
				throw new SpendingError(
					"invalid-input",
					"Provide a positive amount in millionths of a US dollar.",
				);
			}
			await confirmAction(
				confirm,
				`Authorize ${dollars(amount)} of unattended spending for this project?`,
			);
			await spending.grant(cost(amount));
			return "Spending grant saved.";
		},
	};
}

export { SpendingError };
