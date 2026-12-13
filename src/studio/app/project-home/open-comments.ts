import type { Comments, Project } from "../client.js";

export function countOpenComments(comments: readonly Pick<Comments["comments"][number], "status">[]) {
  return comments.filter(({ status }) => status === "open").length;
}

export const countLabel = (count: number) => `${count} open ${count === 1 ? "comment" : "comments"}`;

export function summarizeOpenComments(
  videos: Project["videos"],
  comments?: ReadonlyMap<string, number | null>,
) {
  let total = 0;
  let loaded = 0;
  let failed = 0;
  const affected = videos.flatMap((video) => {
    const count = comments?.get(video.id);
    if (count === null) failed++;
    if (typeof count !== "number") return [];
    loaded++;
    total += count;
    return count ? [{ video, count }] : [];
  });
  const pending = loaded + failed < videos.length;
  const partial = pending || failed > 0;
  const empty = total === 0 && !partial;
  const summary = empty ? "No open comments."
    : loaded === 0 ? pending ? "Loading open comments…" : "Open comments unavailable."
    : `${countLabel(total)}${partial ? " (partial count)" : ""}`;
  return { affected, empty, failed, summary };
}
