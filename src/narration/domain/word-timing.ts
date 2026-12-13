export type WordTiming = Readonly<{
	word: string;
	startSeconds: number;
	endSeconds: number;
}>;

export type TimingWarning = "adjusted" | "unavailable";

const segmenter = new Intl.Segmenter("en", { granularity: "word" });

export function narrationWords(narration: string) {
	return [...segmenter.segment(narration)].filter(
		({ isWordLike }) => isWordLike,
	);
}

export function wordTimingsFitClip(
	timings: readonly WordTiming[],
	durationSeconds: number,
	narration: string,
): boolean {
	if (timings.length === 0) return true;
	const words = narrationWords(narration);
	if (timings.length !== words.length) return false;
	return timings.every(
		({ word, startSeconds, endSeconds }, index) =>
			word === words[index].segment &&
			startSeconds >= (timings[index - 1]?.endSeconds ?? 0) &&
			startSeconds < endSeconds &&
			endSeconds <= durationSeconds,
	);
}
