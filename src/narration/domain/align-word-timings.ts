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
	if (!script.length || !spoken.length) return;
	const names = script.map(normalize);
	const lengths = cells <= 1_000_000 ? new Uint16Array(cells) : undefined;
	if (lengths) {
		for (let i = script.length - 1; i >= 0; i--) {
			for (let j = spoken.length - 1; j >= 0; j--) {
				const cell = i * width + j;
				lengths[cell] = names[i] === spoken[j].word
					? 1 + lengths[cell + width + 1]
					: Math.max(lengths[cell + width], lengths[cell + 1]);
			}
		}
	}

	const spokenNames = spoken.map(({ word }) => word);
	// Bound look-ahead on long clips without discarding all of their anchors.
	const distance = (words: readonly string[], from: number, target: string) => {
		const next = words.slice(from + 1, from + 17).indexOf(target);
		return next === -1 ? Infinity : next + 1;
	};
	let matched = 0;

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
			const position = i++;
			j++;
			const previous = timings.at(-1)?.endSeconds ?? 0;
			const endSeconds = Math.min(duration, match.endSeconds);
			const anchorStart = Math.min(duration, Math.max(previous, match.startSeconds));
			if (endSeconds <= anchorStart) continue;
			const startSeconds = position > 0 && !timings.length && anchorStart === 0
				? endSeconds * (position / (position + 1))
				: anchorStart;
			fill(position, startSeconds);
			timings.push({ word: script[position], startSeconds, endSeconds });
			matched++;
			continue;
		}
		if (lengths) {
			if (lengths[(i + 1) * width + j] > lengths[i * width + j + 1]) i++;
			else j++;
			continue;
		}
		const skipScript = distance(names, i, match.word);
		const skipSpoken = distance(spokenNames, j, names[i]);
		if (skipScript <= skipSpoken) i++;
		if (skipSpoken <= skipScript) j++;
	}
	if (matched / Math.max(script.length, spoken.length) < 2 / 3) return;
	fill(script.length, duration);
	return wordTimingsFitClip(timings, duration, narration) ? timings : undefined;
}
