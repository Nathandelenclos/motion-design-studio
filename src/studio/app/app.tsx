import { useCallback, useEffect, useRef, useState } from "react";
import type { Appearance, ConnectionState, Project, StudioClient, Video } from "./client.js";
import { StudioErrorBoundary } from "./error-boundary.js";
import { VideoWorkspace } from "./preview/index.js";
import type { ChangeDraft, ScriptDrafts } from "./script/index.js";
import { ProjectHome } from "./project-home/index.js";
import { CommandPaletteButton, StudioUndoControls, UndoFeedback } from "./undo/index.js";

function currentVideo() {
  const value = location.hash.match(/^#video\/(.+)$/)?.[1];
  try {
    return value && decodeURIComponent(value);
  } catch {
    return;
  }
}

function AppearanceMenu({ client }: { client: StudioClient }) {
  const [appearance, setAppearance] = useState<Appearance>("dark");
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void client.command("appearance", {}, controller.signal).then(
      ({ appearance }) => {
        if (!controller.signal.aborted) setAppearance(appearance);
      },
      () => {
        if (!controller.signal.aborted) setFailure("Could not load appearance.");
      },
    );
    return () => controller.abort();
  }, [client]);
  useEffect(() => {
    document.documentElement.dataset.appearance = appearance;
  }, [appearance]);

  return (
    <div className="appearance">
      <label htmlFor="appearance">Appearance</label>
      <select
        id="appearance"
        value={appearance}
        disabled={saving}
        onChange={(event) => {
          const value = event.target.value as Appearance;
          setSaving(true);
          setFailure("");
          void client
            .command("appearance", { appearance: value })
            .then(
              ({ appearance }) => {
                setAppearance(appearance);
              },
              () => setFailure("Could not save appearance. Try again."),
            )
            .finally(() => setSaving(false));
        }}
      >
        <option value="dark">Dark</option>
        <option value="light">Light</option>
        <option value="system">System</option>
      </select>
      {failure && (
        <small className="field-error" role="alert">
          {failure}
        </small>
      )}
    </div>
  );
}

function Shortcuts() {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button type="button" onClick={() => dialog.current?.showModal()}>
        Shortcuts
      </button>
      <dialog ref={dialog} aria-labelledby="shortcut-title">
        <h2 id="shortcut-title">Studio shortcuts</h2>
        <dl>
          <dt><kbd>Ctrl</kbd> / <kbd>Cmd</kbd> + <kbd>K</kbd></dt>
          <dd>Open the command palette</dd>
          <dt><kbd>Ctrl</kbd> / <kbd>Cmd</kbd> + <kbd>Z</kbd></dt>
          <dd>Undo the last Studio edit outside an editable field</dd>
        </dl>
        <p>Focus the preview transport to use these shortcuts.</p>
        <dl>
          <dt>
            <kbd>Space</kbd>
          </dt>
          <dd>Play or pause</dd>
          <dt>
            <kbd>←</kbd> / <kbd>→</kbd>
          </dt>
          <dd>Step one frame</dd>
          <dt>
            <kbd>J</kbd> / <kbd>K</kbd> / <kbd>L</kbd>
          </dt>
          <dd>Shuttle backward, pause, or shuttle forward</dd>
        </dl>
        <form method="dialog">
          <button type="submit">Close</button>
        </form>
      </dialog>
    </>
  );
}

const noDrafts: ScriptDrafts = new Map();

