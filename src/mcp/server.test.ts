import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { commands } from "../catalog/compose.js";
import { createMcpServer, studioAgentReads } from "./server.js";

const script = {
  $schema: "../../.schemas/script.json",
  scenes: [
    {
      id: "intro",
      narration: "Welcome",
      intent: "Introduce the project.",
      targetDurationSeconds: 3,
      visualNotes: "Fade in the title.",
    },
  ],
};

let fixture: string;
let project: string;
let scriptPath: string;
let client: Client;
let server: Awaited<ReturnType<typeof createMcpServer>> | undefined;
const audit = vi.fn();

beforeEach(async () => {
  vi.clearAllMocks();
  fixture = await mkdtemp(join(tmpdir(), "mds-mcp-"));
  project = join(fixture, "project");
  scriptPath = join(project, "videos", "demo", "script.json");
  await mkdir(join(project, "videos", "demo"), { recursive: true });
  await writeFile(join(project, "motion.json"), "{}");
  await writeFile(scriptPath, JSON.stringify(script));
  client = new Client({ name: "test-client", version: "0.0.0" });
});

afterEach(async () => {
  await client.close();
  await server?.close();
  server = undefined;
  await rm(fixture, { recursive: true, force: true });
});

async function connect(allowlistFile?: string, studioAgentReads?: Parameters<typeof createMcpServer>[0]["studioAgentReads"]) {
  server = await createMcpServer({ project, allowlistFile, studioAgentReads, audit });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
}

