import { readPcmWave } from "../../shared/index.js";
import { monoPcmWave } from "../domain/pcm-wave.js";

const targetRate = 16_000;
export const maxWhisperDurationSeconds = 2_000;

export function whisperPcm(audio: Uint8Array): Uint8Array {
	const { sampleRate, channels, bits, frames, view } = readPcmWave(audio);
	if (sampleRate === targetRate && channels === 1 && bits === 16) return audio;
	const count = Math.max(1, Math.round(frames * targetRate / sampleRate));
	if (count > maxWhisperDurationSeconds * targetRate) throw new RangeError("Whisper audio exceeds the PCM conversion limit.");
	const samples = new Uint8Array(count * 2);
	const output = new DataView(samples.buffer);
	const bytesPerSample = bits / 8;

	function mono(frame: number) {
		let sum = 0;
		for (let channel = 0; channel < channels; channel++) {
			const offset = (frame * channels + channel) * bytesPerSample;
			switch (bits) {
				case 8: sum += (view.getUint8(offset) - 128) << 8; break;
				case 16: sum += view.getInt16(offset, true); break;
				case 24: sum += view.getInt16(offset + 1, true); break;
				case 32: sum += view.getInt32(offset, true) / 65_536; break;
			}
		}
		return sum / channels;
	}

	for (let index = 0; index < count; index++) {
		const start = Math.min(frames - 1, Math.floor(index * sampleRate / targetRate));
		const end = Math.min(frames, Math.max(start + 1, Math.floor((index + 1) * sampleRate / targetRate)));
		let total = 0;
		for (let frame = start; frame < end; frame++) total += mono(frame);
		output.setInt16(index * 2, Math.floor(total / (end - start)), true);
	}
	return monoPcmWave([samples], samples.byteLength, targetRate);
}
