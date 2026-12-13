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
export { AlignNarrationUseCase } from "./application/use-cases/align-narration.js";
export { voiceAlignCommand, voiceAlignInstallCommand } from "./interface/commands.js";
export type { NarrationAudio } from "./application/ports/alignment-cache.js";
export type { WordAligner } from "./application/ports/word-aligner.js";
export { alignmentReceiptDirectory, alignmentReceiptPath } from "./domain/alignment-receipt.js";