describe("project MCP server", () => {
  it("uses the catalog's input and output schemas for the readable tools", async () => {
    await connect();
    const { tools } = await client.listTools();
    expect(tools).toEqual(
      [commands.status, commands.script, commands.costs].map((command) => ({
        name: command.name,
        description: command.description,
        inputSchema: z.toJSONSchema(command.inputSchema, { io: "input" }),
        outputSchema: { ...z.toJSONSchema(command.outputSchema), type: "object" },
      })),
    );
  });

  it("uses the same narrowed Studio agent reads for discovery and direct dispatch", async () => {
    await connect(undefined, ["script"]);
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(["script"]);
    for (const name of ["status", "costs", "render", "check", "agent-start"]) {
      expect(await client.callTool({ name })).toMatchObject({
        isError: true, content: [{ type: "text", text: expect.stringContaining("unknown-command") }],
      });
    }
  });

  it("denies discovery and dispatch when the Studio agent read list is empty", async () => {
    await connect(undefined, []);
    expect((await client.listTools()).tools).toEqual([]);
    const result = await client.callTool({ name: "script", arguments: { videoSlug: "demo" } });
    expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("unknown-command") }] });
    expect(result).not.toHaveProperty("structuredContent");
  });

  it("keeps paid voice generation outside the Studio agent allowlist", async () => {
    expect(studioAgentReads).not.toContain("voice");
    await connect(undefined, [...studioAgentReads]);
    expect((await client.listTools()).tools.map(({ name }) => name)).not.toContain("voice");
    const result = await client.callTool({ name: "voice", arguments: { videoSlug: "demo" } });
    expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("unknown-command") }] });
  });

  it("reports status through the read catalog", async () => {
    await connect();
    expect(await client.callTool({ name: "status", arguments: { videoSlug: "demo" } })).toMatchObject({
      structuredContent: {
        videoSlug: "demo",
        steps: expect.arrayContaining([
          expect.objectContaining({ step: "script", state: "fresh" }),
          expect.objectContaining({ step: "render", state: "missing" }),
        ]),
      },
    });
  });

  it("refuses a status request outside the project without returning project data", async () => {
    await connect();
    const result = await client.callTool({ name: "status", arguments: { videoSlug: "../outside" } });
    expect(result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: expect.stringContaining("invalid-input") }],
    });
    expect(result).not.toHaveProperty("structuredContent");
  });

  it("rejects renderer options on the status tool", async () => {
    await connect();
    const result = await client.callTool({ name: "status", arguments: { videoSlug: "demo", subtitles: "burn" } });
    expect(result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: expect.stringContaining("invalid-input") }],
    });
    expect(result).not.toHaveProperty("structuredContent");
  });

  it("returns catalog results as structured content with matching JSON text", async () => {
    await connect();
    const result = await client.callTool({ name: "script", arguments: { videoSlug: "demo" } });
    expect(result).toEqual({
      structuredContent: script,
      content: [{ type: "text", text: JSON.stringify(script) }],
    });
  });

  it("reports the project's cost totals", async () => {
    await connect();
    expect(await client.callTool({ name: "costs" })).toMatchObject({
      structuredContent: { total: 0, reserved: 0 },
    });
  });

  it("records the script call outcome without including project text", async () => {
    await connect();
    await client.callTool({ name: "script", arguments: { videoSlug: "demo" } });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ entryPoint: "mcp", command: "script", outcome: "succeeded" }),
    );
    expect(JSON.stringify(audit.mock.calls)).not.toContain("Welcome");
  });

  it("returns the revision of the validated script snapshot", async () => {
    const contents = JSON.stringify(script);
    const source = `{"$schema":"/outside/private.json",${contents.slice(1)}`;
    await writeFile(scriptPath, source);
    await connect();
    const revision = createHash("sha256").update(source).digest("hex");
    const result = await client.callTool({
      name: "script",
      arguments: { videoSlug: "demo", withRevision: true },
    });
    expect(result).toMatchObject({
      structuredContent: { path: "videos/demo/script.json", revision, contents },
    });
  });

  it.each(["init", "costs-settle", "spending-grant", "spending-log", "bake", "render", "check", "voice", "keys", "script-write", "theme-write"])(
    "denies a direct call to %s",
    async (name) => {
      await connect();
      expect(await client.callTool({ name })).toMatchObject({
        isError: true,
        content: [{ type: "text", text: expect.stringContaining("unknown-command") }],
      });
    },
  );

  it.each([{ maxCost: 1 }, { projectRoot: "/outside/private" }, { videoSlug: "../outside" }])(
    "rejects invalid or reserved arguments without running the script command",
    async (argumentsOverride) => {
      await connect();
      const run = vi.spyOn(commands.script, "run");
      try {
        expect(
          await client.callTool({
            name: "script",
            arguments: { videoSlug: "demo", ...argumentsOverride },
          }),
        ).toMatchObject({
          isError: true,
          content: [{ type: "text", text: expect.stringContaining("invalid-input") }],
        });
        expect(run).not.toHaveBeenCalled();
        expect(JSON.stringify(audit.mock.calls)).not.toContain("/outside/private");
      } finally {
        run.mockRestore();
      }
    },
  );

  it("uses the external allowlist for discovery and dispatch", async () => {
    const allowed = join(fixture, "allowed.json");
    await writeFile(allowed, JSON.stringify(["costs"]));
    await connect(allowed);
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(["costs"]);
    expect(await client.callTool({ name: "costs" })).toMatchObject({
      structuredContent: { total: 0 },
    });
    const denied = await client.callTool({ name: "script", arguments: { videoSlug: "demo" } });
    expect(denied).toMatchObject({ isError: true });
    expect(JSON.stringify(denied)).not.toContain(script.scenes[0].narration);
  });

  it.each(["render", "check"])("refuses an allowlist that tries to grant %s", async (command) => {
    const allowed = join(fixture, "allowed.json");
    await writeFile(allowed, JSON.stringify([command]));
    await expect(connect(allowed)).rejects.toThrow("unavailable command");
  });

  it("allows an empty list to disable every tool", async () => {
    const allowed = join(fixture, "allowed.json");
    await writeFile(allowed, "[]");
    await connect(allowed);
    expect((await client.listTools()).tools).toEqual([]);
    expect(await client.callTool({ name: "costs" })).toMatchObject({ isError: true });
  });

  it("refuses a relative allowlist path", async () => {
    await expect(connect("allowed.json")).rejects.toThrow("absolute MCP allowlist path");
  });

  it.each(["malformed JSON", `["costs"]${" ".repeat(4096)}`])(
    "refuses invalid allowlist contents",
    async (contents) => {
      const allowed = join(fixture, "allowed.json");
      await writeFile(allowed, contents);
      await expect(connect(allowed)).rejects.toThrow("UTF-8 JSON file");
    },
  );

  it("refuses project-owned allowlists, including an external symlink to one", async () => {
    const inside = join(project, "allowed.json");
    const outside = join(fixture, "allowed.json");
    await writeFile(inside, JSON.stringify(["costs"]));
    await symlink(inside, outside);
    await expect(connect(inside)).rejects.toThrow("outside the project");
    await expect(connect(outside)).rejects.toThrow("outside the project");
  });

  it("refuses to start outside an existing project", async () => {
    await expect(createMcpServer({ project: fixture, audit })).rejects.toThrow("motion.json");
  });

  it("refuses an external script symlink without returning its target", async () => {
    const outside = join(fixture, "private-script.json");
    await writeFile(outside, JSON.stringify(script));
    await rm(scriptPath);
    await symlink(outside, scriptPath);
    await connect();
    const result = await client.callTool({ name: "script", arguments: { videoSlug: "demo" } });
    expect(result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: expect.stringContaining("forbidden") }],
    });
    expect(JSON.stringify(result)).not.toContain(outside);
    expect(JSON.stringify(result)).not.toContain("Welcome");
  });

  it.each([false, true])("hides untrusted field names with withRevision=%s", async (withRevision) => {
    const canary = "fake-provider-key";
    await writeFile(scriptPath, JSON.stringify({ ...script, [canary]: true }));
    await connect();
    const result = await client.callTool({
      name: "script",
      arguments: { videoSlug: "demo", withRevision },
    });
    expect(result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: expect.stringContaining("check-failed") }],
    });
    expect(JSON.stringify(result)).not.toContain(canary);
    expect(JSON.stringify(audit.mock.calls)).not.toContain(canary);
  });

  it.each([false, true])("rejects absolute script schema paths with withRevision=%s", async (withRevision) => {
    const outside = join(fixture, "private-schema.json");
    await writeFile(scriptPath, JSON.stringify({ ...script, $schema: outside }));
    await connect();
    const result = await client.callTool({
      name: "script",
      arguments: { videoSlug: "demo", withRevision },
    });
    expect(result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: expect.stringContaining("forbidden") }],
    });
    expect(JSON.stringify(result)).not.toContain(outside);
  });

  it("does not return a schema reference that resolves outside the project", async () => {
    await writeFile(join(fixture, "private-schema.json"), "{}");
    await mkdir(join(project, ".schemas"));
    await symlink(join(fixture, "private-schema.json"), join(project, ".schemas", "script.json"));
    await connect();
    expect(await client.callTool({ name: "script", arguments: { videoSlug: "demo" } })).toMatchObject({
      isError: true,
      content: [{ type: "text", text: expect.stringContaining("forbidden") }],
    });
  });

  it("writes newline-delimited protocol responses to stdio", async () => {
    server = await createMcpServer({ project, audit });
    const input = new PassThrough();
    const output = new PassThrough();
    await server.connect(new StdioServerTransport(input, output));
    const response = new Promise<string>((resolve) => {
      output.once("data", (chunk: Buffer) => resolve(chunk.toString("utf8")));
    });
    const initialize = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test-client", version: "0.0.0" },
      },
    };
    input.write(`${JSON.stringify(initialize)}\n`);
    const line = await response;
    expect(line.endsWith("\n")).toBe(true);
    expect(JSON.parse(line)).toMatchObject({
      id: 1,
      result: { capabilities: { tools: {} } },
    });
  });
});
