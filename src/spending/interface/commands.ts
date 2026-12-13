import { z } from "zod";
import {
	callIdPattern,
	type Spending,
	SpendingError,
} from "../application/spending.js";

export type Confirm = (message: string) => Promise<boolean>;

type ProjectScope = Readonly<{ project: string; configuration?: string }>;
type TerminalScope = ProjectScope & Readonly<{ confirm?: Confirm }>;
type OpenSpending = (scope: ProjectScope) => Spending;

const usdMicros = z.int().nonnegative();
const costsInput = z.strictObject({});
const costGroup = z.strictObject({
	id: z.string().nullable(),
	total: usdMicros,
});
const costsOutput = z.strictObject({
	total: usdMicros,
	reserved: usdMicros,
	byVideo: z.array(costGroup),
	byProvider: z.array(costGroup),
	openCalls: z.array(
		z.strictObject({
			callId: z.string().regex(callIdPattern),
			provider: z.string(),
			estimate: usdMicros,
			status: z.enum(["reserved", "started", "uncertain"]),
		}),
	),
});
const settleInput = z.strictObject({ callId: z.string().regex(callIdPattern) });
const settleOutput = z.strictObject({ settled: z.literal(true) });
const grantInput = z.strictObject({ usdMicros });
const grantOutput = z.strictObject({ revoked: z.boolean() });

export function dollars(micros: number): string {
	return `$${(micros / 1_000_000).toFixed(6)}`;
}

function terminalConfirmation(confirm?: Confirm): Confirm {
	if (!confirm) {
		throw new SpendingError(
			"confirmation-required",
			"Run this command in an interactive terminal.",
		);
	}
	return async (message) => {
		if (!(await confirm(message))) {
			throw new SpendingError(
				"confirmation-required",
				"The action was declined.",
			);
		}
		return true;
	};
}

export function costsCommand(openSpending: OpenSpending) {
	return {
		name: "costs" as const,
		description: "Show recorded and reserved costs by video and provider",
		inputSchema: costsInput,
		outputSchema: costsOutput,
		effects: ["read"] as const,
		mcpRead: true,
		cli: { usage: "costs", flags: {}, json: false },
		async run(input: unknown, scope: ProjectScope) {
			if (!costsInput.safeParse(input).success) {
				throw new SpendingError(
					"invalid-input",
					"Provide no arguments to costs.",
				);
			}
			return costsOutput.parse(await openSpending(scope).costs.execute());
		},
	};
}

export function costsSettleCommand(openSpending: OpenSpending) {
	return {
		name: "costs-settle" as const,
		description: "Record an unresolved paid call",
		inputSchema: settleInput,
		outputSchema: settleOutput,
		effects: ["write-project-files"] as const,
		cliOnly: true,
		confirmation: "terminal" as const,
		cli: {
			positional: "callId",
			usage: "costs-settle <call-id>",
			flags: {},
			json: false,
		},
		async run(input: unknown, scope: TerminalScope) {
			const result = settleInput.safeParse(input);
			if (!result.success)
				throw new SpendingError("invalid-input", "Provide a valid call id.");
			const confirm = terminalConfirmation(scope.confirm);
			const spending = openSpending(scope);
			const { callId } = result.data;
			const { openCalls } = await spending.costs.execute();
			const open = openCalls.find((call) => call.callId === callId);
			await confirm(
				`Record call ${callId}${open ? ` (${dollars(open.estimate)})` : ""} as uncertain?`,
			);
			await spending.settleUncertain.execute(callId);
			return settleOutput.parse({ settled: true });
		},
	};
}

export function spendingGrantCommand(openSpending: OpenSpending) {
	return {
		name: "spending-grant" as const,
		description: "Authorize or revoke unattended spending for this project",
		inputSchema: grantInput,
		outputSchema: grantOutput,
		effects: [] as const,
		cliOnly: true,
		confirmation: "terminal" as const,
		cli: {
			positional: "usdMicros",
			json: false,
			usage: "spending-grant <usd-micros> | spending-grant --revoke",
			flags: {
				revoke: {
					type: "boolean",
					description: "Revoke the current spending grant",
				},
			} as const,
		},
		async run(input: unknown, scope: TerminalScope) {
			const result = grantInput.safeParse(input);
			if (!result.success) {
				throw new SpendingError(
					"invalid-input",
					"Provide a non-negative amount in millionths of a US dollar or --revoke.",
				);
			}
			const confirm = terminalConfirmation(scope.confirm);
			const spending = openSpending(scope);
			const project = JSON.stringify(spending.project);
			const amount = result.data.usdMicros;
			const revoked = amount === 0;
			await confirm(
				revoked
					? `Revoke unattended spending for project ${project}?`
					: `Authorize ${dollars(amount)} of unattended spending for project ${project}?`,
			);
			await spending.grant.execute(amount);
			return grantOutput.parse({ revoked });
		},
	};
}

export { SpendingError };
