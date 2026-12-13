export function withoutWhisperBuildProbe(source: string): string {
	const parts = source.split("\t./main -h\n");
	if (parts.length !== 2) throw new Error("The pinned Whisper build recipe could not be verified.");
	return parts.join("");
}
