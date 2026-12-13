import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStudioApp, createPreviewApp } from "./apps.js";
import { createStartFile } from "./start-file.js";
import { z } from "zod";

const studio = "http://127.0.0.1:3100";
const preview = "http://127.0.0.1:3101";
const token = "test-studio-token";
const capability = "test-preview-capability";
const directories: string[] = [];

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe("Studio loopback access", () => {
  it("authenticates command discovery and dispatch through the same allowlist", async () => {
    const run = vi.fn(async () => ({ appearance: "dark" }));
    const authenticated = vi.fn(async () => {});
    const trace = vi.fn(async () => {});
    const app = createStudioApp({
      origin: studio,
      previewOrigin: preview,
      token,
      authenticated,
      trace,
      appDirectory: "/missing",
      changes: new EventTarget(),
      commands: {
        appearance: { inputSchema: z.strictObject({}), description: "Save appearance", effects: [], run },
      },
    });
    const authorization = `Bearer ${token}`;
    const fetch = (path: string, headers: HeadersInit, body?: string) =>
      app.request(studio + path, {
        method: body === undefined ? "GET" : "POST",
        headers,
        body,
      });
    expect((await fetch("/api/commands", { host: "localhost:3100", authorization })).status).toBe(
      403,
    );
    expect((await fetch("/api/commands", { host: "127.0.0.1:3100" })).status).toBe(401);
    expect(
      (
        await fetch("/api/commands", {
          host: "127.0.0.1:3100",
          authorization,
          origin: preview,
        })
      ).status,
    ).toBe(403);
    const headers = { host: "127.0.0.1:3100", authorization };
    const catalog = await fetch("/api/commands", headers);
    expect(await catalog.json()).toMatchObject([{ name: "appearance" }]);
    expect(catalog.headers.get("access-control-allow-origin")).toBeNull();
    expect((await fetch("/api/commands/appearance", headers, "{}")).status).toBe(415);
    const json = { ...headers, "content-type": "application/json" };
    expect((await fetch("/api/commands/render", json, "{}")).status).toBe(404);
    expect((await fetch("/api/commands/appearance", json, '{"appearance":"dark"}')).status).toBe(
      400,
    );
    expect(run).not.toHaveBeenCalled();
    expect(await (await fetch("/api/commands/appearance", json, "{}")).json()).toEqual({
      appearance: "dark",
    });
    expect(run).toHaveBeenCalledExactlyOnceWith({});
    expect(authenticated).toHaveBeenCalled();
    expect(trace).toHaveBeenCalledWith("unknown-command", "refused", 404);
    expect(trace).toHaveBeenCalledWith("appearance", "accepted", 200);
  });

  it("serves only capable preview files in the chosen origin with restrictive headers", async () => {
    const project = await mkdtemp(join(tmpdir(), "mds-access-"));
    directories.push(project);
    await mkdir(join(project, "assets"));
    await mkdir(join(project, "bundle"));
    await writeFile(join(project, "bundle", "entry.js"), "export {};");
    await writeFile(join(project, "assets", "asset.txt"), "asset");
    await writeFile(join(project, "private.txt"), "private");
    await symlink(join(project, "private.txt"), join(project, "assets", "outside.txt"));
    const app = createPreviewApp({
      origin: preview,
      studioOrigin: studio,
      capability,
      project,
      bundle: (id) => (id === "1" ? join(project, "bundle") : undefined),
    });
    const fetch = (path: string, host = "127.0.0.1:3101") =>
      app.request(preview + path, { headers: { host } });
    expect((await fetch(`/${capability}/bundle/1/entry.js`, "localhost:3101")).status).toBe(403);
    expect((await fetch("/bundle/1/entry.js")).status).toBe(404);
    expect((await fetch(`/${capability}/assets/outside.txt`)).status).toBe(404);
    expect((await fetch(`/${capability}/private.txt`)).status).toBe(404);
    expect((await fetch(`/${capability}/api/commands`)).status).toBe(404);
    expect(await (await fetch(`/${capability}/assets/asset.txt`)).text()).toBe("asset");
    const page = await fetch(`/${capability}/bundle/1/`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain(`frame-ancestors ${studio}`);
    expect(page.headers.get("content-security-policy")).not.toContain("unsafe-inline");
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    const script = await fetch(`/${capability}/bundle/1/entry.js`);
    expect(script.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(script.headers.get("cache-control")).toBe("no-store");
  });

  it("creates an owner-only launch file that can be removed repeatedly", async () => {
    const start = await createStartFile(studio, token);
    try {
      expect((await stat(start.path)).mode & 0o777).toBe(0o600);
      expect(await readFile(start.path, "utf8")).toContain(`${studio}/#${token}`);
    } finally {
      await start.remove();
    }
    await start.remove();
    await expect(stat(start.path)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
