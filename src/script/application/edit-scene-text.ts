import type { Script } from "../domain/script.js";
import { ScriptError } from "./ports/script-reader.js";
import { validateScriptDocument } from "./use-cases/check-script.js";

type SceneText = { narration: string; intent: string };

export function editSceneText(source: string, script: Script, sceneId: string, text: SceneText) {
  const index = script.scenes.findIndex((scene) => scene.id === sceneId);
  if (index < 0) throw new ScriptError("not-found", "The scene no longer exists.");

  const seen = { narration: 0, intent: 0 };
  // Match whole JSON strings so escaped quotes and field names inside text are ignored.
  const contents = source.replace(
    /("(?:[^"\\]|\\.)*")(?:([\t\n\r ]*:[\t\n\r ]*)("(?:[^"\\]|\\.)*"))?/gu,
    (token, key: string, separator?: string, value?: string) => {
      if (value === undefined) return token;
      const field: unknown = JSON.parse(key);
      if (field !== "intent" && field !== "narration") return token;
      if (seen[field]++ !== index || JSON.parse(value) === text[field]) return token;
      return `${key}${separator}${JSON.stringify(text[field])}`;
    },
  );

  if (seen.narration !== script.scenes.length || seen.intent !== script.scenes.length) {
    throw new ScriptError("check-failed", "The script contains duplicate text fields.");
  }
  return { contents, data: validateScriptDocument(JSON.parse(contents.replace(/^\uFEFF/u, ""))) };
}
