import type { DocumentWriter } from "../../../catalog/application/ports/document-writer.js";
import { revisionConflict } from "../../../catalog/application/use-cases/write-project-document.js";
import { readDocumentSnapshot } from "../../../catalog/document-write.js";
import { editSceneText } from "../edit-scene-text.js";
import type { CheckScriptUseCase } from "./check-script.js";

type ScriptLocation = { projectRoot: string; videoSlug: string };
type SceneEdit = ScriptLocation & {
  sceneId: string;
  narration: string;
  intent: string;
  expectedRevision: string;
};

export async function readScriptSnapshot(
  reader: Pick<DocumentWriter, "read">,
  checkScript: CheckScriptUseCase,
  scope: ScriptLocation,
) {
  const file = await readDocumentSnapshot(
    reader,
    scope.projectRoot,
    `videos/${scope.videoSlug}/script.json`,
    true,
  );
  const script = await checkScript.validateRead(file.contents.replace(/^\uFEFF/u, ""), scope);
  return { file, script };
}

export class ReadStudioScriptUseCase {
  constructor(
    private readonly reader: Pick<DocumentWriter, "read">,
    private readonly checkScript: CheckScriptUseCase,
    private readonly narrationChanged: (videoSlug: string, sceneId: string, narration: string) => boolean,
  ) {}

  async execute(scope: ScriptLocation) {
    const { file, script } = await readScriptSnapshot(this.reader, this.checkScript, scope);
    return {
      revision: file.revision,
      scenes: script.scenes.map((scene) => ({
        ...scene,
        stale: this.narrationChanged(scope.videoSlug, scene.id, scene.narration),
      })),
    };
  }
}

export class EditScriptSceneUseCase {
  constructor(
    private readonly reader: Pick<DocumentWriter, "read">,
    private readonly checkScript: CheckScriptUseCase,
  ) {}

  async execute(edit: SceneEdit) {
    const { file, script } = await readScriptSnapshot(this.reader, this.checkScript, edit);
    if (file.revision !== edit.expectedRevision) throw revisionConflict(file.path, file.revision);
    return editSceneText(file.contents, script, edit.sceneId, edit);
  }
}
