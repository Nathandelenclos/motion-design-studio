export const providerKeyEnvironment = { openai: "OPENAI_API_KEY", elevenlabs: "ELEVENLABS_API_KEY" } as const;

export const providerIds = [
	"elevenlabs",
	"openai",
	"anthropic",
	"google",
	"whisper-cpp",
] as const;
export type ProviderId = (typeof providerIds)[number];

declare const generationKeyBrand: unique symbol;

export type GenerationKey = string & { readonly [generationKeyBrand]: true };

export function readProviderId(value: unknown): ProviderId {
	const match = providerIds.find((provider) => provider === value);
	if (!match) throw new Error("Unknown provider.");
	return match;
}

export function readGenerationKey(value: unknown): GenerationKey {
	if (
		typeof value !== "string" ||
		value.length !== 64 ||
		!/^[0-9a-f]{64}$/.test(value)
	) {
		throw new Error("Invalid generation key.");
	}
	return value as GenerationKey;
}
