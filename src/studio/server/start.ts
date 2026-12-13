import { createHash, randomBytes, randomUUID } from "node:crypto";
import { copyFile, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve, type ServerType } from "@hono/node-server";
import { composeStudio, previewBundler, type GuardedRenderJobRenderer } from "../../catalog/compose.js";
import { createPreviewApp, createStudioApp } from "./apps.js";
import { PreviewBundles } from "./preview-bundles.js";
import { createStartFile } from "./start-file.js";

type Fetch = (request: Request) => Response | Promise<Response>;
const beside = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export async function listenOnLoopback() {
  let fetch: Fetch = () => new Response(null, { status: 503 });
  let server: ServerType;
  const pending = new Set<Promise<Response>>();
  const { address, port } = await new Promise<{ address: string; port: number }>(
    (resolve, reject) => {
      server = serve(
        {
          hostname: "127.0.0.1",
          port: 0,
          async fetch(request) {
            const response = Promise.resolve(fetch(request));
            pending.add(response);
            try {
              return await response;
            } finally {
              pending.delete(response);
            }
          },
        },
        (info) => resolve(info),
      );
      server.once("error", reject);
    },
  );
  return {
    address,
    origin: `http://${address}:${port}`,
    route(handler: Fetch) {
      fetch = handler;
    },
    async close() {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      if ("closeAllConnections" in server) server.closeAllConnections();
      await closed;
      // Socket teardown does not cancel handlers already writing to the project.
      await Promise.allSettled(pending);
    },
  };
}

export async function startStudio(
  project: string,
  configuration = join(homedir(), ".motion-design-studio"),
  renderer?: GuardedRenderJobRenderer,
) {
  const root = await realpath(project);
  if (!(await stat(join(root, "motion.json")).catch(() => undefined))?.isFile()) {
    throw new Error("Run Studio from a motion-design-studio project.");
  }
  const work = await mkdtemp(join(tmpdir(), "mds-studio-"));
  const controller = new AbortController();
  const changes = new EventTarget();
  const invocation = randomUUID();
  const token = randomBytes(32).toString("base64url");
  const capability = randomBytes(32).toString("base64url");
  let studio: Awaited<ReturnType<typeof listenOnLoopback>> | undefined;
  let preview: Awaited<ReturnType<typeof listenOnLoopback>> | undefined;
  let start: Awaited<ReturnType<typeof createStartFile>> | undefined;
  let bundles: PreviewBundles | undefined;
  let agent: ReturnType<typeof composeStudio>["agent"] | undefined;
  let renderQueue: ReturnType<typeof composeStudio>["renderQueue"];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closing: Promise<void> | undefined;

  const close = () =>
    (closing ??= (async () => {
      clearTimeout(timer);
      controller.abort();
      await Promise.all([renderQueue?.shutdown(), agent?.close(), studio?.close(), preview?.close()]);
      await bundles?.settled();
      await Promise.all([start?.remove(), rm(work, { recursive: true, force: true })]);
    })());

  try {
    studio = await listenOnLoopback();
    preview = await listenOnLoopback();
    const bundler = previewBundler(root, beside("./preview.mjs"), beside("./runtime.mjs"));
    bundles = new PreviewBundles(
      work,
      `${preview.origin}/${capability}`,
      async (video, directory) => {
        await bundler.build(video, directory);
        await copyFile(beside("./preview.css"), join(directory, "public", "preview.css"));
      },
    );
    const { commands, watch, record, agent: studioAgent, renderQueue: launchQueue, renderEvents } = composeStudio(
      root,
      configuration,
      bundles.prepare.bind(bundles),
      {
        token, previewCapability: capability, mcpCli: beside("./main.mjs"),
        audit: (session, decision) => console.error(JSON.stringify({
          time: new Date().toISOString(), entryPoint: "studio-agent", session, decision,
        })),
      },
      undefined,
      renderer && { renderer },
    );
    agent = studioAgent;
    renderQueue = launchQueue;
    start = await createStartFile(studio.origin, token);
    const { Internals } = await import("remotion");
    // Match the exact stylesheet injected by the pinned Player.
    const playerStyleHash = createHash("sha256")
      .update(Internals.CSSUtils.makeDefaultPreviewCSS(".__remotion-player", "#fff"))
      .digest("base64");
    preview.route(
      createPreviewApp({
        origin: preview.origin,
        studioOrigin: studio.origin,
        project: root,
        capability,
        playerStyleHash,
        bundle: bundles.directory.bind(bundles),
      }).fetch,
    );
    studio.route(
      createStudioApp({
        origin: studio.origin,
        previewOrigin: preview.origin,
        token,
        commands,
        changes,
        appDirectory: beside("./studio"),
        authenticated: start.remove,
        subscribeAgent: agent.subscribe.bind(agent),
        signal: controller.signal,
        renderEvents,
        async trace(command, decision, outcome, invocationId) {
          if (launchQueue || command !== "render-start") {
            await record({ invocation: invocationId ?? invocation, command, decision, outcome });
          }
        },
      }).fetch,
    );
    watch((change) => {
      if (change === "comments") {
        changes.dispatchEvent(new Event("comments"));
        return;
      }
      if (change === "scene") bundles?.invalidate();
      clearTimeout(timer);
      timer = setTimeout(() => changes.dispatchEvent(new Event("change")), 80);
    }, controller.signal);
    return { origin: studio.origin, startFile: start.path, close };
  } catch (error) {
    await close();
    throw error;
  }
}
