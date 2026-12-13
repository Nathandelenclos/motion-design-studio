import type { GenerationKey } from "../../../shared/index.js";
import type { TimingWarning, WordTiming } from "../../domain/word-timing.js";
import type { NarrationScene } from "./narration-clips.js";
import type { Alignment, AlignmentAudio } from "./word-aligner.js";

export type NarrationAudio = Readonly<{
	path: string;
	request: { narration: string };
	durationSeconds: number;
	wordTimings: readonly WordTiming[];
	timingWarning?: TimingWarning;
	usedFallback?: boolean;
	alignmentStale?: boolean;
}>;

export type AlignmentSource = NarrationAudio & AlignmentAudio & Readonly<{
	digest: GenerationKey;
	imported: boolean;
}>;

export type SceneAlignment = Readonly<{
	sceneId: string;
	narration: string;
	wordTimings: readonly WordTiming[];
	usedFallback: boolean;
}>;

export type AlignmentReceipt = Alignment & Readonly<{
	key: GenerationKey;
	callId: string;
	scenes: readonly SceneAlignment[];
}>;

export interface AlignmentCache {
	readSource(scene: NarrationScene, narration: string): AlignmentSource | undefined;
	readAudio(scene: NarrationScene, digest: GenerationKey): Uint8Array | undefined;
	findReusableAlignment(videoSlug: string, digest: GenerationKey): AlignmentReceipt | undefined;
	publishAlignment(videoSlug: string, digest: GenerationKey, receipt: AlignmentReceipt): Promise<void>;
}
