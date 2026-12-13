export { createExampleMusic } from "./application/example-music.js";
export {
  musicBedSchema,
  musicFilePath,
  musicFitFilePattern,
  musicLibraryPath,
  musicLibrarySchema,
} from "./application/music-library.js";
export { type BeatGrid, type BeatTiming, snapToBeat } from "./domain/beat-grid.js";
export { beatGridSchema, type MusicTrack, musicFitIsCurrent } from "./application/music-library.js";
export type { MusicAudioFiles } from "./application/ports/music-audio.js";
export { FitMusicUseCase, trackBeatTiming } from "./application/use-cases/fit-music.js";
export { musicCommands } from "./interface/commands.js";
