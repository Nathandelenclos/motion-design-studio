import type { FrameRange } from "./frame-range.js";

type OpenComment = FrameRange & { id: string; text: string; status: "open" };
type ResolvedComment = Omit<OpenComment, "status"> & {
  status: "resolved";
  note: string;
};

export function resolveFrameComment(
  comment: OpenComment | ResolvedComment,
  note: string,
): ResolvedComment | null {
  if (comment.status === "resolved") return null;
  return { ...comment, status: "resolved", note };
}
