export function encodeWave(samples: Int16Array, sampleRate: number, channels: number): Uint8Array {
  const headerBytes = 44;
  const audio = new Uint8Array(headerBytes + samples.byteLength);
  const wav = new DataView(audio.buffer);
  const text = new TextEncoder();
  const bytesPerSample = Int16Array.BYTES_PER_ELEMENT;

  audio.set(text.encode("RIFF"), 0);
  wav.setUint32(4, audio.length - 8, true);
  audio.set(text.encode("WAVEfmt "), 8);
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true); // PCM
  wav.setUint16(22, channels, true);
  wav.setUint32(24, sampleRate, true);
  wav.setUint32(28, sampleRate * channels * bytesPerSample, true);
  wav.setUint16(32, channels * bytesPerSample, true);
  wav.setUint16(34, bytesPerSample * 8, true);
  audio.set(text.encode("data"), 36);
  wav.setUint32(40, samples.byteLength, true);
  for (const [index, sample] of samples.entries()) {
    wav.setInt16(headerBytes + index * bytesPerSample, sample, true);
  }

  return audio;
}
