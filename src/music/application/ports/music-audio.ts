export type MusicAudio = Readonly<{
  samples: Int16Array;
  sampleRate: number;
  channels: number;
}>;

export interface MusicAudioFiles {
  decode(projectRoot: string, file: string): Promise<MusicAudio>;
  publishFit(projectRoot: string, audio: Uint8Array): Promise<string>;
}
