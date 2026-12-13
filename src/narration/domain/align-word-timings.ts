import { narrationWords, type WordTiming, wordTimingsFitClip } from "./word-timing.js";

const normalize = (word: string) => word.normalize("NFKC").toLowerCase().replaceAll("’", "'");

export function alignWordTimings(
	narration: string,
	duration: number,
	transcript: readonly WordTiming[],
): WordTiming[] | undefined {
	const script = narrationWords(narration).map(({ segment }) => segment);
	const spoken = transcript.flatMap(({ word, startSeconds, endSeconds }) => {
		const parts = narrationWords(word);
		return parts.map(({ segment }, index) => ({
			word: normalize(segment),
			startSeconds: startSeconds + (endSeconds - startSeconds) * (index / parts.length),
			endSeconds: startSeconds + (endSeconds - startSeconds) * ((index + 1) / parts.length),
		}));
	});
	const width = spoken.length + 1;
	const cells = (script.length + 1) * width;
	if (!script.length || !spoken.length || cells > 1_000_000) return;
	const names = script.map(normalize);
	const lengths = new Uint16Array(cells);
	for (let i = script.length - 1; i >= 0; i--) {
		for (let j = spoken.length - 1; j >= 0; j--) {
			const cell = i * width + j;
			lengths[cell] = names[i] === spoken[j].word
				? 1 + lengths[cell + width + 1]
				: Math.max(lengths[cell + width], lengths[cell + 1]);
		}
	}
	if (lengths[0] / Math.max(script.length, spoken.length) < 2 / 3) return;
	const timings: WordTiming[] = [];
	function fill(until: number, end: number) {
		if (until === timings.length) return;
		let start = timings.at(-1)?.endSeconds ?? 0;
		if (start === end && timings.length) {
			// A missing word between touching anchors shares the preceding span.
			const previous = timings.pop();
			start = previous?.startSeconds ?? start;
		}
		const first = timings.length;
		const count = until - first;
		for (let index = 0; index < count; index++) {
			timings.push({
				word: script[first + index],
				startSeconds: start + (end - start) * (index / count),
				endSeconds: index === count - 1 ? end : start + (end - start) * ((index + 1) / count),
			});
		}
	}
	for (let i = 0, j = 0; i < script.length && j < spoken.length;) {
		const match = spoken[j];
		if (names[i] === match.word) {
			const previous = timings.at(-1)?.endSeconds ?? 0;
			const endSeconds = Math.min(duration, match.endSeconds);
			const anchorStart = Math.min(duration, Math.max(previous, match.startSeconds));
			const startSeconds = i > 0 && !timings.length && anchorStart === 0
				? endSeconds * (i / (i + 1))
				: anchorStart;
			fill(i, startSeconds);
			timings.push({ word: script[i++], startSeconds, endSeconds });
			j++;
		} else if (lengths[(i + 1) * width + j] > lengths[i * width + j + 1]) {
			i++;
		} else {
			j++;
		}
	}
	fill(script.length, duration);
	return wordTimingsFitClip(timings, duration, narration) ? timings : undefined;
}