export function Studio({ client }: { client: StudioClient }) {
  const [selected, setSelected] = useState(currentVideo);
  const [revision, setRevision] = useState(0);
  const [commentsRevision, setCommentsRevision] = useState(0);
  const [{ project, openVideos }, setProject] = useState<{ project?: Project; openVideos: Video[] }>({
    openVideos: [],
  });
  const [draftsByVideo, setDraftsByVideo] = useState<ReadonlyMap<string, ScriptDrafts>>(new Map());
  const changeDraft = useCallback<ChangeDraft>((videoSlug, sceneId, draft, previous) => {
    setDraftsByVideo((state) => {
      const current = state.get(videoSlug);
      if (previous && current?.get(sceneId) !== previous) return state;
      const drafts = new Map(current);
      if (draft) drafts.set(sceneId, draft);
      else drafts.delete(sceneId);
      const next = new Map(state);
      if (drafts.size) next.set(videoSlug, drafts);
      else next.delete(videoSlug);
      return next;
    });
  }, []);
  const [failure, setFailure] = useState("");
  const [connection, setConnection] = useState<ConnectionState>("connected");

  const refreshDocument = useCallback((path: string) => {
    if (path.endsWith("/comments.json")) setCommentsRevision((value) => value + 1);
    else setRevision((value) => value + 1);
  }, []);

  useEffect(() => {
    const change = (event: HashChangeEvent) => {
      if (location.hash === "#main") {
        history.replaceState(history.state, "", new URL(event.oldURL).hash || location.pathname);
        return;
      }
      setSelected(currentVideo());
    };
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void client.watch(
      controller.signal,
      (event) => {
        if (event === "comments") setCommentsRevision((value) => value + 1);
        else setRevision((value) => value + 1);
      },
      setConnection,
    );
    return () => controller.abort();
  }, [client]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: File events and Retry trigger a fresh project read.
  useEffect(() => {
    const controller = new AbortController();
    void client.command("studio-project", {}, controller.signal).then(
      (project) => {
        if (controller.signal.aborted) return;
        setProject(({ openVideos }) => {
          const ids = new Set(project.videos.map(({ id }) => id));
          return {
            project,
            openVideos: [
              ...project.videos,
              ...openVideos.filter(({ id }) => !ids.has(id)),
            ],
          };
        });
        setFailure("");
      },
      (failure: unknown) => {
        if (!controller.signal.aborted)
          setFailure(failure instanceof Error ? failure.message : "Could not read the project.");
      },
    );
    return () => controller.abort();
  }, [client, revision]);

  const video = openVideos.find(({ id }) => id === selected);
  return (
    <StudioUndoControls client={client} onRestored={refreshDocument}>
      <a className="skip" href="#main">
        Skip to main content
      </a>
      <header id="project" className="project-bar">
        <nav aria-label="Project">
          <a href="#project" aria-current={selected ? undefined : "page"}>
            Project Home
          </a>
        </nav>
        <div className="bar-controls">
          <AppearanceMenu client={client} />
          <Shortcuts />
          <CommandPaletteButton />
        </div>
      </header>
      <UndoFeedback />
      <main id="main" tabIndex={-1} className={video ? "video-page" : "project-page"}>
        {connection === "reconnecting" && <p role="status">Reconnecting to project changes…</p>}
        {connection === "expired" && (
          <p role="alert">Studio session expired. Run pnpm dev again to reopen it.</p>
        )}
        {connection === "disconnected" && (
          <p role="alert">Live updates disconnected. Reload Studio to reconnect.</p>
        )}
        {failure && (
          <section className="panel" aria-label="Project error">
            <p role="alert">{failure}</p>
            <button type="button" onClick={() => setRevision((value) => value + 1)}>
              Retry
            </button>
          </section>
        )}
        {project && video ? (
          <StudioErrorBoundary
            key={video.id}
            fallback={
              <p role="alert">
                Could not display this video. <a href="#project">Return to Project Home</a>.
              </p>
            }
          >
            <VideoWorkspace
              video={video}
              project={project}
              revision={revision}
              commentsRevision={commentsRevision}
              client={client}
              drafts={draftsByVideo.get(video.id) ?? noDrafts}
              changeDraft={changeDraft}
            />
          </StudioErrorBoundary>
        ) : project ? (
          <ProjectHome project={project} />
        ) : (
          !failure && <p role="status">Loading project…</p>
        )}
      </main>
    </StudioUndoControls>
  );
}
