import { type commands, dollars } from "../catalog/compose.js";

export function formatCosts(
	result: Awaited<ReturnType<typeof commands.costs.run>>,
): string {
	return [
		`Total: ${dollars(result.total)}`,
		`Reserved: ${dollars(result.reserved)}`,
		"By video",
		...result.byVideo.map(
			({ id, total }) => `  ${id ?? "(no video)"}: ${dollars(total)}`,
		),
		"By provider",
		...result.byProvider.map(({ id, total }) => `  ${id}: ${dollars(total)}`),
		...result.openCalls.map(
			(call) =>
				`  ${call.callId} ${call.provider} ${dollars(call.estimate)} (${call.status})`,
		),
	].join("\n");
}

export function formatSpendingLog(
	result: Awaited<ReturnType<(typeof commands)["spending-log"]["run"]>>,
): string {
	if (result.entries.length === 0) return "No spending decisions recorded.";
	return result.entries
		.map((entry) =>
			[
				entry.time,
				entry.event,
				entry.operation,
				`(${entry.actor})`,
				entry.callId ?? entry.grantId,
				entry.video,
				entry.provider,
				`estimate ${dollars(entry.estimateUsdMicros)}`,
				entry.settledUsdMicros === undefined
					? undefined
					: `settled ${dollars(entry.settledUsdMicros)}`,
				entry.settledCredits === undefined
					? undefined
					: `${entry.settledCredits} credits`,
				entry.outcome,
			]
				.filter((part) => part !== undefined)
				.join(" "),
		)
		.join("\n");
}
