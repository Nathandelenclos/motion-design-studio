import { z } from "zod";
import type { composeStudio } from "../../catalog/compose.js";
import { studioRenderQueueSchema } from "../../render/index.js";
import { providerIds } from "../../shared/index.js";
import { voiceEvent } from "../protocol.js";

type Commands = ReturnType<typeof composeStudio>["commands"];
type Input<Name extends keyof Commands> = z.input<Commands[Name]["inputSchema"]>;
type Result<Name extends keyof Commands> = Awaited<ReturnType<Commands[Name]["run"]>>;

export type Settings = Result<"studio-settings">;
export type Project = Result<"studio-project">;
export type Video = Project["videos"][number];
export type VideoStatus = Result<"studio-video-status">;
export type Preview = Result<"studio-preview">;
export type ScriptSnapshot = Result<"studio-script">;
export type EditScene = Input<"script-write">;
export type Comments = Result<"comments">;
export type AddComment = Input<"comments-add">;
export type RenderQueue = Result<"render-queue">;
export type VoiceQuote = Extract<Result<"voice">, { operation: "generate-narration" }>;
export type VoiceInput = { videoSlug: string; maxCost: number };
const usdMicros = z.int().nonnegative();
const wavPath = z.string().regex(/^videos\/[a-z0-9-]+\/audio\/narration-[a-z0-9-]+\.wav$/);
const studioVoiceQuote = z.strictObject({
  operation: z.literal("generate-narration"),
  provider: z.enum(providerIds).nullable(),
  scenes: z.array(z.string().regex(/^[a-z0-9-]+$/)),
  replacements: z.array(z.strictObject({
    path: wavPath,
    metadataPath: z.string().regex(/^videos\/[a-z0-9-]+\/audio\/narration-[a-z0-9-]+\.json$/),
  })),
  estimate: usdMicros,
  maxCost: usdMicros.nullable(),
  remainingBudget: usdMicros.nullable(),
  canExecute: z.boolean(),
}) satisfies z.ZodType<VoiceQuote>;
const voiceOutput = z.strictObject({
  invocationId: voiceEvent.shape.invocationId,
  estimate: usdMicros,
  result: z.strictObject({ clips: z.array(z.object({ path: wavPath })) }),
});

export class StudioCommandFailure extends Error {
  constructor(message: string, readonly code?: string, readonly invocationId?: string) {
    super(message);
  }
}

export class StudioApprovalRequired extends Error {
  constructor(message: string, readonly approval: string, readonly preview?: unknown) {
    super(message);
  }
}

async function readEvents(response: Response, receive: (event: string, data: string) => void) {
  if (!response.ok || !response.body) throw new Error("Studio events unavailable.");
  const stream = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  try {
    for (;;) {
      const { done, value } = await stream.read();
      if (done) return;
      const events = (pending + value).split("\n\n");
      pending = events.pop() ?? "";
      if (pending.length > 2 * 1024 * 1024) throw new Error("Studio event is too large.");
      for (const event of events) {
        const [kind, ...lines] = event.split("\n");
        if (kind?.startsWith("event: "))
          receive(kind.slice(7), lines.filter((line) => line.startsWith("data: ")).map((line) => line.slice(6)).join("\n"));
      }
    }
  } finally {
    await stream.cancel().catch(() => undefined);
    stream.releaseLock();
  }
}

export type Appearance = Result<"appearance">["appearance"];

export type ConnectionState = "connected" | "reconnecting" | "expired" | "disconnected";
const expiredMessage = "Studio session expired. Run pnpm dev again to reopen it.";

