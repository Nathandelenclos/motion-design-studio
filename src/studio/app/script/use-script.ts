import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EditScene, ScriptSnapshot, StudioClient } from "../client.js";

export type Scene = ScriptSnapshot["scenes"][number];

export type Draft = {
  scene: Scene;
  narration?: string;
  intent?: string;
};

export type ScriptDrafts = ReadonlyMap<string, Draft>;
export type ChangeDraft = (
  videoSlug: string,
  sceneId: string,
  draft: Draft | undefined,
  previous?: Draft,
) => void;

export function useScript(
  client: StudioClient,
  videoSlug: string,
  revision: number,
  changeDraft: ChangeDraft,
) {
  const [snapshot, setSnapshot] = useState<ScriptSnapshot>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const reading = useRef<AbortController>(null);
  const refresh = useCallback(() => setAttempt((value) => value + 1), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: File revisions and manual refresh reload the script.
  useEffect(() => {
    const controller = new AbortController();
    reading.current = controller;
    void client.command("studio-script", { videoSlug }, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        setSnapshot(result);
        setError("");
      },
      () => {
        if (!controller.signal.aborted) {
          setError("Could not read the saved script. Check script.json and reload.");
        }
      },
    );
    return () => controller.abort();
  }, [client, videoSlug, revision, attempt]);

  const write = useCallback(async (input: EditScene, draft: Draft, approval?: string) => {
    const { revision: nextRevision } = await client.command(
      "script-write",
      input,
      undefined,
      approval,
    );
    reading.current?.abort();
    setSnapshot((previous) =>
      previous?.revision === input.expectedRevision
        ? {
            revision: nextRevision,
            scenes: previous.scenes.map((scene) =>
              scene.id === input.sceneId
                ? { ...scene, narration: input.narration, intent: input.intent }
                : scene,
            ),
          }
        : previous,
    );
    changeDraft(videoSlug, input.sceneId, undefined, draft);
    refresh();
  }, [client, videoSlug, changeDraft, refresh]);

  return useMemo(() => ({ snapshot, error, refresh, write }), [snapshot, error, refresh, write]);
}
