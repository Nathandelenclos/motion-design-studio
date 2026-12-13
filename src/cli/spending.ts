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
