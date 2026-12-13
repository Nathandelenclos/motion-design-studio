import { registerHooks } from "node:module";
import process from "node:process";

registerHooks({
	resolve(specifier, context, next) {
		return next(
			specifier.startsWith(".") && specifier.endsWith(".js")
				? specifier.replace(/\.js$/, ".ts")
				: specifier,
			context,
		);
	},
});

const { createSpending } = await import("../application/spending.ts");
const { readPaidCall } = await import("../domain/paid-call.ts");
const { FileSpendingStore } = await import("./file-spending-store.ts");
const [project, configuration, action, value] = process.argv.slice(2);
const store = new FileSpendingStore(project, configuration);
const spending = createSpending(store, store, async () => false);

if (action === "crash-before-publish") {
	store.reserve = () => process.exit(92);
}
if (action === "crash-after-record") {
	const append = store.append.bind(store);
	store.append = (entry) => {
		append(entry);
		process.exit(93);
	};
}

try {
	if (action === "crash") {
		await store.withProjectLock(() => process.exit(91));
	} else if (action === "settle") {
		await spending.settleUncertain.execute(value);
		console.log(JSON.stringify({ callId: value }));
	} else {
		const [permit] = await spending.reserve.execute(
			[
				readPaidCall({
					provider: "openai",
					port: action === "defer" ? "word-aligner" : "speech-synthesizer",
					deferred: action === "defer",
					command: "voice",
					entryPoint: "cli",
					video: "demo",
					generationKey: value.repeat(64),
					estimate: 800_000,
				}),
			],
			{
				kind: action.startsWith("crash-") ? "unattended" : "confirmed",
				maxCost: 900_000,
			},
		);
		if (action !== "defer") await permit.consume();
		if (action === "crash-after-record") {
			await spending.settle.execute(permit.callId, "rate-limited");
		}
		console.log(JSON.stringify({ callId: permit.callId }));
	}
} catch (error) {
	if (!error.code) throw error;
	console.log(JSON.stringify({ code: error.code }));
}
