import { videoFileSchema } from "../../../project/index.js";
import type { VideoComposition } from "../../../render/index.js";
import { placeSoundEffect, type SoundEffectPlacement } from "../../../sound-effects/index.js";
import { CommandError } from "../../command.js";
import { readDocumentSnapshot } from "../../document-write.js";
import type { DocumentWriter } from "../ports/document-writer.js";
import { revisionConflict, type WriteProjectDocumentUseCase } from "./write-project-document.js";

type PlacementScope = { projectRoot: string; confirm?: (message: string) => Promise<boolean> };
type PlacementTarget = { videoSlug: string; expectedRevision?: string };

export class PlaceSoundEffectUseCase {
  constructor(private readonly ports: {
    reader: Pick<DocumentWriter, "read">;
    writer: WriteProjectDocumentUseCase;
    listVideos(projectRoot: string): Promise<readonly VideoComposition[]>;
    hasLocalAudioFile(projectRoot: string, path: string): Promise<boolean>;
  }) {}

  private async read({ videoSlug, expectedRevision }: PlacementTarget, projectRoot: string) {
    const snapshot = await readDocumentSnapshot(this.ports.reader, projectRoot, `videos/${videoSlug}/video.json`);
    if (expectedRevision !== undefined && expectedRevision !== snapshot.revision) {
      throw revisionConflict(snapshot.path, snapshot.revision);
    }
    return snapshot;
  }

  async prepare(target: PlacementTarget, { projectRoot }: PlacementScope) {
    const { path, revision } = await this.read(target, projectRoot);
    return { path, currentRevision: revision };
  }

  async execute(
    input: PlacementTarget & { placement: SoundEffectPlacement },
    { projectRoot, confirm }: PlacementScope,
  ) {
    const { videoSlug, placement, expectedRevision } = input;
    const snapshot = await this.read(input, projectRoot);
    const { path, revision } = snapshot;
    let raw: unknown;
    try {
      raw = JSON.parse(snapshot.contents);
    } catch {
      throw new CommandError("check-failed", "The video document must contain valid JSON.");
    }
    const parsed = videoFileSchema.safeParse(raw);
    if (!parsed.success) throw new CommandError("check-failed", "The video document is invalid.");
    const video = (await this.ports.listVideos(projectRoot)).find(({ id }) => id === videoSlug);
    if (!video) throw new CommandError("check-failed", "The video timing could not be resolved.");
    if (!placeSoundEffect(placement, video.scenes, video.durationInFrames)) {
      throw new CommandError("invalid-input", "Sound effect references an unknown cue or starts outside its scene or video.");
    }
    if (!(await this.ports.hasLocalAudioFile(projectRoot, placement.path))) {
      throw new CommandError("forbidden", "Sound effect must be a local regular file.");
    }
    const current = parsed.data.soundEffects ?? [];
    if (current.some((effect) => JSON.stringify(effect) === JSON.stringify(placement))) {
      return { path, revision: snapshot.revision };
    }
    if (expectedRevision === undefined && !confirm) {
      throw new CommandError("confirmation-required", `Replacement of ${path} needs approval.`, {
        currentRevision: revision,
      });
    }
    return this.ports.writer.execute({
      path, projectRoot, confirm, expectedRevision: revision,
      data: { ...(raw as object), soundEffects: [...current, placement] },
    });
  }
}
