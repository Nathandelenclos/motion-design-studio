export type {
	NarrationClip,
	NarrationScene,
} from "./application/ports/narration-clips.js";
export {
	narrationKey,
	type NarrationRequest,
	type SpeechSynthesizer,
	type Synthesis,
} from "./application/ports/speech-synthesizer.js";
export { GenerateNarrationUseCase } from "./application/use-cases/generate-narration.js";
export { voiceCommand } from "./interface/commands.js";
