import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { stat } from "node:fs/promises";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { maxDocumentBytes } from "../../catalog/application/ports/document-writer.js";
import { CommandError } from "../../catalog/command.js";
import type { AgentEvent, StudioApproval } from "../../catalog/compose.js";
import { publicFile, sendFile } from "./files.js";

type StudioCommand = {
  inputSchema: z.ZodType;
  description: string;
  effects: readonly ("read" | "runs-code" | "write-project-files")[];
  run(input: unknown, approval?: StudioApproval): Promise<unknown>;
  requiresApproval?: boolean;
};

function matches(candidate: string | undefined, expected: string) {
  const actual = Buffer.from(candidate ?? "");
  const secret = Buffer.from(expected);
  return actual.length === secret.length && timingSafeEqual(actual, secret);
}

function loopbackApp(origin: string) {
  const app = new Hono();
  app.onError((_error, c) =>
    c.json({ code: "internal", message: "Studio could not process the request." }, 500),
  );
  const host = new URL(origin).host;
  app.use("*", async (c, next) => {
    if (c.req.header("Host") !== host) return c.body(null, 403);
    await next();
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Content-Type-Options", "nosniff");
  });
  return app;
}

export function createStudioApp({
  origin,
  previewOrigin,
  token,
  appDirectory,
  commands,
  changes,
  authenticated,
  trace,
  subscribeAgent,
  now = () => Date.now(),
}: {
  origin: string;
  previewOrigin: string;
  token: string;
  appDirectory: string;
  commands: Readonly<Record<string, StudioCommand>>;
  changes: EventTarget;
  authenticated(): Promise<void>;
  subscribeAgent?(send: (event: AgentEvent) => void): (() => void) | undefined;
  trace?(command: string, decision: "accepted" | "refused", outcome: number): Promise<void>;
  now?: () => number;
}) {
  const app = loopbackApp(origin);
  app.use("*", async (c, next) => {
    await next();
    c.header(
      "Content-Security-Policy",
      [
        "default-src 'none'",
        "frame-ancestors 'none'",
        "form-action 'none'",
        "base-uri 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "font-src 'self'",
        "connect-src 'self'",
        "img-src 'self' data:",
        `frame-src ${previewOrigin}`,
      ].join("; "),
    );
  });
  app.use("/api/commands/*", async (c, next) => {
    await next();
    if (c.req.method !== "POST" || !trace) return;
    const name = c.req.path.split("/")[3] ?? "";
    const status = c.res.status;
    const decision =
      [400, 401, 403, 409, 413, 415].includes(status) || !Object.hasOwn(commands, name)
        ? "refused"
        : "accepted";
    await trace(Object.hasOwn(commands, name) ? name : "unknown-command", decision, status);
  });
  app.use("/api/*", async (c, next) => {
    const requestOrigin = c.req.header("Origin");
    const agentPost = c.req.method === "POST" && c.req.path.startsWith("/api/commands/agent-");
    if ((agentPost || requestOrigin !== undefined) && requestOrigin !== origin) return c.body(null, 403);
    if (!matches(c.req.header("Authorization"), `Bearer ${token}`)) return c.body(null, 401);
    if (
      c.req.method === "POST" &&
      c.req.header("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json"
    ) {
      return c.body(null, 415);
    }
    await authenticated();
    await next();
  });
  app.use("/api/commands/*", (c, next) =>
    bodyLimit({
      maxSize: c.req.path === "/api/commands/script-write" ? maxDocumentBytes + 4096 : 4096,
      onError: (c) => c.json({ code: "invalid-input", message: "Command input is too large." }, 413),
    })(c, next),
  );
  app.get("/api/commands", (c) =>
    c.json(
      Object.entries(commands).map(([name, { inputSchema, description, effects }]) => ({
        name,
        description,
        effects,
        inputSchema: z.toJSONSchema(inputSchema),
      })),
    ),
  );
  const approvals = new Map<string, { request: string; revision: string; expires: number }>();
  for (const [name, command] of Object.entries(commands)) {
    app.post(`/api/commands/${name}`, async (c) => {
      const approval = c.req.header("X-Studio-Approval");
      const pending = approval ? approvals.get(approval) : undefined;
      if (approval) approvals.delete(approval);
      const input = command.inputSchema.safeParse(await c.req.json().catch(() => undefined));
      if (!input.success)
        return c.json({ code: "invalid-input", message: "Invalid command input." }, 400);
      const confirms = command.requiresApproval || command.effects.includes("write-project-files");
      const request = confirms
        ? createHash("sha256").update(JSON.stringify([name, input.data])).digest("hex")
        : "";
      if (approval) {
        if (!confirms || pending?.request !== request || pending.expires <= now()) {
          return c.json({ code: "conflict", message: "Approval expired or changed. Submit again." }, 409);
        }
      }
      let summary: string | undefined;
      let preview: unknown;
      try {
        if (!confirms) return Response.json(await command.run(input.data));
        return Response.json(await command.run(input.data, {
          approvedRevision: pending?.revision,
          expiresAt: pending?.expires,
          confirm: async (message, details) => {
            summary = message;
            preview = details;
            return pending !== undefined;
          },
        }));
      } catch (error) {
        if (error instanceof CommandError) {
          const status = {
            "invalid-input": 400,
            "not-found": 404,
            forbidden: 403,
            "check-failed": 422,
            "invalid-bake": 422,
            "missing-bake": 422,
            "oversized-bake": 422,
            "stale-bake": 422,
            "confirmation-required": 409,
            conflict: 409,
            "provider-failed": 502,
            "provider-outcome-uncertain": 502,
            cancelled: 409,
            internal: 500,
          } as const;
          const revision = error.details?.currentRevision;
          if (error.code === "confirmation-required" && summary && revision) {
            const approval = randomBytes(32).toString("base64url");
            const oldest = approvals.keys().next().value;
            if (approvals.size >= 32 && oldest) approvals.delete(oldest);
            approvals.set(approval, { request, revision, expires: now() + 120_000 });
            return c.json({ code: error.code, message: summary, approval, preview }, 409);
          }
          return c.json({ code: error.code, message: error.message }, status[error.code]);
        }
        return c.json(
          {
            code: "internal",
            message: "Studio could not complete the command.",
          },
          500,
        );
      }
    });
  }
  app.all("/api/commands/*", (c) =>
    c.json({ code: "unknown-command", message: "Unknown Studio command." }, 404),
  );
  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      if (c.req.query("agent") === "1") {
        const queue: string[] = [];
        let size = 0;
        let wake: (() => void) | undefined;
        let overflow = false;
        const unsubscribe = subscribeAgent?.((event) => {
          if (overflow || stream.aborted) return;
          const data = JSON.stringify(event);
          size += Buffer.byteLength(data);
          if (size > 2 * 1024 * 1024 || queue.length >= 4096) {
            overflow = true;
            stream.abort();
          } else {
            queue.push(data);
            wake?.();
          }
        });
        if (!unsubscribe) {
          await stream.writeSSE({ event: "unavailable", data: "{}" });
          return;
        }
        stream.onAbort(() => {
          unsubscribe();
          wake?.();
        });
        // A server-side write also detects clients that closed an otherwise idle stream.
        const heartbeat = setInterval(() => wake?.(), 5000);
        try {
          while (!stream.aborted && !overflow) {
            if (!queue.length) {
              await new Promise<void>((resolve) => { wake = resolve; });
              wake = undefined;
            }
            if (stream.aborted) break;
            if (!queue.length) await stream.writeSSE({ event: "heartbeat", data: "{}" });
            const events = queue.splice(0);
            size = 0;
            for (const data of events) await stream.writeSSE({ event: "agent", data });
          }
        } finally {
          clearInterval(heartbeat);
          unsubscribe();
        }
        return;
      }
      const pending = new Set<string>();
      let notify: (() => void) | undefined;
      const changed = (event: Event) => {
        pending.add(event.type);
        notify?.();
      };
      changes.addEventListener("change", changed);
      changes.addEventListener("comments", changed);
      stream.onAbort(() => notify?.());
      try {
        await stream.writeSSE({ event: "change", data: "{}" });
        while (!stream.aborted) {
          if (!pending.size)
            await new Promise<void>((resolve) => {
              notify = resolve;
            });
          notify = undefined;
          if (stream.aborted) break;
          const events = [...pending];
          pending.clear();
          for (const event of events) await stream.writeSSE({ event, data: "{}" });
        }
      } finally {
        changes.removeEventListener("change", changed);
        changes.removeEventListener("comments", changed);
      }
    }),
  );
  app.get("/", async (c) => sendFile(await publicFile(appDirectory, "index.html"), c.req.raw));
  app.get("/assets/*", async (c) =>
    sendFile(await publicFile(appDirectory, c.req.path.slice(1)), c.req.raw),
  );
  return app;
}

