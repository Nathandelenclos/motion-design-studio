import { useState } from "react";
import type { Project, StudioClient, Video, VideoStatus } from "../client.js";
import { steps, videoHref } from "../shell/model.js";
import { useHomeReads } from "./home-reads.js";
import { videoMetadata } from "./video-metadata.js";
import { WaitingForYou } from "./waiting-for-you.js";
import "./project-home.css";

const explanations = {
  "unreadable-videos-directory": "Could not read the videos directory.",
  "unreadable-video-file": "Could not read the video file.",
  "invalid-video-slug": "The video folder name is invalid.",
  "invalid-video-json": "The video file is not valid JSON.",
  "invalid-music-library": "The music library is missing or invalid.",
  "invalid-video-file": "The video settings are invalid.",
  "invalid-video-script": "The video script is missing or invalid.",
} satisfies Record<Project["errors"][number]["code"], string>;

const stages = { script: "Script", voice: "Voice", render: "Render" } as const;
const stateLabels = { fresh: "ready", stale: "stale", missing: "missing" };

function VideoLink({ video }: { video: Video }) {
  return (
    <a className="button" href={videoHref(video.id)} aria-label={`Open video ${video.title}`}>
      Open video
    </a>
  );
}

function CopyPrompt({ project, primary, empty }: { project: string; primary: boolean; empty: boolean }) {
  const [copy, setCopy] = useState("");
  return (
    <>
      <button type="button" className={primary ? "primary" : undefined} onClick={async () => {
        try {
          await navigator.clipboard.writeText(
            `Create ${empty ? "the first" : "a new"} video in this motion-design-studio project: ${project}.`,
          );
          setCopy("Prompt copied.");
        } catch {
          setCopy("Could not copy the prompt.");
        }
      }}>Copy prompt</button>
      <small role="status">{copy}</small>
    </>
  );
}

function VideoCard({ video, status, retry }: {
  video: Video;
  status?: VideoStatus | Error | null;
  retry?: (id: string) => void;
}) {
  const { ratio, detail } = videoMetadata(video);
  const unavailable = status === null || status instanceof Error;
  return (
    <li className="panel home-card">
      <div className="home-placeholder" aria-hidden="true">
        <div style={{ aspectRatio: ratio, width: `min(100%, ${ratio * 6}rem)` }} />
      </div>
      <h3>{video.title}</h3>
      <small>{detail}</small>
      {status && !unavailable ? (
        <>
          <ul className="home-chips" aria-label="Pipeline stages">
            {(Object.keys(stages) as (keyof typeof stages)[]).map((stage) => (
              <li key={stage} data-state={status[stage]}>{stages[stage]} {stateLabels[status[stage]]}</li>
            ))}
          </ul>
          <p>{status.nextStep ? `Next: ${steps[status.nextStep].label}` : "All five reported stages are ready."}</p>
        </>
      ) : (
        <p>{unavailable ? "Pipeline status unavailable." : "Loading pipeline status…"}</p>
      )}
      <div className="home-actions">
        <VideoLink video={video} />
        {unavailable && retry && (
          <button type="button" aria-label={`Retry pipeline status for ${video.title}`} onClick={() => retry(video.id)}>Retry</button>
        )}
      </div>
    </li>
  );
}

export function ProjectHomeScreen({ project, client, commentsRevision }: {
  project: Project;
  client: StudioClient;
  commentsRevision: number;
}) {
  const reads = useHomeReads(client, project, commentsRevision);
  return <ProjectHome project={project} {...reads} />;
}

export function ProjectHome({ project, chooser = false, status, retry, comments, retryComments }: {
  project: Project;
  chooser?: boolean;
  status?: ReadonlyMap<string, VideoStatus | Error | null>;
  retry?: (id: string) => void;
  comments?: ReadonlyMap<string, number | null>;
  retryComments?: () => void;
}) {
  const empty = project.videos.length === 0;
  const pipeline = chooser ? [] : project.videos.map(({ id }) => status?.get(id));
  const suggestions = chooser ? [] : project.videos.flatMap((video) => {
    const value = status?.get(video.id);
    const step = value instanceof Error ? null : value?.nextStep;
    return step ? [{ video, label: steps[step].label }] : [];
  }).slice(0, 3);

  return (
    <>
      <h1>{chooser ? "Choose a video" : project.name}</h1>
      {suggestions.length > 0 && (
        <section className="home-suggestions" aria-labelledby="home-next">
          <h2 id="home-next">Suggested next steps</h2>
          <ul className="home-grid">
            {suggestions.map(({ video, label }) => (
              <li key={video.id} className="panel">
                <a href={videoHref(video.id)}>{label} · {video.title}</a>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className={chooser ? "panel" : undefined} aria-labelledby="videos">
        <h2 id="videos" tabIndex={-1}>Videos</h2>
        {pipeline.length > 0 && (
          <p className="home-pipeline-summary" role="status" aria-label="Pipeline status">
            {pipeline.includes(undefined)
              ? "Loading pipeline status…"
              : `Loaded status for ${pipeline.filter((value) => value && !(value instanceof Error)).length} of ${pipeline.length} videos.`}
          </p>
        )}
        {chooser && !empty ? (
          <ul className="video-list">
            {project.videos.map((video) => (
              <li key={video.id}>
                <span>
                  <strong>{video.title}</strong>
                  <small>{video.format.width} × {video.format.height} · {video.fps} fps</small>
                </span>
                <VideoLink video={video} />
              </li>
            ))}
          </ul>
        ) : (!empty || project.errors.length === 0) && (
          <ul className="home-grid">
            {project.videos.map((video) => (
              <VideoCard key={video.id} video={video} status={status?.get(video.id)} retry={retry} />
            ))}
            <li className="panel home-card home-new">
              <h3>{empty ? "No videos yet" : "New video"}</h3>
              <p>{chooser ? "Create the first video with your agent." : "Paste the prompt into your coding agent and describe the video you want to make."}</p>
              <div className="home-actions">
                <CopyPrompt project={project.name} primary={empty && !chooser} empty={empty} />
              </div>
            </li>
          </ul>
        )}
        <VideoErrors errors={project.errors} />
      </section>
      {!chooser && !empty && <WaitingForYou videos={project.videos} comments={comments} retry={retryComments} />}
    </>
  );
}

export function VideoErrors({ errors }: { errors: Project["errors"] }) {
  return (
    <div role="status" aria-live="polite">
      {errors.length > 0 && (
        <section className="diagnostics" aria-label="Video file errors">
          <h3>Video file errors</h3>
          <ul>
            {errors.map((error) => (
              <li key={error.path}>
                <strong>{error.path}</strong>
                <p>{explanations[error.code]}</p>
                {error.fields?.map((field) => (
                  <p key={`${field.path}:${field.message}`}>
                    {field.path} · {field.message}
                  </p>
                ))}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
