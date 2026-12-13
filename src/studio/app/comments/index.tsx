import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  type AddComment,
  type Comments,
  StudioApprovalRequired,
  type StudioClient,
} from "../client.js";
import { UndoButton } from "../undo/index.js";

export function CommentHistory({
  comments,
  seek,
  canSeek,
}: {
  comments: Comments["comments"];
  seek(frame: number): void;
  canSeek: boolean;
}) {
  if (!comments.length) {
    return (
      <p className="muted">
        No comments yet. Add a comment to review the current frame.
      </p>
    );
  }
  return (
    <ul className="comment-history" aria-label="Comment history">
      {comments.map((comment) => (
        <li key={comment.id}>
          <button
            type="button"
            disabled={!canSeek}
            aria-describedby={`comment-${comment.id}`}
            onClick={() => seek(comment.startFrame)}
          >
            {comment.startFrame === comment.endFrame
              ? `Frame ${comment.startFrame}`
              : `Frames ${comment.startFrame}–${comment.endFrame}`}
          </button>{" "}
          <span className="muted">
            {comment.status === "resolved" ? "Resolved" : "Open"}
          </span>
          <p id={`comment-${comment.id}`}>{comment.text}</p>
          {comment.status === "resolved" && <p>Note: {comment.note}</p>}
        </li>
      ))}
    </ul>
  );
}

export function useCommentHistory(
  client: StudioClient,
  videoSlug: string,
  revision: number,
) {
  const [{ snapshot, error }, setHistory] = useState<{
    snapshot?: Comments;
    error?: string;
  }>({});
  const [retry, setRetry] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: File events and Retry both refresh the history.
  useEffect(() => {
    const controller = new AbortController();
    void client.command("comments", { videoSlug }, controller.signal).then(
      (history) => {
        if (controller.signal.aborted) return;
        setHistory({ snapshot: history });
      },
      (failure: unknown) => {
        if (!controller.signal.aborted)
          setHistory(({ snapshot }) => ({
            snapshot,
            error:
              failure instanceof Error
                ? failure.message
                : "Could not read comments.",
          }));
      },
    );
    return () => controller.abort();
  }, [client, videoSlug, revision, retry]);

  return { snapshot, error, refresh: () => setRetry((attempt) => attempt + 1) };
}

function useCommentSave(
  client: StudioClient,
  refresh: () => void,
  onSaved: () => void,
) {
  const [saveState, setSaveState] = useState<{
    saving?: boolean;
    saved?: boolean;
    error?: string;
  }>({});
  const [pending, setPending] = useState<{
    input: AddComment;
    challenge: StudioApprovalRequired;
  }>();

  async function submit(input: AddComment, approval?: string) {
    setSaveState({ saving: true });
    try {
      await client.command("comments-add", input, undefined, approval);
      setSaveState({ saved: true });
      onSaved();
      refresh();
    } catch (failure) {
      if (failure instanceof StudioApprovalRequired) {
        setSaveState({});
        setPending({ input, challenge: failure });
      } else {
        setSaveState({
          error:
            failure instanceof Error
              ? failure.message
              : "Could not save the comment.",
        });
        refresh();
      }
    }
  }

  return {
    ...saveState,
    pending,
    submit,
    dismiss: () => setPending(undefined),
    reset: () => setSaveState({}),
  };
}

