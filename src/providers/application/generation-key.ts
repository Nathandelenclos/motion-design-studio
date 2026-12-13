import { createHash } from "node:crypto";
import {
	type GenerationKey,
	type ProviderId,
	readGenerationKey,
} from "../../shared/index.js";

type Json =
	| string
	| number
	| boolean
	| null
	| readonly Json[]
	| { readonly [key: string]: Json };

function canonical(value: Json): string {
	if (value === null || typeof value !== "object") {
		if (typeof value === "number" && !Number.isFinite(value)) {
			throw new Error("Invalid generation request.");
		}
		return JSON.stringify(value);
	}
	if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
	const fields = Object.entries(value).sort(([a], [b]) =>
		a < b ? -1 : a > b ? 1 : 0,
	);
	return `{${fields.map(([name, field]) => `${JSON.stringify(name)}:${canonical(field)}`).join(",")}}`;
}

export function generationKey(
	port: string,
	provider: ProviderId,
	requestVersion: string,
	request: { readonly take: number; readonly [key: string]: Json },
): GenerationKey {
	return readGenerationKey(
		createHash("sha256")
			.update(
				canonical([port, provider, requestVersion, request.take, request]),
			)
			.digest("hex"),
	);
}
