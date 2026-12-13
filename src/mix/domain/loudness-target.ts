const loudnessTargets = {
  // YouTube mastering recommendation: https://masteringkit.com/mastering-for-youtube
  youtube: { loudnessLufs: -14, truePeakDbtp: -1 },
  // EBU R 128 and its production peak limit: https://tech.ebu.ch/docs/r/r128.pdf
  "ebu-r128": { loudnessLufs: -23, truePeakDbtp: -1 },
  // Apple Podcasts audio requirements: https://podcasters.apple.com/support/893-audio-requirements
  podcast: { loudnessLufs: -16, truePeakDbtp: -1 },
} as const;

export type LoudnessPreset = keyof typeof loudnessTargets;
export const defaultLoudnessPreset = "youtube" satisfies LoudnessPreset;
export const loudnessPresets = Object.keys(loudnessTargets) as LoudnessPreset[];
export { loudnessTargets };

export function gainForLoudnessTarget(
  mix: { loudnessLufs: number | null; truePeakDbtp: number | null },
  target: { loudnessLufs: number; truePeakDbtp: number },
) {
  const loudnessGain = mix.loudnessLufs === null ? 0 : target.loudnessLufs - mix.loudnessLufs;
  return mix.truePeakDbtp === null
    ? loudnessGain
    : Math.min(loudnessGain, target.truePeakDbtp - mix.truePeakDbtp);
}
