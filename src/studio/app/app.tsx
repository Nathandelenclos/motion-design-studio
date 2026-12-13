import { useCallback, useEffect, useRef, useState } from "react";
import type { Appearance, ConnectionState, Project, StudioClient, Video } from "./client.js";
import { StudioErrorBoundary } from "./error-boundary.js";
import { type InspectorHandle, VideoWorkspace } from "./preview/index.js";
import type { ChangeDraft, ScriptDrafts } from "./script/index.js";
import { ProjectHome, ProjectHomeScreen } from "./project-home/index.js";
import {
  BudgetGauge,
  PrimaryAction,
  readRoute,
  shellAction,
  ShellEmptyState,
  StudioRail,
  useStudioShell,
} from "./shell/index.js";
import {
  connectionLabels,
  connectionNotice,
  type Notify,
  ToastStack,
  useToasts,
} from "./shell/feedback.js";
import { CommandPaletteButton, StudioUndoControls } from "./undo/index.js";

function AppearanceMenu({ client, notify }: { client: StudioClient; notify: Notify }) {
  const [appearance, setAppearance] = useState<Appearance>("dark");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void client.command("appearance", {}, controller.signal).then(
      ({ appearance }) => {
        if (controller.signal.aborted) return;
        setAppearance(appearance);
        notify("appearance");
      },
      () => {
        if (!controller.signal.aborted) notify("appearance", { role: "alert", message: "Could not load appearance." });
      },
    );
    return () => controller.abort();
  }, [client, notify]);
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
          void client
            .command("appearance", { appearance: value })
            .then(
              ({ appearance }) => {
                setAppearance(appearance);
                notify("appearance");
              },
              () => notify("appearance", { role: "alert", message: "Could not save appearance. Try again." }),
            )
            .finally(() => setSaving(false));
        }}
      >
        <option value="dark">Dark</option>
        <option value="light">Light</option>
        <option value="system">System</option>
      </select>
    </div>
  );
}

function Shortcuts() {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={trigger} type="button" onClick={() => dialog.current?.showModal()}>
        Shortcuts
      </button>
      <dialog ref={dialog} aria-labelledby="shortcut-title" onClose={() => trigger.current?.focus()}>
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
          <button className="primary" type="submit">Close</button>
        </form>
      </dialog>
    </>
  );
}

const noDrafts: ScriptDrafts = new Map();

export function Studio({ client }: { client: StudioClient }) {
  const [route, setRoute] = useState(() => readRoute(location.hash));
  const { screen, videoId } = route;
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
  const { notices, notify } = useToasts();
  const hasLoadedProject = useRef(false);
  const [projectReadFailed, setProjectReadFailed] = useState(false);
  const retry = useCallback(() => setRevision((value) => value + 1), []);
  const [connection, setConnection] = useState<ConnectionState>("connected");
  const lastConnection = useRef<ConnectionState>("connected");
  const video = openVideos.find(({ id }) => id === videoId);
  const inspector = useRef<InspectorHandle>(null);
  const firstVideo = project?.videos[0];
  const { budget, nextStep, lastVideo, agentStatus, setAgentStatus, refreshShell } = useStudioShell(
    client, video ? route : undefined, project, commentsRevision,
  );

  const refreshDocument = useCallback((path: string) => {
    if (path.endsWith("/comments.json")) setCommentsRevision((value) => value + 1);
    else {
      setRevision((value) => value + 1);
      refreshShell();
    }
  }, [refreshShell]);

  useEffect(() => {
    const change = () => setRoute(readRoute(location.hash));
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let initialChange = true;
    void client.watch(
      controller.signal,
      (event) => {
        if (event === "comments") setCommentsRevision((value) => value + 1);
        else {
          setRevision((value) => value + 1);
          if (!initialChange) refreshShell();
        }
        initialChange = false;
      },
      (state) => {
        if (controller.signal.aborted) return;
        if (state === "reconnecting") initialChange = false;
        const notice = connectionNotice(lastConnection.current, state);
        if (!notice) return;
        lastConnection.current = state;
        setConnection(state);
        notify("connection", notice);
      },
    );
    return () => controller.abort();
  }, [client, refreshShell, notify]);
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
        hasLoadedProject.current = true;
        setProjectReadFailed(false);
        notify("project");
      },
      (failure: unknown) => {
        if (controller.signal.aborted) return;
        setProjectReadFailed(true);
        notify("project", {
          role: "alert",
          message: failure instanceof Error ? failure.message : "Could not read the project.",
          action: hasLoadedProject.current ? <button type="button" onClick={retry}>Retry</button> : undefined,
        });
      },
    );
    return () => controller.abort();
  }, [client, revision, notify, retry]);

  const action = project && shellAction(screen, video?.id, lastVideo, firstVideo, nextStep);

  return (
    <StudioUndoControls client={client} onRestored={refreshDocument} notify={notify}>
      {/* biome-ignore lint/a11y/useValidAnchor: This skip link navigates within the current route. */}
      <a className="skip" href="#main" onClick={(event) => {
        event.preventDefault();
        const main = document.getElementById("main");
        main?.focus({ preventScroll: true });
        main?.scrollIntoView();
      }}>
        Skip to main content
      </a>
      <StudioRail screen={screen} lastVideo={lastVideo?.id} />
      <header id="project" className="project-bar">
        <nav aria-label="Breadcrumb">
          {project && <><a href="#project">{project.name}</a> <span aria-hidden="true">/</span> </>}
          {video ? <h1 aria-current="page">{video.title}</h1> : <span aria-current="page">{screen}</span>}
        </nav>
        <CommandPaletteButton />
        <span className="agent-pill" role="status" aria-label="Agent">
          {video ? agentStatus?.videoId === video.id ? agentStatus.label : "Connecting…" :
            firstVideo ? "Agent available in Video" : "No video selected"}
        </span>
        <BudgetGauge budget={budget} />
        <span className="connection-pill" data-state={connection}>Connection: {connectionLabels[connection]}</span>
        {projectReadFailed && !project ? <button className="primary" type="button" onClick={retry}>Retry</button> :
          action && <PrimaryAction action={action} onFocus={(target) => inspector.current?.focus(target)} />}
        <details className="studio-options">
          <summary id="studio-options-trigger">Studio options</summary>
          <div className="bar-controls">
            <AppearanceMenu client={client} notify={notify} />
            <Shortcuts />
          </div>
        </details>
      </header>
      <main id="main" tabIndex={-1} className={video ? "video-page" : "project-page"}>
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
              inspectorRef={inspector}
              onAgentStatus={setAgentStatus}
              onAgentFinished={refreshShell}
            />
          </StudioErrorBoundary>
        ) : project ? (
          screen === "Render" || screen === "Settings" ? (
            <ShellEmptyState screen={screen} />
          ) : screen === "Video" ? (
            <ProjectHome project={project} chooser />
          ) : (
            <StudioErrorBoundary fallback={<p role="alert">Could not display Project Home.</p>}>
              <ProjectHomeScreen project={project} client={client} commentsRevision={commentsRevision} />
            </StudioErrorBoundary>
          )
        ) : (
          !projectReadFailed && <p role="status">Loading project…</p>
        )}
      </main>
      <ToastStack notices={notices} dismiss={notify} />
    </StudioUndoControls>
  );
}
