export type WordTiming = Readonly<{
	word: string;
	startSeconds: number;
	endSeconds: number;
}>;

export function wordTimingsFitClip(
	timings: readonly WordTiming[],
	durationSeconds: number,
): boolean {
	return timings.every(
		({ word, startSeconds, endSeconds }, index) =>
			word.trim().length > 0 &&
			startSeconds >= (timings[index - 1]?.startSeconds ?? 0) &&
			startSeconds < endSeconds &&
			endSeconds <= durationSeconds,
	);
}
