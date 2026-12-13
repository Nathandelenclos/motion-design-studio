import { type Cost, cost } from "../../shared/domain/cost.js";

// Hundredths of a USD micro per token, priced 2026-12-13.
const textInput = 60n;
const cachedTextInput = 6n;
const textOutput = 240n;
const audioOutput = 2000n;
const contextTokens = 128_000n;

function micros(value: bigint): Cost {
	return cost(Number((value + 99n) / 100n));
}

export function maximumRealtimeCost(cap: number): Cost {
	return micros(contextTokens * textInput + BigInt(cap) * audioOutput);
}

export function priceRealtimeUsage(
	usage: Readonly<{
		inputText: number;
		cachedText: number;
		outputText: number;
		outputAudio: number;
	}>,
): Cost {
	const units =
		BigInt(usage.inputText - usage.cachedText) * textInput +
		BigInt(usage.cachedText) * cachedTextInput +
		BigInt(usage.outputText) * textOutput +
		BigInt(usage.outputAudio) * audioOutput;
	return micros(units);
}
