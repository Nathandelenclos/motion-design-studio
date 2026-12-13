import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  type PlaybackRate,
  previewMessage,
  receiveMessage,
  type StudioMessage,
  loadPreviewMessage,
} from "../../protocol.js";
import { AgentPanel, type AgentStatus } from "../agent/index.js";
import type { Preview, Project, StudioClient, Video } from "../client.js";
import { CommentsPanel, useCommentHistory } from "../comments/index.js";
import { StudioErrorBoundary } from "../error-boundary.js";
import { VideoErrors } from "../project-home/index.js";
import { type ChangeDraft, ScriptPanel, type ScriptDrafts } from "../script/index.js";
import { Timeline } from "../timeline/index.js";
import { Inspector, type InspectorHandle } from "./inspector.js";
import { clampFrame, frameAtTime, shortcutAction } from "./transport.js";

function SeekField({
  label,
  value,
  disabled,
  seek,
}: {
  label: string;
  value: string;
  disabled: boolean;
  seek(draft: string): boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const id = label.toLowerCase();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (draft === null) return;
    if (seek(draft)) {
      setInvalid(false);
      setDraft(null);
    } else {
      setInvalid(true);
    }
  };
  return (
    <form className="seek-field" onSubmit={submit}>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        value={draft ?? value}
        inputMode={label === "Time" ? "decimal" : "numeric"}
        size={6}
        disabled={disabled}
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-error` : undefined}
        onChange={(event) => {
          setDraft(event.target.value);
          setInvalid(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setDraft(null);
            setInvalid(false);
          }
        }}
      />
      {invalid && (
        <span id={`${id}-error`} className="field-error" role="alert">
          {label === "Time" ? "Enter seconds." : "Enter a whole frame number."}
        </span>
      )}
    </form>
  );
}

type LoadedPreview = { data: Preview; generation: number };
type Playback = {
  generation: number;
  ready: boolean;
  playing: boolean;
  failed: boolean;
  musicDucking?: number;
};

const noWaveforms = {};

function PreviewArea({
  video,
  client,
  revision,
  commentsRevision,
  drafts,
  changeDraft,
  agent,
  inspectorRef,
}: {
  video: Video;
  client: StudioClient;
  revision: number;
  commentsRevision: number;
  drafts: ScriptDrafts;
  changeDraft: ChangeDraft;
  agent: ReactNode;
  inspectorRef?: Ref<InspectorHandle>;
}) {
  const [{ loaded, loading, error }, setRequest] = useState<{
    loaded?: LoadedPreview;
    loading: boolean;
    error?: string;
  }>({ loading: true });
  const [retry, setRetry] = useState(0);
  const [frame, setFrame] = useState(0);
  const [playback, setPlayback] = useState<Playback>();
  const [waveforms, setWaveforms] = useState<{
    generation: number;
    peaks: Partial<Record<number, readonly number[] | null>>;
  }>();
  const currentFrame = useRef(0);
  const iframe = useRef<HTMLIFrameElement>(null);
  const generation = useRef(0);
  const videoId = video.id;
  const history = useCommentHistory(client, videoId, revision + commentsRevision);

  // biome-ignore lint/correctness/useExhaustiveDependencies: File revisions and Retry reload the preview.
  useEffect(() => {
    const controller = new AbortController();
    setRequest(({ loaded }) => ({ loaded, loading: true }));
    void client.command("studio-preview", { video: videoId }, controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setRequest({ loaded: { data, generation: ++generation.current }, loading: false });
      },
      (failure: unknown) => {
        if (controller.signal.aborted) return;
        setRequest(({ loaded }) => ({
          loaded,
          loading: false,
          error: failure instanceof Error ? failure.message : "The preview is unavailable.",
        }));
      },
    );
    return () => controller.abort();
  }, [client, videoId, revision, retry]);

  useLayoutEffect(() => {
    if (!loaded) return;
    const { data, generation } = loaded;
    const target = new URL(data.url).origin;
    const duration = data.video.durationInFrames;
    const timeout = setTimeout(() => {
      setPlayback((state) =>
        state?.generation === generation && state.ready
          ? state
          : { generation, ready: false, playing: false, failed: true },
      );
    }, 10_000);
    const receive = (event: MessageEvent) => {
      const source = iframe.current?.contentWindow ?? null;
      const message = receiveMessage(event, source, target, previewMessage);
      if (!message) return;
      switch (message.type) {
        case "ready": {
          const start = clampFrame(currentFrame.current, duration);
          currentFrame.current = start;
          setFrame(start);
          source?.postMessage(loadPreviewMessage(data, start), target);
          break;
        }
        case "loaded":
          clearTimeout(timeout);
          setPlayback({
            generation,
            ready: true,
            playing: false,
            failed: false,
            musicDucking: message.musicDucking,
          });
          break;
        case "frame": {
          const next = clampFrame(message.frame, duration);
          currentFrame.current = next;
          setFrame(next);
          break;
        }
        case "playing":
          setPlayback((state) =>
            state?.generation === generation ? { ...state, playing: message.playing } : state,
          );
          break;
        case "waveform":
          if (message.clip >= data.audio.length) break;
          setWaveforms((previous) => ({
            generation,
            peaks: {
              ...(previous?.generation === generation ? previous.peaks : noWaveforms),
              [message.clip]: message.peaks,
            },
          }));
          break;
        case "error":
          clearTimeout(timeout);
          setPlayback({
            generation,
            ready: false,
            playing: false,
            failed: true,
          });
          break;
      }
    };
    window.addEventListener("message", receive);
    return () => {
      clearTimeout(timeout);
      window.removeEventListener("message", receive);
    };
  }, [loaded]);

  const status = playback?.generation === loaded?.generation ? playback : undefined;
  const ready = Boolean(status?.ready && !loading && !error);
  const playing = Boolean(status?.playing);
  const duration = loaded?.data.video.durationInFrames ?? video.durationInFrames;
  const fps = loaded?.data.video.fps ?? video.fps;

  const send = (message: StudioMessage) => {
    if (ready && loaded)
      iframe.current?.contentWindow?.postMessage(message, new URL(loaded.data.url).origin);
  };
  const seek = (next: number) => {
    if (!Number.isSafeInteger(next)) return false;
    const valid = clampFrame(next, duration);
    currentFrame.current = valid;
    setFrame(valid);
    send({ type: "seek", frame: valid });
    return true;
  };
  const toggle = () => send({ type: playing ? "pause" : "play" });
  const shuttle = (rate: PlaybackRate) => send({ type: "rate", rate });
  const keyboard = (event: KeyboardEvent<HTMLElement>) => {
    if (!ready || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const action = shortcutAction(event.key, (event.target as HTMLElement).tagName);
    if (!action) return;
    event.preventDefault();
    switch (action) {
      case "toggle":
        toggle();
        break;
      case "previous":
        seek(currentFrame.current - 1);
        break;
      case "next":
        seek(currentFrame.current + 1);
        break;
      case "backward":
        shuttle(-2);
        break;
      case "pause":
        send({ type: "pause" });
        break;
      case "forward":
        shuttle(2);
        break;
    }
  };
  const failed = error || (status?.failed ? "This video could not be previewed." : "");
  const preview = (
    <section className="panel preview" aria-labelledby="preview-title">
      <div className="section-heading">
        <h2 id="preview-title" tabIndex={-1}>Preview</h2>
        <span className="muted">
          {video.format.width} × {video.format.height} · {video.fps} fps
        </span>
      </div>
      <div className="stage">
        {loaded && !failed && (
          <iframe
            key={loaded.generation}
            ref={iframe}
            src={loaded.data.url}
            title="Video preview"
            sandbox="allow-scripts allow-same-origin"
            allow="autoplay"
            referrerPolicy="no-referrer"
          />
        )}
        {failed && (
          <div className="stage-message">
            <p role="alert">{failed}</p>
            <button type="button" onClick={() => setRetry((attempt) => attempt + 1)}>
              Retry preview
            </button>
          </div>
        )}
      </div>
      <section
        className="transport"
        aria-label="Preview transport"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: This region provides scoped playback shortcuts.
        tabIndex={0}
        onKeyDown={keyboard}
      >
        <div className="transport-row">
          <div className="transport-row">
            <button type="button" onClick={() => seek(currentFrame.current - 1)} disabled={!ready}>
              Previous frame
            </button>
            <button type="button" onClick={toggle} disabled={!ready}>
              {playing ? "Pause" : "Play"}
            </button>
            <button type="button" onClick={() => seek(currentFrame.current + 1)} disabled={!ready}>
              Next frame
            </button>
          </div>
          <div className="transport-row">
            <SeekField
              label="Frame"
              value={String(frame)}
              disabled={!ready}
              seek={(draft) => /^-?\d+$/.test(draft.trim()) && seek(Number(draft))}
            />
            <SeekField
              label="Time"
              value={(frame / fps).toFixed(2)}
              disabled={!ready}
              seek={(draft) => {
                const next = frameAtTime(draft, fps, duration);
                return next !== undefined && seek(next);
              }}
            />
          </div>
        </div>
        <label className="scrubber">
          Scrub
          <input
            type="range"
            min={0}
            max={duration - 1}
            step={1}
            value={clampFrame(frame, duration)}
            aria-valuetext={`Frame ${frame}`}
            disabled={!ready}
            onChange={(event) => seek(Number(event.target.value))}
          />
        </label>
        <div className="shuttle">
          <button type="button" onClick={() => shuttle(-2)} disabled={!ready}>
            Shuttle backward
          </button>
          <button type="button" onClick={() => shuttle(2)} disabled={!ready}>
            Shuttle forward
          </button>
        </div>
        <p className="preview-status muted" role="status">
          {failed
            ? "Preview unavailable."
            : ready
              ? playing
                ? "Playing"
                : "Paused"
              : loaded
                ? "Reloading preview…"
                : "Loading preview…"}
        </p>
      </section>
    </section>
  );
  const currentScene = loaded?.data.scenes.find(
    ({ from, duration }) => frame >= from && frame < from + duration,
  )?.id;
  return (
    <>
      {preview}
      {loaded ? (
        <Timeline
          preview={loaded.data}
          frame={frame}
          ready={ready}
          playing={playing}
          seek={seek}
          comments={history.snapshot?.comments}
          commentsError={history.error}
          status={failed ? "Timeline data may be out of date." : loading ? "Updating timeline…" : undefined}
          waveforms={waveforms && waveforms.generation === loaded.generation ? waveforms.peaks : noWaveforms}
          musicDucking={status?.musicDucking ?? 0}
        />
      ) : (
        <section className="timeline" aria-labelledby="timeline-title">
          <h2 id="timeline-title">Timeline</h2>
          <p className="muted" role="status">
            {failed ? "Timeline unavailable. Retry the preview." : "Loading timeline…"}
          </p>
        </section>
      )}
      <Inspector ref={inspectorRef} panel={(tab, active) => {
        switch (tab) {
          case "Agent":
            return agent;
          case "Script":
            return (
              <StudioErrorBoundary fallback={<p role="alert">Could not display the script panel.</p>}>
                <ScriptPanel
                  client={client}
                  videoSlug={video.id}
                  revision={revision}
                  currentScene={currentScene}
                  drafts={drafts}
                  changeDraft={changeDraft}
                  active={active}
                />
              </StudioErrorBoundary>
            );
          case "Comments":
            return (
              <StudioErrorBoundary fallback={<p role="alert">Could not display the comments panel.</p>}>
                <CommentsPanel
                  client={client}
                  videoSlug={video.id}
                  history={history}
                  frame={frame}
                  duration={duration}
                  seek={seek}
                  canSeek={ready}
                  active={active}
                />
              </StudioErrorBoundary>
            );
          case "Details":
            return (
              <section className="panel" aria-labelledby="details">
                <h2 id="details">Details</h2>
                <dl>
                  <dt>Resolution</dt>
                  <dd>{video.format.width} × {video.format.height}</dd>
                  <dt>Frame rate</dt>
                  <dd>{video.fps} fps</dd>
                  <dt>Duration</dt>
                  <dd>{(video.durationInFrames / video.fps).toFixed(2)} s</dd>
                </dl>
              </section>
            );
        }
      }} />
    </>
  );
}

export function VideoWorkspace({
  video,
  project,
  revision,
  commentsRevision,
  drafts,
  changeDraft,
  client,
  onAgentStatus,
  onAgentFinished,
  inspectorRef,
}: {
  video: Video;
  project: Project;
  revision: number;
  commentsRevision: number;
  drafts: ScriptDrafts;
  changeDraft: ChangeDraft;
  client: StudioClient;
  onAgentStatus(status: AgentStatus): void;
  onAgentFinished(): void;
  inspectorRef?: Ref<InspectorHandle>;
}) {
  return (
    <div className="workspace">
      <nav className="panel workspace-videos" aria-label="Videos">
        <h2>Videos</h2>
        <ul>
          {project.videos.map((item) => (
            <li key={item.id}>
              <a
                href={`#video/${encodeURIComponent(item.id)}`}
                aria-current={item.id === video.id ? "page" : undefined}
              >
                {item.title}
              </a>
            </li>
          ))}
        </ul>
        <VideoErrors errors={project.errors} />
      </nav>
      <PreviewArea
        key={video.id}
        video={video}
        client={client}
        revision={revision}
        commentsRevision={commentsRevision}
        drafts={drafts}
        changeDraft={changeDraft}
        inspectorRef={inspectorRef}
        agent={
          <StudioErrorBoundary
            fallback={<p role="alert">Could not display the agent panel.</p>}
            onError={() => onAgentStatus({ videoId: video.id, label: "Agent unavailable" })}
          >
            <AgentPanel client={client} videoSlug={video.id} onStatus={onAgentStatus} onFinished={onAgentFinished} />
          </StudioErrorBoundary>
        }
      />
    </div>
  );
}
