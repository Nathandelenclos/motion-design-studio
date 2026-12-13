import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { StudioApprovalRequired, type StudioClient } from "../client.js";

const Undo = createContext<{
  request(): void;
  paletteButton: ReactNode;
  feedback: ReactNode;
} | null>(null);
type UndoEdit = { id: number; path: string };
type UndoChallenge = { edit: UndoEdit; approval: StudioApprovalRequired };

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
  const palette = useRef<HTMLDialogElement>(null);
  const paletteTrigger = useRef<HTMLButtonElement>(null);
  const paletteOpener = useRef<HTMLElement | null>(null);
  const approvalDialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const running = useRef(false);
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState<{
    message: string;
    edit?: UndoEdit;
  }>();
  const [challenge, setChallenge] = useState<UndoChallenge>();

  const requestUndo = useCallback(
    async (confirmed?: UndoChallenge) => {
      if (running.current || approvalDialog.current?.open) return;
      running.current = true;
      palette.current?.close();
      setMessage("Checking the last Studio edit…");
      setFailure(undefined);
      let edit = confirmed?.edit;
      try {
        edit ??= (await client.command("studio-undo-state", {})) ?? undefined;
        if (!edit) {
          setMessage("No Studio edit to undo.");
          return;
        }
        const { path } = await client.command(
          "studio-undo",
          { id: edit.id },
          undefined,
          confirmed?.approval.approval,
        );
        setMessage(`Undid the last edit to ${path}.`);
        onRestored(path);
      } catch (error) {
        setMessage("");
        if (error instanceof StudioApprovalRequired && edit) {
          setChallenge({ edit, approval: error });
        } else {
          setFailure({
            message:
              error instanceof Error
                ? error.message
                : "Could not undo the Studio edit.",
            edit,
          });
        }
      } finally {
        running.current = false;
      }
    },
    [client, onRestored],
  );

  const openPalette = useCallback(() => {
    paletteOpener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setQuery("");
    palette.current?.showModal();
    search.current?.focus();
  }, []);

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
        openPalette();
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
  }, [openPalette, requestUndo]);

  const matches = "undo last edit".includes(query.trim().toLowerCase());
  const paletteButton = (
    <button
      type="button"
      ref={paletteTrigger}
      aria-keyshortcuts="Control+K Meta+K"
      onClick={openPalette}
    >
      Command palette
    </button>
  );
  const affected = failure?.edit;
  const feedback = (
    <>
      <div role="status" className="studio-undo-feedback">
        {message}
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
        ref={palette}
        aria-labelledby="command-palette-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            palette.current?.close();
          }
        }}
        onClose={() => {
          const opener = paletteOpener.current;
          (opener?.isConnected ? opener : paletteTrigger.current)?.focus();
        }}
      >
        <h2 id="command-palette-title">Command palette</h2>
        <label htmlFor="command-search">Search commands</label>
        <input
          id="command-search"
          ref={search}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && matches) void requestUndo();
          }}
        />
        {matches ? (
          <p>
            <button
              type="button"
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
              onClick={() => {
                setQuery("");
                search.current?.focus();
              }}
            >
              Clear search
            </button>
          </>
        )}
        <button type="button" onClick={() => palette.current?.close()}>
          Close
        </button>
      </dialog>
      <dialog
        ref={approvalDialog}
        aria-labelledby="undo-title"
        aria-describedby="undo-effect"
        onClose={() => setChallenge(undefined)}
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
          onClick={() => {
            approvalDialog.current?.close();
            if (challenge) void requestUndo(challenge);
          }}
        >
          Confirm undo
        </button>
      </dialog>
    </Undo.Provider>
  );
}
