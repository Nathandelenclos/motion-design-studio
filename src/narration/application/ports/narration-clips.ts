import type { ReportedUsage } from "../../../providers/index.js";
import type { GenerationKey, ProviderId } from "../../../shared/index.js";
import type { TimingWarning, WordTiming } from "../../domain/word-timing.js";
import type { NarrationRequest } from "./speech-synthesizer.js";

export type NarrationScene = Readonly<{ videoSlug: string; sceneId: string }>;

export type NarrationClip = Readonly<{
	scene: NarrationScene;
	path: string;
	durationSeconds: number;
	generationKey: GenerationKey;
	provider: ProviderId;
	requestVersion: string;
	request: NarrationRequest;
	callId: string;
	usage: ReportedUsage;
	wordTimings: readonly WordTiming[];
	timingWarning?: TimingWarning;
}>;

export interface NarrationClips {
	read(scene: NarrationScene): {
		path: string;
		metadataPath: string;
		revision: string | null;
		clip?: NarrationClip;
	};
	publish(
		clip: Omit<NarrationClip, "path" | "durationSeconds">,
		audio: Uint8Array | NarrationClip,
		revision: string | null,
		guard?: { sourceRevision?: string | null; signal?: AbortSignal },
	): Promise<NarrationClip>;
}
