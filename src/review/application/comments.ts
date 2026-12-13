import { z } from "zod";
import type { DocumentWriter } from "../../catalog/application/ports/document-writer.js";
import {
  revisionConflict,
  type WriteProjectDocumentUseCase,
} from "../../catalog/application/use-cases/write-project-document.js";
import { CommandError } from "../../catalog/command.js";
import { documentRevision } from "../../catalog/document-write.js";
import { isOrderedFrameRange } from "../domain/frame-range.js";

const videoSlug = z
  .string()
  .max(255)
  .regex(/^[a-zA-Z0-9\u4e00-\u9fff-]+$/);
const status = z.enum(["open", "resolved"]);
const text = z.string().trim().min(1).max(600);
const fields = {
  startFrame: z.int().nonnegative(),
  endFrame: z.int().nonnegative(),
  text,
};
const target = { videoSlug, expectedRevision: documentRevision.nullish() };
export const listInput = z.strictObject({
  videoSlug,
  status: status.optional(),
});
export const addInput = z
  .strictObject({ ...target, ...fields })
  .refine(isOrderedFrameRange);
export const resolveInput = z.strictObject({
  ...target,
  id: z.uuid(),
  note: text,
});
const comment = z
  .discriminatedUnion("status", [
    z.strictObject({ ...fields, id: z.uuid(), status: z.literal("open") }),
    z.strictObject({
      ...fields,
      id: z.uuid(),
      status: z.literal("resolved"),
      note: text,
    }),
  ])
  .refine(isOrderedFrameRange);
const history = z
  .strictObject({ videoSlug, comments: z.array(comment) })
  .refine(
    ({ comments }) =>
      new Set(comments.map(({ id }) => id)).size === comments.length,
  );
const location = z.strictObject({
  path: z.string(),
  revision: documentRevision.nullable(),
});
export const listResult = location.extend({ comments: z.array(comment) });
export const writeResult = location.extend({ revision: documentRevision });

type CommentWrite = z.output<typeof addInput> | z.output<typeof resolveInput>;

type Scope = {
  projectRoot: string;
  confirm?: (message: string) => Promise<boolean>;
  approvedRevision?: string;
};

export class ReviewComments {
  constructor(
    private readonly files: Pick<DocumentWriter, "read">,
    private readonly writer: Pick<WriteProjectDocumentUseCase, "execute">,
    private readonly newId: () => string,
  ) {}

  async list(input: z.output<typeof listInput>, scope: Scope) {
    const { data, path, revision } = await this.read(input.videoSlug, scope);
    const comments = input.status
      ? data.comments.filter(({ status }) => status === input.status)
      : data.comments;
    return { path, revision, comments };
  }

  async prepare(input: CommentWrite, scope: Scope) {
    const { path, revision } = await this.readForWrite(input, scope);
    return { path, currentRevision: revision };
  }

  async write(input: CommentWrite, scope: Scope) {
    const { data, path, revision, expected } = await this.readForWrite(
      input,
      scope,
    );
    const comments: z.output<typeof comment>[] =
      "id" in input
        ? data.comments.map((comment) =>
            comment.id === input.id
              ? { ...comment, status: "resolved", note: input.note }
              : comment,
          )
        : [
            ...data.comments,
            {
              id: this.newId(),
              startFrame: input.startFrame,
              endFrame: input.endFrame,
              text: input.text,
              status: "open",
            },
          ];
    return this.writer.execute({
      projectRoot: scope.projectRoot,
      path,
      data: { ...data, comments },
      expectedRevision: revision,
      confirm:
        scope.confirm ??
        (expected === undefined ? async () => false : undefined),
    });
  }

  private async read(videoSlug: string, { projectRoot }: Scope) {
    const directory = `videos/${videoSlug}`;
    const path = `${directory}/comments.json`;
    if (!(await this.files.read(projectRoot, `${directory}/video.json`))) {
      throw new CommandError("not-found", "Video not found.");
    }
    const snapshot = await this.files.read(projectRoot, path);
    if (!snapshot)
      return { data: { videoSlug, comments: [] }, path, revision: null };
    try {
      const data = history.parse(JSON.parse(snapshot.contents));
      if (data.videoSlug !== videoSlug) throw new Error("Wrong video");
      return { data, path, revision: snapshot.revision };
    } catch {
      throw new CommandError(
        "check-failed",
        `Invalid comment history in ${path}.`,
      );
    }
  }

  private async readForWrite(input: CommentWrite, scope: Scope) {
    const snapshot = await this.read(input.videoSlug, scope);
    const expected = scope.approvedRevision ?? input.expectedRevision;
    if (expected !== undefined && expected !== snapshot.revision) {
      throw revisionConflict(snapshot.path, snapshot.revision);
    }
    if ("id" in input) {
      const current = snapshot.data.comments.find(
        (comment) => comment.id === input.id,
      );
      if (!current) throw new CommandError("not-found", "Comment not found.");
      if (current.status === "resolved") {
        throw new CommandError("conflict", "This comment is already resolved.");
      }
    }
    return { ...snapshot, expected };
  }
}
