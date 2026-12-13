export type Scene = Readonly<{
  id: string;
  narration: string;
  intent: string;
  targetDurationSeconds: number;
  visualNotes: string;
  cues?: Readonly<Record<string, number>>;
}>;

export type Script = Readonly<{ scenes: readonly Scene[] }>;

export const sceneIdPattern = /^[a-z0-9-]+$/;
export const cueNamePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const emptyScriptMessage = "The script must contain at least one scene.";

export class ScriptValidationError extends Error {
  constructor(
    message: string,
    readonly sceneNumber?: number,
  ) {
    super(message);
  }
}

function isValidDuration(duration: number): boolean {
  return Number.isFinite(duration) && duration > 0;
}

export function createScript(scenes: readonly Scene[]): Script {
  if (scenes.length === 0) {
    throw new ScriptValidationError(emptyScriptMessage);
  }

  const seenIds = new Set<string>();
  const validatedScenes = scenes.map((scene, index) => {
    const sceneNumber = index + 1;
    if (!sceneIdPattern.test(scene.id)) {
      throw new ScriptValidationError("id is invalid.", sceneNumber);
    }
    if (seenIds.has(scene.id)) {
      throw new ScriptValidationError("id is duplicated.", sceneNumber);
    }
    if (!isValidDuration(scene.targetDurationSeconds)) {
      throw new ScriptValidationError(
        "targetDurationSeconds must be finite and positive.",
        sceneNumber,
      );
    }
    seenIds.add(scene.id);
    return { ...scene };
  });
  return { scenes: validatedScenes };
}

export function sceneDurationSeconds(
  scene: Pick<Scene, "targetDurationSeconds">,
  narrationClipDurationSeconds?: number,
): number {
  const duration = narrationClipDurationSeconds ?? scene.targetDurationSeconds;
  if (!isValidDuration(duration)) {
    throw new RangeError("A scene duration must be finite and positive.");
  }
  return duration;
}
