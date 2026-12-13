import type { GenerationKey } from "../../shared/domain/provider.js";

export const alignmentReceiptDirectory = ".mds/word-alignments";

export function alignmentReceiptPath(digest: GenerationKey) {
	return `${alignmentReceiptDirectory}/${digest}.json`;
}