export function createPreviewApp({
  origin,
  studioOrigin,
  capability,
  project,
  bundle,
  playerStyleHash,
}: {
  origin: string;
  studioOrigin: string;
  capability: string;
  project: string;
  bundle(id: string): string | undefined;
  playerStyleHash?: string;
}) {
  const app = loopbackApp(origin);
  app.use("*", async (c, next) => {
    if (!matches(c.req.path.split("/")[1], capability)) return c.body(null, 404);
    await next();
    c.header("Cross-Origin-Resource-Policy", "same-origin");
    c.header(
      "Content-Security-Policy",
      [
        "default-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        `frame-ancestors ${studioOrigin}`,
        "script-src 'self'",
        `style-src 'self'${playerStyleHash ? ` 'sha256-${playerStyleHash}'` : ""}`,
        "img-src 'self' data: blob:",
        "font-src 'self' data: blob:",
        "media-src 'self' blob: data:",
        "connect-src 'self'",
        "worker-src 'self' blob:",
      ].join("; "),
    );
  });
  app.get("/:capability/bundle/:id/*", async (c) => {
    const root = bundle(c.req.param("id"));
    if (!root) return c.body(null, 404);
    const path = decodePath(c.req.path.split("/").slice(4).join("/"));
    if (path === "") {
      const css = await stat(join(root, "bundle.css")).then(
        () => '<link rel="stylesheet" href="./bundle.css">',
        () => "",
      );
      return c.html(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="studio-origin" content="${studioOrigin}"><title>Video preview</title><link rel="stylesheet" href="./preview.css">${css}</head><body><main id="root" aria-label="Video preview"></main><script src="./bundle.js"></script></body></html>`,
      );
    }
    if (path === "index.html") return c.body(null, 404);
    return sendFile(path === undefined ? undefined : await publicFile(root, path), c.req.raw);
  });
  app.get("/:capability/*", async (c) => {
    const path = decodePath(c.req.path.split("/").slice(2).join("/"));
    const root = path?.match(/^(assets|library|videos\/[a-zA-Z0-9\u4e00-\u9fff-]+\/audio)\/(.+)$/);
    if (!root) return c.body(null, 404);
    const strictlyLocal = root[1] === "library" && /^sfx[/\\]/i.test(root[2]);
    return sendFile(await publicFile(join(project, root[1]), root[2], project, strictlyLocal), c.req.raw, strictlyLocal);
  });
  return app;
}

function decodePath(path: string) {
  try {
    return decodeURIComponent(path);
  } catch {
    return;
  }
}
