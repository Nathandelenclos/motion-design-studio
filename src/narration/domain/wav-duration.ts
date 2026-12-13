export function wavDurationSeconds(audio: Uint8Array): number {
	const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
	const invalid = () => new Error("Invalid narration WAV.");
	if (
		view.byteLength < 12 ||
		view.getUint32(0) !== 0x52494646 ||
		view.getUint32(8) !== 0x57415645 ||
		view.getUint32(4, true) !== view.byteLength - 8
	)
		throw invalid();

	let sampleRate = 0;
	let bytesPerFrame = 0;
	let dataSize = 0;
	let offset = 12;
	while (offset + 8 <= view.byteLength) {
		const kind = view.getUint32(offset);
		const size = view.getUint32(offset + 4, true);
		const start = offset + 8;
		offset = start + size + (size % 2);
		if (offset > view.byteLength) throw invalid();

		if (kind === 0x666d7420) {
			if (sampleRate || size < 16 || view.getUint16(start, true) !== 1)
				throw invalid();
			const channels = view.getUint16(start + 2, true);
			sampleRate = view.getUint32(start + 4, true);
			const byteRate = view.getUint32(start + 8, true);
			bytesPerFrame = view.getUint16(start + 12, true);
			const bits = view.getUint16(start + 14, true);
			if (
				!sampleRate ||
				!channels ||
				![8, 16, 24, 32].includes(bits) ||
				bytesPerFrame !== (channels * bits) / 8 ||
				byteRate !== sampleRate * bytesPerFrame
			) {
				throw invalid();
			}
		}
		if (kind === 0x64617461) {
			if (dataSize || !size) throw invalid();
			dataSize = size;
		}
	}
	if (
		offset !== view.byteLength ||
		!dataSize ||
		!bytesPerFrame ||
		dataSize % bytesPerFrame
	)
		throw invalid();
	return dataSize / bytesPerFrame / sampleRate;
}