export function studioClient(token: string) {
  const authorization = { Authorization: `Bearer ${token}` };
  return {
    async command<Name extends keyof Commands>(
      name: Name,
      input: Input<Name>,
      signal?: AbortSignal,
      approval?: string,
    ): Promise<Result<Name>> {
      const response = await fetch(`/api/commands/${name}`, {
        method: "POST",
        headers: {
          ...authorization,
          "Content-Type": "application/json",
          ...(approval && { "X-Studio-Approval": approval }),
        },
        body: JSON.stringify(input),
        signal,
      }).catch(() => {
        throw new StudioCommandFailure(
          "Could not reach Studio. Check that the project dev server is still running.",
        );
      });
      if (response.status === 401) throw new StudioCommandFailure(expiredMessage);
      if (!response.ok) {
        const error = await response.json().catch(() => undefined);
        if (
          error?.code === "confirmation-required" &&
          typeof error.message === "string" &&
          typeof error.approval === "string"
        ) {
          throw new StudioApprovalRequired(error.message, error.approval, error.preview);
        }
        throw new StudioCommandFailure(
          typeof error?.message === "string"
            ? error.message
            : "Studio could not load project data.",
          typeof error?.code === "string" ? error.code : undefined,
          voiceEvent.shape.invocationId.safeParse(error?.invocationId).data,
        );
      }
      return response.json();
    },
    readBudget(signal?: AbortSignal) {
      return this.command("studio-budget", {}, signal);
    },
    async readVoiceQuote(videoSlug: string, signal?: AbortSignal): Promise<VoiceQuote> {
      return studioVoiceQuote.parse(await this.command("voice", { videoSlug, estimateOnly: true }, signal));
    },
    async generateVoice(input: VoiceInput, approval?: string) {
      try {
        const output = await this.command("voice", input, undefined, approval);
        return { kind: "succeeded", ...voiceOutput.parse(output) } as const;
      } catch (error) {
        if (!(error instanceof StudioApprovalRequired) || approval) throw error;
        const quote = studioVoiceQuote.safeParse(error.preview);
        const directory = `videos/${input.videoSlug}/`;
        if (!quote.success || !quote.data.canExecute || quote.data.maxCost !== input.maxCost ||
            quote.data.estimate > input.maxCost || !error.approval ||
            quote.data.estimate > (quote.data.remainingBudget ?? 0) ||
            quote.data.replacements.some(({ path, metadataPath }) =>
              !path.startsWith(directory) || !metadataPath.startsWith(directory))) {
          throw new StudioCommandFailure("Studio returned an invalid voice confirmation.", "invalid-confirmation");
        }
        return { kind: "confirm", approval: error.approval, quote: quote.data } as const;
      }
    },
    readVideoStatus(
      videoSlug: Input<"studio-video-status">["videoSlug"],
      signal?: AbortSignal,
    ): Promise<VideoStatus> {
      return this.command("studio-video-status", { videoSlug }, signal);
    },
    startRender(videoSlug: string, signal?: AbortSignal, approval?: string) {
      return this.command("render-start", { videoSlug }, signal, approval);
    },
    cancelRender(id: Input<"render-cancel">["id"], signal?: AbortSignal) {
      return this.command("render-cancel", { id }, signal);
    },
    async readRenderQueue(signal?: AbortSignal): Promise<RenderQueue> {
      return studioRenderQueueSchema.parse(await this.command("render-queue", {}, signal));
    },
    async watchAgent(signal: AbortSignal, receive: (data: unknown) => void) {
      const response = await fetch("/api/events?agent=1", { headers: authorization, signal });
      if (response.status === 401) throw new StudioCommandFailure(expiredMessage);
      await readEvents(response, (event, data) => {
        if (event === "unavailable") throw new StudioCommandFailure("The agent panel is unavailable.");
        if (event === "agent") receive(JSON.parse(data));
      });
    },
    async watch(
      signal: AbortSignal,
      refresh: (event: "change" | "comments" | "voice") => void,
      status: (state: ConnectionState) => void,
      receiveQueue?: (snapshot: RenderQueue) => void,
    ) {
      let failures = 0;
      let revision = -1;
      while (!signal.aborted) {
        const connection = new AbortController();
        const connectionSignal = AbortSignal.any([signal, connection.signal]);
        const receiveSnapshot = (snapshot: RenderQueue) => {
          if (connectionSignal.aborted || snapshot.revision <= revision) return;
          revision = snapshot.revision;
          receiveQueue?.(snapshot);
        };
        try {
          const response = await fetch("/api/events?voice=1", {
            headers: authorization,
            signal: connectionSignal,
          });
          if (response.status === 401) return status("expired");
          if (
            response.status >= 400 &&
            response.status < 500 &&
            ![408, 429].includes(response.status)
          ) {
            return status("disconnected");
          }
          if (response.ok && receiveQueue) {
            void this.readRenderQueue(connectionSignal).then((snapshot) => {
              if (connectionSignal.aborted) return;
              failures = 0;
              receiveSnapshot(snapshot);
            }).catch(() => connection.abort());
          }
          await readEvents(response, (event, data) => {
            if (event === "render-queue" && receiveQueue) {
              let payload: unknown;
              try {
                payload = JSON.parse(data);
              } catch {
                return;
              }
              const snapshot = studioRenderQueueSchema.safeParse(payload);
              if (snapshot.success) receiveSnapshot(snapshot.data);
            }
            if (event === "voice") {
              // The execution response identifies the local invocation. Broadcasts only refresh reads.
              let value: unknown;
              try {
                value = JSON.parse(data);
              } catch {
                return;
              }
              const update = voiceEvent.safeParse(value);
              if (!update.success || update.data.phase === "running") return;
            } else if (event !== "change" && event !== "comments") return;
            if (!receiveQueue) failures = 0;
            status("connected");
            refresh(event);
          });
        } catch {
          if (signal.aborted) return;
        } finally {
          connection.abort();
        }
        if (signal.aborted) return;
        if (++failures > 3) return status("disconnected");
        status("reconnecting");
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    },
  };
}

export type StudioClient = ReturnType<typeof studioClient>;

export function takeLaunchToken() {
  const fragment = location.hash.slice(1);
  if (/^[A-Za-z0-9_-]{43}$/.test(fragment)) {
    sessionStorage.setItem("studio-token", fragment);
    history.replaceState(null, "", "/");
  }
  return sessionStorage.getItem("studio-token");
}
