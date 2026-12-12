import { cwd } from "node:process";
import {
	type Confirm,
	SpendingError,
	composeSpending,
	spendingHelp,
} from "../catalog/compose.js";

type Invocation = Readonly<{
	project?: string;
	configuration?: string;
	confirm?: Confirm;
}>;

export async function runSpending(
	args: string[],
	output: Pick<Console, "log" | "error">,
	invocation: Invocation = {},
): Promise<number | undefined> {
	const [name, value, ...extra] = args;
	if (name !== "costs" && name !== "costs-settle" && name !== "spending-grant")
		return;
	if (value === "--help" || value === "-h") {
		output.log(
			spendingHelp
				.split("\n")
				.find((line) => line.trimStart().split(" ")[0] === name),
		);
		return 0;
	}
	if (
		extra.length ||
		(name === "costs" ? value !== undefined : value === undefined)
	) {
		output.error(`Invalid arguments. Run motion-design-studio ${name} --help.`);
		return 1;
	}
	try {
		const { commands } = composeSpending(
			invocation.project ?? cwd(),
			invocation.configuration,
		);
		const result = await (name === "costs"
			? commands.costs()
			: name === "costs-settle"
				? commands.settle(value, invocation.confirm)
				: commands.grant(value, invocation.confirm));
		output.log(result);
		return 0;
	} catch (error) {
		output.error(
			error instanceof SpendingError
				? error.message
				: "Could not read or update project spending.",
		);
		return 1;
	}
}

export { spendingHelp };
