const inspect = Symbol.for("nodejs.util.inspect.custom");

export class ProviderKey {
	readonly #value: string;

	constructor(value: string) {
		if (!/^[\x21-\x7e]+$/.test(value) || value.trim() !== value) {
			throw new Error("Invalid provider credential.");
		}
		this.#value = value;
	}

	reveal(): string {
		return this.#value;
	}

	toString(): string {
		return "[redacted]";
	}

	readonly toJSON = this.toString;
	readonly [inspect] = this.toString;
}
