import { afterEach, describe, expect, it, vi } from "vitest";
import { readWaveforms, waveformPeaks } from "./waveform.js";

const audio = {
  length: 4,
  sampleRate: 4,
  numberOfChannels: 2,
  getChannelData: (channel: number) =>
    new Float32Array(channel ? [0, 0.75, 0, 0] : [0.25, 0, -0.5, 0]),
};

describe("Timeline waveforms", () => {
  it("keeps the loudest sample across channels in each interval", () => {
    expect(waveformPeaks(audio, 1, 2)).toEqual([0.75, 0.5]);
  });

  it("follows the placement duration when the source ends early", () => {
    expect(waveformPeaks(audio, 2, 4)).toEqual([0.75, 0.5, 0, 0]);
  });

  it("shows only the part of the source played by a shorter placement", () => {
    expect(waveformPeaks(audio, 0.5, 2)).toEqual([0.25, 0.75]);
  });
});

describe("Reading preview waveforms", () => {
  const path = "library/music/track.wav";
  const video = {
    fps: 30,
    audio: [
      { path, duration: 30 },
      { path, duration: 15 },
    ],
  };
  const response = (bytes = 10) =>
    new Response("wave bytes", { headers: { "Content-Length": String(bytes) } });

  function fixture({ bytes, seconds = 1 }: { bytes?: number; seconds?: number } = {}) {
    const fetch = vi.fn(async () => response(bytes));
    const decode = vi.fn(async () => audio);
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal(
      "OfflineAudioContext",
      class {
        decodeAudioData = decode;
      },
    );
    vi.stubGlobal(
      "Audio",
      class {
        duration = seconds;
        onloadedmetadata: (() => void) | null = null;
        set src(_url: string) {
          this.onloadedmetadata?.();
        }
        removeAttribute() {}
        load() {}
      },
    );
    return { fetch, decode, reply: vi.fn(), controller: new AbortController() };
  }

  afterEach(() => vi.unstubAllGlobals());

  it("decodes a shared source once for placements of different lengths", async () => {
    const { fetch, decode, reply, controller } = fixture();
    await readWaveforms(video, (value) => value, reply, controller.signal);
    expect(fetch).toHaveBeenCalledOnce();
    expect(decode).toHaveBeenCalledOnce();
    expect(reply.mock.calls.map(([message]) => message.peaks)).toEqual([
      [0.25, 0.75, 0.5, 0],
      [0.25, 0.75],
    ]);
  });

  it.each([{ bytes: 129 * 1024 * 1024 }, { seconds: 601 }])(
    "keeps the placements when the source exceeds the waveform limits $bytes $seconds",
    async (limits) => {
      const { decode, reply, controller } = fixture(limits);
      await readWaveforms(video, (value) => value, reply, controller.signal);
      expect(decode).not.toHaveBeenCalled();
      expect(reply.mock.calls.map(([message]) => message.peaks)).toEqual([null, null]);
    },
  );

  it("discards results after the preview is closed during decode", async () => {
    const { decode, reply, controller } = fixture();
    decode.mockImplementationOnce(async () => {
      controller.abort();
      return audio;
    });
    await readWaveforms(video, (value) => value, reply, controller.signal);
    expect(decode).toHaveBeenCalledOnce();
    expect(reply).not.toHaveBeenCalled();
  });
});
