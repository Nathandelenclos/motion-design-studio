import { type FormEvent, memo, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import {
  type EditScene,
  StudioApprovalRequired,
  type StudioClient,
  StudioCommandFailure,
} from "../client.js";
import { UndoButton } from "../undo/index.js";
import {
  type ChangeDraft,
  type Draft,
  type Scene,
  type ScriptDrafts,
  useScript,
} from "./use-script.js";
import "./script.css";

type SaveState =
  | { kind: "idle" | "saving" | "saved" }
  | { kind: "error"; message: string }
  | { kind: "confirm"; input: EditScene; confirmation: StudioApprovalRequired; draft: Draft };

function SceneEditor({
  scene,
  current,
  missing,
  draft,
  setDraft,
  write,
  version,
  videoSlug,
  discard,
  refresh,
  active,
  title,
}: {
  scene: Scene;
  current: boolean;
  missing: boolean;
  draft?: Draft;
  setDraft(draft?: Draft): void;
  write(input: EditScene, draft: Draft, approval?: string): Promise<void>;
  version?: string;
  videoSlug: string;
  discard(): void;
  refresh(): void;
  active: boolean;
  title: RefObject<HTMLHeadingElement | null>;
}) {
  const [status, setStatus] = useState<SaveState>({ kind: "idle" });
  const pending = status.kind === "confirm" ? status : undefined;
  const saving = status.kind === "saving";
  const [disclosure, setDisclosure] = useState<{ current: boolean; open?: boolean }>({ current });
  const [editing, setEditing] = useState(false);
  if (disclosure.current !== current) setDisclosure({ current });
  const sceneRef = useCallback((element: HTMLLIElement | null) => {
    if (!element) return;
    return () => {
      if (element.contains(document.activeElement) && !title.current?.closest("[hidden]")) {
        title.current?.focus();
      }
    };
  }, [title]);
  const dialog = useRef<HTMLDialogElement>(null);
  const save = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const latest = { narration: scene.narration, intent: scene.intent };
  const narration = draft?.narration ?? latest.narration;
  const intent = draft?.intent ?? latest.intent;
  const changed = narration !== latest.narration || intent !== latest.intent;
  const outdated = Boolean(
    draft &&
      changed &&
      (draft.scene.narration !== scene.narration ||
        draft.scene.intent !== scene.intent ||
        draft.scene.targetDurationSeconds !== scene.targetDurationSeconds ||
        draft.scene.visualNotes !== scene.visualNotes),
  );
  const mustStayOpen = missing || outdated || Boolean(pending) || saving;
  const open = mustStayOpen || (active && editing) || (disclosure.open ?? current);

  const update = (field: "narration" | "intent", text: string) => {
    const next = {
      ...(draft ?? { scene }),
      [field]: text === latest[field] ? undefined : text,
    };
    setDraft(next.narration !== undefined || next.intent !== undefined ? next : undefined);
    setStatus({ kind: "idle" });
  };

  const submit = async (input: EditScene, submitted: Draft, approval?: string) => {
    setStatus({ kind: "saving" });
    try {
      await write(input, submitted, approval);
      setStatus({ kind: "saved" });
    } catch (failure) {
      if (failure instanceof StudioApprovalRequired && !approval) {
        setStatus({ kind: "confirm", input, confirmation: failure, draft: submitted });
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
    if (!active || !pending) return;
    dialog.current?.showModal();
    cancel.current?.focus();
  }, [active, pending]);

  const review = (event: FormEvent) => {
    event.preventDefault();
    if (draft && changed && !missing && !outdated && !saving && version) {
      void submit(
        {
          videoSlug,
          sceneId: scene.id,
          expectedRevision: version,
          narration,
          intent,
        },
        draft,
      );
    }
  };

  return (
    <li
      ref={sceneRef}
      className="script-scene"
      tabIndex={-1}
      aria-current={current ? "true" : undefined}
      onBlur={(event) => {
        if (!event.relatedTarget && !document.hasFocus()) return;
        if (!event.currentTarget.contains(event.relatedTarget)) setEditing(false);
      }}
    >
      <details open={open}>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: A details summary is a native keyboard-operable control. */}
        <summary
          onClick={(event) => {
            event.preventDefault();
            if (mustStayOpen) return;
            if (open && editing) {
              event.currentTarget.focus();
              setEditing(false);
            }
            setDisclosure({ current, open: !open });
          }}
        >
          <h3>{scene.id}</h3>
          {current && <span className="muted script-scene-status">Under playhead</span>}
        </summary>
        {missing && (
          <p role="alert">This scene was removed. Copy your draft before leaving this video.</p>
        )}
        {outdated && !missing && (
          <p role="alert">
            This scene changed on disk. Review the saved text before saving your draft.
          </p>
        )}
        <form
          className="script-form"
          onSubmit={review}
          onFocus={() => setEditing(true)}
        >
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
          <button
            ref={save}
            type="submit"
            aria-disabled={!changed || !version || missing || outdated || saving}
          >
            {saving ? "Saving…" : "Save scene"}
          </button>
          {outdated && !missing && (
            <details>
              <summary>Review the latest script</summary>
              <dl>
                <dt>Saved narration</dt>
                <dd>{latest.narration}</dd>
                <dt>Saved intent</dt>
                <dd>{latest.intent}</dd>
              </dl>
              <button
                type="button"
                onClick={() => {
                  if (draft) setDraft({ ...draft, scene });
                  setStatus({ kind: "idle" });
                  save.current?.focus();
                }}
              >
                Keep draft against this version
              </button>
            </details>
          )}
          {draft && (
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setStatus({ kind: "idle" });
                if (!missing) save.current?.focus();
                discard();
              }}
            >
              Discard draft
            </button>
          )}
          {status.kind === "error" && (
            <p className="field-error" role="alert">
              {status.message}
            </p>
          )}
          {status.kind === "saved" && (
            <>
              <p role="status">Script saved.</p>
              <UndoButton />
            </>
          )}
        </form>
      </details>
      <div aria-live="polite">
        {scene.stale && !missing && <span className="script-stale">Narration clip: Stale</span>}
      </div>
      {active && <dialog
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
              void submit(pending.input, pending.draft, pending.confirmation.approval);
            }}
          >
            Replace script
          </button>
        </div>
      </dialog>}
    </li>
  );
}

