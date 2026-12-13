import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands } from "../catalog/compose.js";
import { runCli } from "./run.js";

const source = `import { size } from "./size.mjs";
export default ({ random, inputs }) => ({ gravity: [0, -9.81, 0], bodies: [
  { type: "fixed", position: [0, -1, 0], collider: { type: "box", halfExtents: [10, 0.5, 10] } },
  { type: "dynamic", position: [random(), inputs.height, 0], collider: { type: "sphere", radius: size } }
] });`;

let projectRoot: string;
let physics: string;
const output = { log: vi.fn(), error: vi.fn() };
const run = (...args: string[]) => runCli(["bake", "demo", "--json", ...args], output, projectRoot);

beforeEach(async () => {
  vi.clearAllMocks();
  projectRoot = await mkdtemp(join(tmpdir(), "mds-bake-"));
  physics = join(projectRoot, "videos", "demo", "physics");
  await mkdir(physics, { recursive: true });
  await writeFile(
    join(physics, "main.json"),
    JSON.stringify({
      source: "scene.mjs",
      dependencies: ["size.mjs"],
      inputs: { height: 2 },
      seed: 42,
      fps: 30,
      stepsPerFrame: 2,
      frameCount: 121,
    }),
  );
  await writeFile(join(physics, "scene.mjs"), source);
  await writeFile(join(physics, "size.mjs"), "export const size = 0.25;");
});

afterEach(async () => rm(projectRoot, { recursive: true, force: true }));

describe("bake command", () => {
  it("bakes the same bytes across runs", async () => {
    expect(await run()).toBe(0);
    const path = join(physics, "main.mdsb");
    const first = await readFile(path);
    const { fingerprint, revision, bakeKey } = JSON.parse(output.log.mock.lastCall?.[0]);
    expect(revision).toBe("909293a6728225ec5071277238bc14909c50f16a52870239e3cda18fc42913f8");
    expect(bakeKey).not.toBe(fingerprint);
    expect(await run("--expected-revision", revision)).toBe(0);
    expect(await readFile(path)).toEqual(first);
  });

  it("bakes with the current bytes of a declared dependency", async () => {
    expect(await run()).toBe(0);
    const path = join(physics, "main.mdsb");
    const first = await readFile(path);
    const { fingerprint, revision } = JSON.parse(output.log.mock.lastCall?.[0]);
    await writeFile(join(physics, "size.mjs"), "export const size = 0.5;");
    const changed = await commands.bake.prepare({ videoSlug: "demo" }, { projectRoot });
    expect(changed.fingerprint).not.toBe(fingerprint);
    expect(await run("--expected-revision", revision)).toBe(0);
    const next = await readFile(path);
    expect(next.subarray(80)).not.toEqual(first.subarray(80));
  });

  it("bakes a sphere coming to rest on a fixed collider", async () => {
    expect(await run()).toBe(0);
    const bytes = await readFile(join(physics, "main.mdsb"));
    const restingHeight = bytes.readFloatLE(80 + 120 * 56 + 28 + 4);
    expect(restingHeight).toBeCloseTo(-0.25, 2);
  });

  it("prepares without executing the source and refuses an unapproved overwrite", async () => {
    expect(await run()).toBe(0);
    const path = join(physics, "main.mdsb");
    const first = await readFile(path);
    await writeFile(join(physics, "scene.mjs"), 'throw new Error("must not execute");');
    expect(commands.bake.effects).toEqual(["write-project-files", "runs-code"]);
    expect(await commands.bake.prepare({ videoSlug: "demo" }, { projectRoot })).toMatchObject({
      path: "videos/demo/physics/main.mdsb",
      revision: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(await run()).toBe(1);
    expect(JSON.parse(output.error.mock.lastCall?.[0])).toMatchObject({
      code: "confirmation-required",
      details: { currentRevision: expect.stringMatching(/^[a-f0-9]{64}$/) },
    });
    expect(await readFile(path)).toEqual(first);
  });

  it("refuses an input symlink and leaves the bake absent", async () => {
    await rm(join(physics, "size.mjs"));
    await symlink(join(physics, "scene.mjs"), join(physics, "size.mjs"));
    expect(await run()).toBe(2);
    expect(JSON.parse(output.error.mock.lastCall?.[0])).toMatchObject({ code: "invalid-input" });
    await expect(readFile(join(physics, "main.mdsb"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("preserves a bake changed while waiting for overwrite confirmation", async () => {
    expect(await run()).toBe(0);
    const path = join(physics, "main.mdsb");
    const concurrent = Buffer.from("concurrent bake");
    const terminal = {
      stdinIsTTY: true,
      stdoutIsTTY: true,
      confirm: async () => {
        await writeFile(path, concurrent);
        return true;
      },
    };
    expect(
      await runCli(["bake", "demo", "--json"], output, { project: projectRoot, terminal }),
    ).toBe(1);
    expect(JSON.parse(output.error.mock.lastCall?.[0])).toMatchObject({ code: "conflict" });
    expect(await readFile(path)).toEqual(concurrent);
  });
});
