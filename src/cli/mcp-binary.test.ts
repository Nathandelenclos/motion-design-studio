import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { build } from "tsdown";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import buildConfig from "../../tsdown.config.js";

const initialize = {
  jsonrpc: "2.0",
  id: 0,
  method: "initialize",
  params: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test-client", version: "0.0.0" },
  },
};

const request = (id: number, method: string, params = {}) => ({
  jsonrpc: "2.0",
  id,
  method,
  params,
});

let fixture: string;
let project: string;
let binary: string;

beforeAll(async () => {
  fixture = await mkdtemp(join(tmpdir(), "mds-mcp-binary-"));
  project = join(fixture, "project");
  await symlink(join(process.cwd(), "node_modules"), join(fixture, "node_modules"), "junction");
  await mkdir(join(project, "videos", "demo"), { recursive: true });
  await writeFile(join(project, "motion.json"), "{}");
  await writeFile(
    join(project, "videos", "demo", "script.json"),
    JSON.stringify({
      $schema: "../../.schemas/script.json",
      scenes: [{
        id: "intro",
        narration: "A fixture narration",
        intent: "Introduce the project.",
        targetDurationSeconds: 2,
        visualNotes: "Show a title.",
      }],
    }),
  );
  const outDir = join(fixture, "dist");
  await build({ ...buildConfig[0], config: false, outDir, logLevel: "silent" });
  binary = join(outDir, "main.mjs");
}, 20_000);

afterAll(async () => {
  if (fixture) await rm(fixture, { recursive: true, force: true });
});

async function exchange(cwd: string, args: string[], requests: unknown[]) {
  const child = spawn(process.execPath, [binary, "mcp", ...args], {
    cwd,
    env: { OPENAI_API_KEY: "fake-key-for-mcp-test" },
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 5000,
  });
  const stdout: string[] = [];
  const stderr: string[] = [];
  const inputErrors: Error[] = [];
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => stdout.push(chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => stderr.push(chunk));
  child.stdin.on("error", (error) => inputErrors.push(error));
  const closed = once(child, "close");
  child.stdin.end(requests.map((message) => `${JSON.stringify(message)}\n`).join(""));
  const [code, signal] = await closed;
  expect(signal).toBeNull();
  expect(inputErrors).toEqual([]);
  const out = stdout.join("");
  const err = stderr.join("");
  expect(out + err).not.toContain("fake-key-for-mcp-test");
  return {
    code,
    responses: out.split("\n").filter(Boolean).map((line) => JSON.parse(line)),
    stderr: err,
  };
}

describe("built MCP CLI", () => {
  it("uses explicit project and allowlist paths and sends the call audit to stderr", async () => {
    const allowlist = join(fixture, "allowlist.json");
    await writeFile(allowlist, '["script"]');
    const result = await exchange(fixture, ["--project", project, "--allowlist", allowlist], [
      initialize,
      request(1, "tools/list"),
      request(2, "tools/call", { name: "script", arguments: { videoSlug: "demo" } }),
    ]);
    expect(result.code).toBe(0);
    expect(result.responses).toHaveLength(3);
    expect(result.responses).toContainEqual(expect.objectContaining({
      id: 1,
      result: { tools: [expect.objectContaining({ name: "script" })] },
    }));
    expect(result.responses).toContainEqual(expect.objectContaining({
      id: 2,
      result: expect.objectContaining({
        structuredContent: expect.objectContaining({
          scenes: [expect.objectContaining({ narration: "A fixture narration" })],
        }),
      }),
    }));
    const audit = result.stderr.trim().split("\n").map((line) => JSON.parse(line));
    expect(audit).toEqual([
      expect.objectContaining({ entryPoint: "mcp", command: "script", outcome: "succeeded" }),
    ]);
    expect(result.stderr).not.toContain("A fixture narration");
  });

  it("uses the current directory when no project is specified", async () => {
    const result = await exchange(project, [], [initialize, request(1, "tools/list")]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.responses).toContainEqual(expect.objectContaining({
      id: 1,
      result: { tools: [expect.objectContaining({ name: "script" }), expect.objectContaining({ name: "costs" })] },
    }));
  });

  it("returns exit 1 and a stderr diagnostic if the project cannot be opened", async () => {
    const result = await exchange(fixture, ["--project", join(fixture, "missing")], []);
    expect(result).toMatchObject({ code: 1, responses: [], stderr: expect.stringContaining("motion.json") });
  });

  it("rejects a 70 KiB tool argument and answers later requests", async () => {
    const result = await exchange(project, [], [
      initialize,
      request(1, "tools/call", { name: "script", arguments: { videoSlug: "a".repeat(70 * 1024) } }),
      request(2, "ping"),
    ]);
    expect(result.code).toBe(0);
    expect(result.responses).toContainEqual(expect.objectContaining({
      id: 1,
      result: expect.objectContaining({
        isError: true,
        content: [{ type: "text", text: expect.stringContaining("invalid-input") }],
      }),
    }));
    expect(result.responses).toContainEqual(expect.objectContaining({ id: 2, result: {} }));
  });

  it("reports oversized frames on stderr and still sends queued responses", async () => {
    const result = await exchange(project, [], [
      initialize,
      request(1, "tools/call", { name: "costs" }),
      request(2, "tools/call", { name: "script", arguments: { videoSlug: "a".repeat(1024 * 1024) } }),
      request(3, "ping"),
    ]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("MCP message exceeds 1 MiB.");
    expect(result.responses.map(({ id }) => id).sort()).toEqual([0, 1, 3]);
  });

  it("answers each request in a pipeline larger than 64 KiB", async () => {
    const requests = Array.from({ length: 1500 }, (_, index) => request(index + 1, "ping"));
    expect(Buffer.byteLength(JSON.stringify(requests))).toBeGreaterThan(64 * 1024);
    const result = await exchange(project, [], [initialize, ...requests]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.responses.map(({ id }) => id).sort((a, b) => a - b)).toEqual([
      0, ...requests.map(({ id }) => id),
    ]);
  });
});
