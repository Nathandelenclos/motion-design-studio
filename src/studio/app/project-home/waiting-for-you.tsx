import type { Project } from "../client.js";
import { videoHref } from "../shell/model.js";
import { countLabel, summarizeOpenComments } from "./open-comments.js";

export function WaitingForYou({ videos, comments, retry }: {
  videos: Project["videos"];
  comments?: ReadonlyMap<string, number | null>;
  retry?: () => void;
}) {
  const { affected, empty, failed, summary } = summarizeOpenComments(videos, comments);

  return (
    <section className="panel home-waiting" aria-labelledby="home-waiting">
      <h2 id="home-waiting">Waiting for you</h2>
      <div role="status">
        {empty ? (
          <h3><span aria-hidden="true">✓ </span>{summary}</h3>
        ) : <p>{summary}</p>}
      </div>
      {empty && (
        <a className="button" href="#video">Choose a video to review</a>
      )}
      {affected.length > 0 && (
        <ul>
          {affected.map(({ video, count }) => (
            <li key={video.id}><a href={videoHref(video.id)}>{video.title} · {countLabel(count)}</a></li>
          ))}
        </ul>
      )}
      {failed > 0 && retry && (
        <button type="button" onClick={retry}>Retry comments</button>
      )}
      <p>Permission requests appear in the video’s Agent panel.</p>
    </section>
  );
}
