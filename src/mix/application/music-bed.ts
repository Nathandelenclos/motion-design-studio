import type { MusicBedEnvelope } from "../domain/music-bed-volume.js";

export {
  musicBedVolume,
  type NarrationInterval,
} from "../domain/music-bed-volume.js";

export type MusicBed = Readonly<{ file: string }> & MusicBedEnvelope;
