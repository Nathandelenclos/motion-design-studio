import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  StudioApprovalRequired,
  StudioCommandFailure,
  type EditScene,
  type StudioClient,
} from "../client.js";
import { type Draft, type Scene, useScript } from "./use-script.js";
import "./script.css";

type SaveState =
  | { kind: "idle" | "saving" | "saved" }
  | { kind: "error"; message: string }
  | { kind: "confirm"; input: EditScene; confirmation: StudioApprovalRequired };

function SceneEditor({
  scene,
  current,
  missing,
  draft,
  setDraft,
  saved,
  version,
  videoSlug,
  client,
  refresh,
}: {
  scene: Scene;
  current: boolean;
  missing: boolean;
  draft?: Draft;
  setDraft(draft?: Draft): void;
  saved(input: EditScene, nextRevision: string): void;
  version: string;
  videoSlug: string;
  client: StudioClient;
  refresh(): void;
}) {
  const [status, setStatus] = useState<SaveState>({ kind: "idle" });
  const pending = status.kind === "confirm" ? status : undefined;
  const saving = status.kind === "saving";
  const dialog = useRef<HTMLDialogElement>(null);
  const save = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const latest = { narration: scene.narration, intent: scene.intent };
  const narration = draft?.narration ?? latest.narration;
  const intent = draft?.intent ?? latest.intent;
  const changed = narration !== latest.narration || intent !== latest.intent;
  const outdated = Boolean(changed && draft?.expectedRevision !== version);

  const update = (field: "narration" | "intent", text: string) => {
    const next = {
      ...(draft ?? { scene, expectedRevision: version }),
      [field]: text === latest[field] ? undefined : text,
    };
    setDraft(next.narration !== undefined || next.intent !== undefined ? next : undefined);
    setStatus({ kind: "idle" });
  };

  const submit = async (input: EditScene, approval?: string) => {
    setStatus({ kind: "saving" });
    try {
      const { revision } = await client.command("script-write", input, undefined, approval);
      saved(input, revision);
      setStatus({ kind: "saved" });
    } catch (failure) {
      if (failure instanceof StudioApprovalRequired && !approval) {
        setStatus({ kind: "confirm", input, confirmation: failure });
      } else {
        const message =
          failure instanceof StudioCommandFailure
            ? failure.message
            : "Could not save the script. Check the Studio connection and try again.";
        setStatus({ kind: "error", message });
        refresh();
      }
    }
  };

  useEffect(() => {
    if (!pending) return;
    dialog.current?.showModal();
    cancel.current?.focus();
  }, [pending]);

  const review = (event: FormEvent) => {
    event.preventDefault();
    if (draft && changed && !missing && !outdated && !saving) {
      void submit({
        videoSlug,
        sceneId: scene.id,
        expectedRevision: draft.expectedRevision,
        narration,
        intent,
      });
    }
  };

  return (
    <li className="script-scene" aria-current={current ? "true" : undefined}>
      <h3>{scene.id}</h3>
      {current && <span className="muted">Under playhead</span>}
      <div aria-live="polite">
        {scene.stale && !missing && <p className="script-stale">Voice-over stale</p>}
      </div>
      {missing && (
        <p role="alert">This scene was removed. Copy your draft before leaving this video.</p>
      )}
      <form className="script-form" onSubmit={review}>
        <label>
          Narration
          <textarea
            aria-label={`Narration for ${scene.id}`}
            value={narration}
            readOnly={saving}
            onChange={(event) => update("narration", event.target.value)}
          />
        </label>
        <label>
          Intent
          <textarea
            aria-label={`Intent for ${scene.id}`}
            value={intent}
            readOnly={saving}
            onChange={(event) => update("intent", event.target.value)}
          />
        </label>
        <button ref={save} type="submit" aria-disabled={!changed || missing || outdated || saving}>
          {saving ? "Saving…" : "Save scene"}
        </button>
        {outdated && !missing && (
          <details>
            <summary>Review the latest script</summary>
            <p>The script changed on disk. Your draft is still in the fields above.</p>
            <dl>
              <dt>Saved narration</dt>
              <dd>{latest.narration}</dd>
              <dt>Saved intent</dt>
              <dd>{latest.intent}</dd>
            </dl>
            <button
              type="button"
              onClick={() => {
                if (draft) setDraft({ ...draft, expectedRevision: version });
                setStatus({ kind: "idle" });
                save.current?.focus();
              }}
            >
              Keep draft against this revision
            </button>
          </details>
        )}
        {status.kind === "error" && (
          <p className="field-error" role="alert">
            {status.message}
          </p>
        )}
        {status.kind === "saved" && <p role="status">Script saved.</p>}
      </form>
      <dialog
        ref={dialog}
        aria-label="Replace script"
        onClose={() => {
          setStatus((previous) => (previous.kind === "confirm" ? { kind: "idle" } : previous));
          save.current?.focus();
        }}
      >
        <h2>Replace script?</h2>
        <p>{pending?.confirmation.message}</p>
        <div className="transport-row">
          <button ref={cancel} type="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => {
              if (!pending) return;
              dialog.current?.close();
              void submit(pending.input, pending.confirmation.approval);
            }}
          >
            Replace script
          </button>
        </div>
      </dialog>
    </li>
  );
}

export function ScriptPanel({
  client,
  videoSlug,
  revision,
  currentScene,
}: {
  client: StudioClient;
  videoSlug: string;
  revision: number;
  currentScene?: string;
}) {
  const { snapshot, drafts, error, refresh, setDraft, saved } = useScript(
    client,
    videoSlug,
    revision,
  );
  const liveIds = new Set(snapshot?.scenes.map(({ id }) => id));
  const removed = Object.values(drafts).filter(({ scene }) => !liveIds.has(scene.id));
  return (
    <section className="panel" aria-labelledby="script-title">
      <h2 id="script-title">Script</h2>
      {error && (
        <>
          <p role="alert">{error}</p>
          <button type="button" onClick={refresh}>
            Reload script
          </button>
        </>
      )}
      {snapshot ? (
        <ol className="script-scenes">
          {[...snapshot.scenes, ...removed.map(({ scene }) => scene)].map((scene) => (
            <SceneEditor
              key={scene.id}
              scene={scene}
              current={scene.id === currentScene && liveIds.has(scene.id)}
              missing={!liveIds.has(scene.id)}
              draft={Object.hasOwn(drafts, scene.id) ? drafts[scene.id] : undefined}
              setDraft={(draft) => setDraft(scene.id, draft)}
              saved={saved}
              version={snapshot.revision}
              videoSlug={videoSlug}
              client={client}
              refresh={refresh}
            />
          ))}
        </ol>
      ) : (
        !error && <p role="status">Loading script…</p>
      )}
    </section>
  );
}