export function CommentsPanel({
  client,
  videoSlug,
  history,
  frame,
  duration,
  seek,
  canSeek,
  active,
}: {
  client: StudioClient;
  videoSlug: string;
  history: ReturnType<typeof useCommentHistory>;
  frame: number;
  duration: number;
  seek(frame: number): void;
  canSeek: boolean;
  active: boolean;
}) {
  const {
    snapshot,
    error: loadError,
    refresh,
  } = history;
  const [fieldError, setFieldError] = useState<"text" | "range">();
  const [pin, setPin] = useState<number>();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const save = useRef<HTMLButtonElement>(null);
  const {
    saving,
    saved,
    error: saveError,
    pending,
    submit,
    dismiss,
    reset,
  } = useCommentSave(client, refresh, () => {
    setPin(undefined);
    add.current?.focus();
  });

  useEffect(() => {
    if (active && pending && dialog.current && !dialog.current.open) {
      dialog.current.showModal();
      cancel.current?.focus();
    }
  }, [active, pending]);

  function saveComment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!snapshot || loadError || saving) return;
    const data = new FormData(event.currentTarget);
    const startFrame = Number(data.get("startFrame"));
    const endFrame = Number(data.get("endFrame"));
    const text = String(data.get("text")).trim();
    setFieldError(!text ? "text" : endFrame < startFrame ? "range" : undefined);
    if (!text || endFrame < startFrame) return;
    void submit({
      videoSlug,
      startFrame,
      endFrame,
      text,
      expectedRevision: snapshot.revision,
    });
  }

  function closeApproval() {
    dismiss();
    save.current?.focus();
  }

  return (
    <section className="panel comments" aria-labelledby="comments-title">
      <h2 id="comments-title" tabIndex={-1}>Comments</h2>
      <button
        ref={add}
        type="button"
        aria-expanded={pin !== undefined}
        disabled={!snapshot || !!loadError}
        onClick={() => {
          if (saving) return;
          setPin(pin === undefined ? frame : undefined);
          setFieldError(undefined);
          reset();
        }}
      >
        Add comment
      </button>
      {pin !== undefined && (
        <form
          className="comment-form"
          onSubmit={saveComment}
          onChange={() => setFieldError(undefined)}
        >
          <label>
            Comment
            <textarea
              name="text"
              required
              maxLength={600}
              rows={3}
              aria-invalid={fieldError === "text"}
              aria-describedby={
                fieldError === "text" ? "comment-text-error" : undefined
              }
            />
          </label>
          {fieldError === "text" && (
            <p id="comment-text-error" className="field-error" role="alert">
              Enter a comment.
            </p>
          )}
          <label>
            Start frame
            <input
              name="startFrame"
              type="number"
              min={0}
              max={duration - 1}
              defaultValue={pin}
              required
            />
          </label>
          <label>
            End frame
            <input
              name="endFrame"
              type="number"
              min={0}
              max={duration - 1}
              defaultValue={pin}
              required
              aria-invalid={fieldError === "range"}
              aria-describedby={
                fieldError === "range" ? "comment-range-error" : undefined
              }
            />
          </label>
          {fieldError === "range" && (
            <p id="comment-range-error" className="field-error" role="alert">
              End frame must be at or after start frame.
            </p>
          )}
          <button
            ref={save}
            type="submit"
            aria-disabled={saving || !!loadError}
          >
            Save comment
          </button>
        </form>
      )}
      <p className="muted" role="status">
        {saving ? "Saving comment…" : saved ? "Comment saved." : ""}
      </p>
      {saved && <UndoButton />}
      {saveError && (
        <p className="field-error" role="alert">
          {saveError}
        </p>
      )}
      {loadError ? (
        <>
          <p className="field-error" role="alert">
            {loadError}
          </p>
          <button type="button" onClick={() => refresh()}>
            Retry comments
          </button>
        </>
      ) : (
        !snapshot && <p role="status">Loading comments…</p>
      )}
      {snapshot && (
        <CommentHistory
          comments={snapshot.comments}
          seek={seek}
          canSeek={canSeek}
        />
      )}
      {active && <dialog
        ref={dialog}
        aria-labelledby="comment-approval-title"
        onClose={closeApproval}
      >
        <h2 id="comment-approval-title">Save comment</h2>
        <p>{pending?.challenge.message}</p>
        <div className="transport-row">
          <button
            ref={cancel}
            type="button"
            onClick={() => dialog.current?.close()}
          >
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => {
              if (!pending) return;
              dialog.current?.close();
              void submit(pending.input, pending.challenge.approval);
            }}
          >
            Confirm save
          </button>
        </div>
      </dialog>}
    </section>
  );
}
