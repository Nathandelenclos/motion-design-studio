declare const usdMicros: unique symbol;

export type Cost = number & { readonly [usdMicros]: true };

export function cost(value: unknown): Cost {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
		throw new Error(
			"Cost must be a non-negative integer in millionths of a US dollar.",
		);
	}
	return value as Cost;
}
