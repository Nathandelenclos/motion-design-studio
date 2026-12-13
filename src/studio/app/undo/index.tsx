import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { StudioClient } from "../client.js";
import { useUndoRequest } from "./use-undo-request.js";

const Undo = createContext<{
  request(): void;
  paletteButton: ReactNode;
  feedback: ReactNode;
} | null>(null);

export function UndoButton() {
  const undo = useContext(Undo);
  return (
    undo && (
      <button type="button" onClick={undo.request}>
        Undo last edit
      </button>
    )
  );
}

export function CommandPaletteButton() {
  return useContext(Undo)?.paletteButton;
}

export function UndoFeedback() {
  return useContext(Undo)?.feedback;
}

export function StudioUndoControls({
  client,
  onRestored,
  children,
}: {
  client: StudioClient;
  onRestored(path: string): void;
  children: ReactNode;
}) {
  const palette = useCommandPalette();
  const { close, open } = palette;
  const approvalDialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const { state, submit, dismiss } = useUndoRequest(client, onRestored);
  const challenge = state.kind === "confirm" ? state.challenge : undefined;

  const requestUndo = useCallback(() => {
    close();
    void submit();
  }, [close, submit]);

  useEffect(() => {
    if (challenge && approvalDialog.current && !approvalDialog.current.open) {
      approvalDialog.current.showModal();
      cancel.current?.focus();
    }
  }, [challenge]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.shiftKey ||
        event.altKey ||
        !(event.ctrlKey || event.metaKey) ||
        document.querySelector("dialog[open]")
      )
        return;
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        open();
      } else if (
        key === "z" &&
        !(
          event.target instanceof HTMLElement &&
          (event.target.isContentEditable ||
            event.target.closest("input, textarea, select"))
        )
      ) {
        event.preventDefault();
        void requestUndo();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, requestUndo]);

  const matches = "undo last edit".includes(palette.query.trim().toLowerCase());
  const paletteButton = (
    <button
      type="button"
      ref={palette.trigger}
      className="palette-trigger"
      aria-keyshortcuts="Control+K Meta+K"
      onClick={palette.open}
    >
      Ask the agent or run a command… <kbd>{navigator.platform.startsWith("Mac") ? "⌘K" : "Ctrl K"}</kbd>
    </button>
  );
  const failure = state.kind === "failure" ? state : undefined;
  const affected = failure?.edit;
  const feedback = (
    <>
      <div role="status" className="studio-undo-feedback">
        {state.kind === "status" ? state.message : ""}
      </div>
      {failure && (
        <div className="studio-undo-feedback">
          <p role="alert" className="field-error">
            {failure.message}
          </p>
          {affected && (
            <a
              href={`#video/${encodeURIComponent(affected.path.split("/")[1])}`}
              onClick={() => onRestored(affected.path)}
            >
              Review latest version
            </a>
          )}
        </div>
      )}
    </>
  );
  return (
    <Undo.Provider
      value={{ request: () => void requestUndo(), paletteButton, feedback }}
    >
      {children}
      <dialog
        ref={palette.dialog}
        aria-labelledby="command-palette-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            palette.close();
          }
        }}
        onClose={palette.restoreFocus}
      >
        <h2 id="command-palette-title">Command palette</h2>
        <label htmlFor="command-search">Search commands</label>
        <input
          id="command-search"
          ref={palette.search}
          type="search"
          value={palette.query}
          onChange={(event) => palette.setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && matches) void requestUndo();
          }}
        />
        {matches ? (
          <p>
            <button
              type="button"
              className="primary"
              aria-keyshortcuts="Control+Z Meta+Z"
              onClick={() => void requestUndo()}
            >
              Undo last edit
            </button>
          </p>
        ) : (
          <>
            <p role="status">No matching commands.</p>
            <button
              type="button"
              className="primary"
              onClick={() => {
                palette.clear();
              }}
            >
              Clear search
            </button>
          </>
        )}
        <button type="button" onClick={palette.close}>
          Close
        </button>
      </dialog>
      <dialog
        ref={approvalDialog}
        aria-labelledby="undo-title"
        aria-describedby="undo-effect"
        onClose={dismiss}
      >
        <h2 id="undo-title">Undo last edit</h2>
        <p id="undo-effect">{challenge?.approval.message}</p>
        <button
          type="button"
          ref={cancel}
          onClick={() => approvalDialog.current?.close()}
        >
          Cancel
        </button>{" "}
        <button
          type="button"
          className="primary"
          onClick={() => {
            approvalDialog.current?.close();
            if (challenge) void submit(challenge);
          }}
        >
          Confirm undo
        </button>
      </dialog>
    </Undo.Provider>
  );
}

function useCommandPalette() {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState("");
  const close = useCallback(() => dialog.current?.close(), []);
  const clear = useCallback(() => {
    setQuery("");
    search.current?.focus();
  }, []);
  const open = useCallback(() => {
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dialog.current?.showModal();
    clear();
  }, [clear]);
  function restoreFocus() {
    (opener.current?.isConnected ? opener.current : trigger.current)?.focus();
  }
  return {
    dialog,
    trigger,
    search,
    query,
    setQuery,
    close,
    clear,
    open,
    restoreFocus,
  };
}
