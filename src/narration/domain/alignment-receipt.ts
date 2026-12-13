import type { GenerationKey } from "../../shared/domain/provider.js";

export function alignmentReceiptDirectory(videoSlug: string) {
	return `videos/${videoSlug}/audio/word-alignments`;
}

export function alignmentReceiptPath(videoSlug: string, digest: GenerationKey) {
	return `${alignmentReceiptDirectory(videoSlug)}/${digest}.json`;
}
