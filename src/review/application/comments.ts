import { z } from "zod";
import type { DocumentWriter } from "../../catalog/application/ports/document-writer.js";
import {
  revisionConflict,
  type WriteProjectDocumentUseCase,
} from "../../catalog/application/use-cases/write-project-document.js";
import { CommandError } from "../../catalog/command.js";
import { documentRevision } from "../../catalog/document-write.js";
import { resolveFrameComment } from "../domain/frame-comment.js";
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
const commentsSchemaPath = "../../.schemas/comments.json";
export const commentHistorySchema = z
  .strictObject({
    $schema: z.literal(commentsSchemaPath).optional(),
    videoSlug,
    comments: z.array(comment),
  })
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
    private readonly writer: Pick<
      WriteProjectDocumentUseCase,
      "prepare" | "execute"
    >,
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
    const request = await this.writeRequest(input, scope);
    const { path, currentRevision } = await this.writer.prepare(request);
    if (currentRevision !== request.expectedRevision) {
      throw revisionConflict(path, currentRevision);
    }
    return { path, currentRevision };
  }

  async write(input: CommentWrite, scope: Scope) {
    return this.writer.execute(await this.writeRequest(input, scope));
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
      const data = commentHistorySchema.parse(JSON.parse(snapshot.contents));
      if (data.videoSlug !== videoSlug) throw new Error("Wrong video");
      return { data, path, revision: snapshot.revision };
    } catch {
      throw new CommandError(
        "check-failed",
        `Invalid comment history in ${path}.`,
      );
    }
  }

  private async writeRequest(input: CommentWrite, scope: Scope) {
    const { data, path, revision } = await this.read(input.videoSlug, scope);
    const expected = scope.approvedRevision ?? input.expectedRevision;
    if (expected !== undefined && expected !== revision) {
      throw revisionConflict(path, revision);
    }
    const comments =
      "id" in input
        ? this.resolve(data.comments, input)
        : [
            ...data.comments,
            {
              id: this.newId(),
              startFrame: input.startFrame,
              endFrame: input.endFrame,
              text: input.text,
              status: "open" as const,
            },
          ];
    return {
      projectRoot: scope.projectRoot,
      path,
      data: {
        $schema: commentsSchemaPath,
        videoSlug: data.videoSlug,
        comments,
      },
      expectedRevision: revision,
      confirm:
        scope.confirm ??
        (expected === undefined ? async () => false : undefined),
    };
  }

  private resolve(
    comments: z.output<typeof comment>[],
    input: z.output<typeof resolveInput>,
  ) {
    const current = comments.find(({ id }) => id === input.id);
    if (!current) throw new CommandError("not-found", "Comment not found.");
    const resolved = resolveFrameComment(current, input.note);
    if (!resolved)
      throw new CommandError("conflict", "This comment is already resolved.");
    return comments.map((comment) =>
      comment.id === input.id ? resolved : comment,
    );
  }
}
