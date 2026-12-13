import { createElement } from "react";
import { Html5Audio, Sequence, staticFile, useCurrentFrame } from "remotion";
import {
  type MusicBed,
  musicBedVolume,
  type NarrationInterval,
} from "../../application/music-bed.js";

type MusicBedPlayback = {
  narration: readonly NarrationInterval[];
  duckingAmount: number;
};

export function MusicBeds({
  beds,
  narration,
  duckingAmount,
}: MusicBedPlayback & {
  beds: readonly MusicBed[];
}) {
  return beds.map((bed, index) =>
    createElement(
      Sequence,
      {
        key: `${bed.file}:${bed.startFrame}:${index}`,
        name: bed.file,
        from: bed.startFrame,
        durationInFrames: bed.endFrame - bed.startFrame,
        layout: "none",
      },
      createElement(MusicBedAudio, { bed, narration, duckingAmount }),
    ),
  );
}

function MusicBedAudio({ bed, narration, duckingAmount }: MusicBedPlayback & { bed: MusicBed }) {
  const frame = bed.startFrame + useCurrentFrame();
  return createElement(Html5Audio, {
    src: staticFile(bed.file),
    volume: musicBedVolume(bed, frame, narration, duckingAmount),
  });
}
