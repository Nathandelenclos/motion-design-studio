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

async function readScriptSnapshot(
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
    private readonly savedNarration: (videoSlug: string, sceneId: string) => string | undefined,
  ) {}

  async execute(scope: ScriptLocation) {
    const { file, script } = await readScriptSnapshot(this.reader, this.checkScript, scope);
    return {
      revision: file.revision,
      scenes: script.scenes.map((scene) => {
        const previous = this.savedNarration(scope.videoSlug, scene.id);
        return { ...scene, stale: previous !== undefined && previous !== scene.narration };
      }),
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
