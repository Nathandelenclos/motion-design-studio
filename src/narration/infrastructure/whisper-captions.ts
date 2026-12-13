import type { Caption } from "@remotion/captions";
import type { WordTiming } from "../domain/word-timing.js";

export function captionWords(captions: readonly Caption[]): WordTiming[] {
	return captions.flatMap(({ text, startMs, endMs }) =>
		text.trim() && Number.isFinite(startMs) && Number.isFinite(endMs) && startMs >= 0 && endMs > startMs
			? [{ word: text.trim(), startSeconds: startMs / 1000, endSeconds: endMs / 1000 }]
			: [],
	);
}