export const ScriptPanel = memo(function ScriptPanel({
  client,
  videoSlug,
  revision,
  currentScene,
  drafts,
  changeDraft,
  active,
}: {
  client: StudioClient;
  videoSlug: string;
  revision: number;
  currentScene?: string;
  drafts: ScriptDrafts;
  changeDraft: ChangeDraft;
  active: boolean;
}) {
  const { snapshot, error, refresh, write } = useScript(client, videoSlug, revision, changeDraft);
  const title = useRef<HTMLHeadingElement>(null);
  const liveIds = new Set(snapshot?.scenes.map(({ id }) => id));
  const removed = [...drafts.values()].filter(({ scene }) => !liveIds.has(scene.id));
  const scenes = [...(snapshot?.scenes ?? []), ...removed.map(({ scene }) => scene)];
  return (
    <section className="panel" aria-labelledby="script-title">
      <h2 id="script-title" ref={title} tabIndex={-1}>
        Script
      </h2>
      {error && (
        <>
          <p role="alert">{error}</p>
          <button type="button" onClick={refresh}>
            Reload script
          </button>
        </>
      )}
      {scenes.length > 0 ? (
        <ol className="script-scenes">
          {scenes.map((scene) => (
            <SceneEditor
              key={scene.id}
              scene={scene}
              current={scene.id === currentScene && liveIds.has(scene.id)}
              missing={Boolean(snapshot) && !liveIds.has(scene.id)}
              draft={drafts.get(scene.id)}
              setDraft={(draft) => changeDraft(videoSlug, scene.id, draft)}
              discard={() => {
                if (active && !liveIds.has(scene.id)) title.current?.focus();
                changeDraft(videoSlug, scene.id, undefined);
              }}
              write={write}
              version={snapshot?.revision}
              videoSlug={videoSlug}
              refresh={refresh}
              active={active}
              title={title}
            />
          ))}
        </ol>
      ) : (
        !error && <p role="status">Loading script…</p>
      )}
    </section>
  );
});

export type { ChangeDraft, ScriptDrafts } from "./use-script.js";
