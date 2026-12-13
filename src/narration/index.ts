export type {
	NarrationClip,
  NarrationClips,
	NarrationScene,
} from "./application/ports/narration-clips.js";
export {
	narrationKey,
	type NarrationRequest,
	type SpeechSynthesizer,
	type Synthesis,
} from "./application/ports/speech-synthesizer.js";
export { GenerateNarrationUseCase } from "./application/use-cases/generate-narration.js";
export { currentNarration, hasNarration, narrationFreshness, narrationTextChanged } from "./domain/current-narration.js";
export { voiceCommand } from "./interface/commands.js";
export { type Caption, captionsForScene, estimateWordTimings, recordedWordTimings } from "./domain/caption.js";
export type { WordTiming } from "./domain/word-timing.js";
