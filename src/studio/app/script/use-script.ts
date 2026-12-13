import { useEffect, useRef, useState } from "react";
import type { EditScene, ScriptSnapshot, StudioClient } from "../client.js";

export type Scene = ScriptSnapshot["scenes"][number];

type Draft = {
  scene: Scene;
  expectedRevision: string;
  narration?: string;
  intent?: string;
};

export function useScript(client: StudioClient, videoSlug: string, revision: number) {
  const [snapshot, setSnapshot] = useState<ScriptSnapshot>();
  const [error, setError] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [attempt, setAttempt] = useState(0);
  const reading = useRef<AbortController>(null);
  const refresh = () => setAttempt((value) => value + 1);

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

  const setDraft = (id: string, draft?: Draft) => {
    setDrafts((previous) => {
      const updated = { ...previous };
      if (draft) updated[id] = draft;
      else delete updated[id];
      return updated;
    });
  };

  const saved = (input: EditScene, nextRevision: string) => {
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
    setDraft(input.sceneId);
    refresh();
  };

  return { snapshot, drafts, error, refresh, setDraft, saved };
}

export type { Draft };
