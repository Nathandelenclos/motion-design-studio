import { createHash } from "node:crypto";
import { generationKey, type Permit, type ProviderFailure, type ReportedUsage } from "../../../providers/index.js";
import { readGenerationKey, type Cost, type GenerationKey } from "../../../shared/index.js";
import type { WordTiming } from "../../domain/word-timing.js";

export type AlignmentAudio = Readonly<{ byteLength: number; durationSeconds: number }>;
// The same audio can be reused across scripts. Adapters transcribe it once
// and the narration domain applies the script projection without provider input.
export type AlignmentRequest = Readonly<{ audio: Uint8Array }>;

export type Alignment = Readonly<{
	words: readonly WordTiming[];
	usage?: ReportedUsage;
}>;

export interface WordAligner {
	readonly provider: "whisper-cpp" | "openai";
	readonly model: string;
	estimate(audio: AlignmentAudio): Cost;
	align(request: AlignmentRequest, permit: Permit): Promise<
		({ kind: "succeeded" } & Alignment) | (ProviderFailure & { usage?: ReportedUsage })
	>;
}

export function alignmentAudioDigest(audio: Uint8Array): GenerationKey {
	return readGenerationKey(createHash("sha256").update(audio).digest("hex"));
}

export function alignmentKey(
	{ provider, model }: Pick<WordAligner, "provider" | "model">,
	digest: GenerationKey,
): GenerationKey {
	return generationKey("word-aligner", provider, "1", { model, audio: digest, take: 1 });
}
