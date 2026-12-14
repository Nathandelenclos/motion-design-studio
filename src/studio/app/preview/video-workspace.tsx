import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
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
import { type ChangeDraft, ScriptPanel, type ScriptDrafts, useScript } from "../script/index.js";
import { Timeline } from "../timeline/index.js";
import type { VoiceApprovalActions } from "../voice/index.js";
import { Inspector, type InspectorHandle } from "./inspector.js";
import { clampFrame, formatTimecode, frameAtTime, shortcutAction } from "./transport.js";

const transportIcons = {
  rewind: "M11 5v14l-9-7z M22 5v14l-9-7z",
  previous: "M18 5v14L8 12z M4 5h2v14H4z",
  play: "M7 4v16l13-8z",
  pause: "M6 4h4v16H6z M14 4h4v16h-4z",
  next: "M6 5v14l10-7z M18 5h2v14h-2z",
  forward: "M2 5v14l9-7z M13 5v14l9-7z",
};

function TransportButton({
  action,
  shortcut,
  icon,
  disabled,
  onClick,
}: {
  action: string;
  shortcut: string;
  icon: keyof typeof transportIcons;
  disabled: boolean;
  onClick(): void;
}) {
  const hint = useId();
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    const dismiss = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setDismissed(true);
    };
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, []);

  return (
    <span className="transport-action" onPointerEnter={() => setDismissed(false)}>
      <button
        type="button"
        className={icon === "play" || icon === "pause" ? "transport-toggle" : undefined}
        aria-label={action}
        aria-describedby={hint}
        disabled={disabled}
        onFocus={() => setDismissed(false)}
        onClick={onClick}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path fill="currentColor" d={transportIcons[icon]} />
        </svg>
      </button>
      <span id={hint} role="tooltip" className="transport-hint" hidden={dismissed}>
        {action} ({shortcut})
      </span>
    </span>
  );
}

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
  scriptFeedback,
  changeDraft,
  agent,
  inspectorRef,
}: {
  video: Video;
  client: StudioClient;
  revision: number;
  commentsRevision: number;
  drafts: ScriptDrafts;
  scriptFeedback?: ReactNode;
  changeDraft: ChangeDraft;
  agent(active: boolean, announce: (message: string) => void): ReactNode;
  inspectorRef?: Ref<InspectorHandle>;
}) {
  const [agentAnnouncement, setAgentAnnouncement] = useState("");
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
  const script = useScript(client, videoId, revision, changeDraft);
  const staleSceneIds = useMemo(() => new Set(
    script.snapshot?.scenes.filter(({ stale }) => stale).map(({ id }) => id),
  ), [script.snapshot]);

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
        <div className="transport-bar">
          <div className="transport-icons">
            <TransportButton action="Shuttle backward" shortcut="J" icon="rewind" disabled={!ready} onClick={() => shuttle(-2)} />
            <TransportButton action="Previous frame" shortcut="Left arrow" icon="previous" disabled={!ready} onClick={() => seek(currentFrame.current - 1)} />
            <TransportButton
              action={playing ? "Pause" : "Play"}
              shortcut={playing ? "Space or K" : "Space"}
              icon={playing ? "pause" : "play"}
              disabled={!ready}
              onClick={toggle}
            />
            <TransportButton action="Next frame" shortcut="Right arrow" icon="next" disabled={!ready} onClick={() => seek(currentFrame.current + 1)} />
            <TransportButton action="Shuttle forward" shortcut="L" icon="forward" disabled={!ready} onClick={() => shuttle(2)} />
          </div>
          <details className="transport-time">
            <summary>
              {formatTimecode(frame, fps)} <span className="transport-duration">/ {formatTimecode(duration, fps)}</span>
            </summary>
            <SeekField
              label="Time"
              value={(frame / fps).toFixed(2)}
              disabled={!ready}
              seek={(draft) => {
                const next = frameAtTime(draft, fps, duration);
                return next !== undefined && seek(next);
              }}
            />
          </details>
          <SeekField
            label="Frame"
            value={String(frame)}
            disabled={!ready}
            seek={(draft) => /^-?\d+$/.test(draft.trim()) && seek(Number(draft))}
          />
        </div>
        <div className="scrubber">
          <input
            type="range"
            aria-label="Scrub"
            min={0}
            max={duration - 1}
            step={1}
            value={clampFrame(frame, duration)}
            aria-valuetext={`Frame ${frame}`}
            disabled={!ready}
            onChange={(event) => seek(Number(event.target.value))}
          />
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
          staleSceneIds={staleSceneIds}
          narrationStatus={script.error ? "error" : script.snapshot ? undefined : "loading"}
        />
      ) : (
        <section className="timeline" aria-labelledby="timeline-title">
          <h2 id="timeline-title">Timeline</h2>
          <p className="muted" role="status">
            {failed ? "Timeline unavailable. Retry the preview." : "Loading timeline…"}
          </p>
        </section>
      )}
      <Inspector ref={inspectorRef} announcement={agentAnnouncement} panel={(tab, active) => {
        switch (tab) {
          case "Agent":
            return agent(active, setAgentAnnouncement);
          case "Script":
            return (
              <StudioErrorBoundary fallback={<p role="alert">Could not display the script panel.</p>}>
                <ScriptPanel
                  script={script}
                  videoSlug={video.id}
                  currentScene={currentScene}
                  drafts={drafts}
                  changeDraft={changeDraft}
                  active={active}
                >
                  {scriptFeedback}
                </ScriptPanel>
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
  scriptFeedback,
  changeDraft,
  client,
  onAgentStatus,
  onAgentFinished,
  voiceApproval,
  inspectorRef,
}: {
  video: Video;
  project: Project;
  revision: number;
  commentsRevision: number;
  drafts: ScriptDrafts;
  scriptFeedback?: ReactNode;
  changeDraft: ChangeDraft;
  client: StudioClient;
  onAgentStatus(status: AgentStatus): void;
  onAgentFinished(): void;
  voiceApproval?: VoiceApprovalActions;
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
        scriptFeedback={scriptFeedback}
        changeDraft={changeDraft}
        inspectorRef={inspectorRef}
        agent={(active, onAnnouncement) => (
          <StudioErrorBoundary
            fallback={<p role="alert">Could not display the agent panel.</p>}
            onError={() => onAgentStatus({ videoId: video.id, label: "Agent unavailable" })}
          >
            <AgentPanel client={client} videoSlug={video.id} active={active} voice={voiceApproval}
              onAnnouncement={onAnnouncement} onStatus={onAgentStatus} onFinished={onAgentFinished} />
          </StudioErrorBoundary>
        )}
      />
    </div>
  );
}
