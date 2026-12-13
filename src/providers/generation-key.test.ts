import { describe, expect, it } from "vitest";
import { generationKey } from "./index.js";

describe("generation keys", () => {
	const request = {
		take: 1,
		narration: "Hello",
		voice: { id: "voice", speed: 1 },
		format: "wav",
	};

	it("hashes the canonical request independently of object field order", () => {
		const key = generationKey("speech-synthesizer", "openai", "v1", request);
		expect(key).toMatch(/^[a-f0-9]{64}$/);
		expect(
			generationKey("speech-synthesizer", "openai", "v1", {
				format: "wav",
				voice: { speed: 1, id: "voice" },
				narration: "Hello",
				take: 1,
			}),
		).toBe(key);
	});

	it("includes the port, provider, request version and each request field", () => {
		const key = generationKey("speech-synthesizer", "openai", "v1", request);
		const alternatives = [
			generationKey("other-port", "openai", "v1", request),
			generationKey("speech-synthesizer", "elevenlabs", "v1", request),
			generationKey("speech-synthesizer", "openai", "v2", request),
			...[
				{ take: 2 },
				{ narration: "Changed" },
				{ voice: { id: "other", speed: 1 } },
				{ format: "mp3" },
			].map((fields) =>
				generationKey("speech-synthesizer", "openai", "v1", {
					...request,
					...fields,
				}),
			),
		];
		expect(alternatives).not.toContain(key);
		expect(new Set(alternatives).size).toBe(alternatives.length);
	});
});
