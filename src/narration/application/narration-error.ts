export class NarrationError extends Error {
	constructor(
		readonly code:
			| "not-found"
			| "forbidden"
			| "check-failed"
			| "internal"
			| "confirmation-required"
			| "conflict"
			| "provider-failed"
			| "provider-outcome-uncertain"
			| "cancelled",
		message: string,
		options?: ErrorOptions,
	) {
		super(message, options);
	}
}
