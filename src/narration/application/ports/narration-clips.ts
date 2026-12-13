import type { ReportedUsage } from "../../../providers/index.js";
import type { GenerationKey, ProviderId } from "../../../shared/index.js";
import type { NarrationRequest } from "./speech-synthesizer.js";

export type NarrationScene = Readonly<{ videoSlug: string; sceneId: string }>;

export type NarrationClip = Readonly<{
	path: string;
	durationSeconds: number;
	generationKey: GenerationKey;
	provider: ProviderId;
	request: NarrationRequest;
	callId: string;
	usage: ReportedUsage;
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
		audio: Uint8Array,
		revision: string | null,
	): Promise<NarrationClip>;
}
