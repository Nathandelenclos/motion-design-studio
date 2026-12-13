import { Component, type ReactNode, useEffect, useRef, useState } from "react";
import type { Appearance, Project, StudioClient } from "./client.js";
import { VideoWorkspace } from "./preview/video-workspace.js";
import { ProjectHome } from "./project-home.js";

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
        <h2 id="shortcut-title">Preview shortcuts</h2>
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

export function Studio({ client }: { client: StudioClient }) {
  const [selected, setSelected] = useState(currentVideo);
  const [revision, setRevision] = useState(0);
  const [project, setProject] = useState<Project>();
  const [failure, setFailure] = useState("");
  const [reconnecting, setReconnecting] = useState(false);

  useEffect(() => {
    const change = () => {
      if (location.hash !== "#main") setSelected(currentVideo());
    };
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void client.watch(
      controller.signal,
      () => {
        setRevision((value) => value + 1);
        setReconnecting(false);
      },
      () => setReconnecting(true),
    );
    return () => controller.abort();
  }, [client]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: File events and Retry trigger a fresh project read.
  useEffect(() => {
    const controller = new AbortController();
    void client.command("studio-project", {}, controller.signal).then(
      (project) => {
        if (controller.signal.aborted) return;
        setProject(project);
        setFailure("");
      },
      (failure: unknown) => {
        if (!controller.signal.aborted)
          setFailure(failure instanceof Error ? failure.message : "Could not read the project.");
      },
    );
    return () => controller.abort();
  }, [client, revision]);

  const video = project?.videos.find(({ id }) => id === selected);
  return (
    <>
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
        </div>
      </header>
      <main id="main" tabIndex={-1} className={video ? "video-page" : "project-page"}>
        {reconnecting && <p role="status">Reconnecting to project changes…</p>}
        {failure && (
          <section className="panel" aria-label="Project error">
            <p role="alert">{failure}</p>
            <button type="button" onClick={() => setRevision((value) => value + 1)}>
              Retry
            </button>
          </section>
        )}
        {project && video ? (
          <VideoWorkspace video={video} project={project} revision={revision} client={client} />
        ) : project ? (
          <ProjectHome project={project} />
        ) : (
          !failure && <p role="status">Loading project…</p>
        )}
      </main>
    </>
  );
}

export class StudioErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="project-page">
        <h1>Studio could not display this project</h1>
        <button type="button" onClick={() => location.reload()}>
          Reload Studio
        </button>
      </main>
    );
  }
}
