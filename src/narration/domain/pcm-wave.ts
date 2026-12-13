export function pcm24kWave(
	chunks: readonly Uint8Array[],
	length: number,
): Uint8Array {
	return monoPcmWave(chunks, length, 24_000);
}

export function monoPcmWave(
	chunks: readonly Uint8Array[],
	length: number,
	sampleRate: number,
): Uint8Array {
	const wave = new Uint8Array(44 + length);
	const view = new DataView(wave.buffer);
	view.setUint32(0, 0x52494646); // RIFF
	view.setUint32(4, 36 + length, true);
	view.setUint32(8, 0x57415645); // WAVE
	view.setUint32(12, 0x666d7420); // fmt
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true); // PCM
	view.setUint16(22, 1, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	view.setUint32(36, 0x64617461); // data
	view.setUint32(40, length, true);
	let offset = 44;
	for (const chunk of chunks) {
		wave.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return wave;
}
