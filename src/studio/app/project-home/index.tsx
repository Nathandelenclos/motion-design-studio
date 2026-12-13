import { useState } from "react";
import type { Project } from "../client.js";

const explanations = {
  "unreadable-videos-directory": "Could not read the videos directory.",
  "unreadable-video-file": "Could not read the video file.",
  "invalid-video-slug": "The video folder name is invalid.",
  "invalid-video-json": "The video file is not valid JSON.",
  "invalid-music-library": "The music library is missing or invalid.",
  "invalid-video-file": "The video settings are invalid.",
  "invalid-video-script": "The video script is missing or invalid.",
} satisfies Record<Project["errors"][number]["code"], string>;

export function ProjectHome({ project, chooser = false }: { project: Project; chooser?: boolean }) {
  const [copy, setCopy] = useState("");
  return (
    <>
      <h1>{chooser ? "Choose a video" : project.name}</h1>
      <section className="panel" aria-labelledby="videos">
        <h2 id="videos" tabIndex={-1}>Videos</h2>
        {project.videos.length ? (
          <ul className="video-list">
            {project.videos.map((video) => (
              <li key={video.id}>
                <span>
                  <strong>{video.title}</strong>
                  <small>
                    {video.format.width} × {video.format.height} · {video.fps} fps
                  </small>
                </span>
                <a
                  className="button"
                  href={`#video/${encodeURIComponent(video.id)}`}
                  aria-label={`Open video ${video.title}`}
                >
                  Open video
                </a>
              </li>
            ))}
          </ul>
        ) : project.errors.length === 0 ? (
          <div className="empty">
            <h3>No videos yet</h3>
            <p>Create the first video with your agent.</p>
            <button
              type="button"
              className={chooser ? undefined : "primary"}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(
                    `Create the first video in this motion-design-studio project: ${project.name}.`,
                  );
                  setCopy("Prompt copied.");
                } catch {
                  setCopy("Could not copy the prompt.");
                }
              }}
            >
              Copy prompt
            </button>
            <small role="status">{copy}</small>
          </div>
        ) : null}
        <VideoErrors errors={project.errors} />
      </section>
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
