import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createPhysicsBake } from "../domain/physics-bake.js";
import { NodePhysicsBakes } from "./node-physics-bakes.js";

const bakes = new NodePhysicsBakes();
const video = { id: "demo", fps: 30, durationInFrames: 2 };
const asset = "videos/demo/physics/main.mdsb";
let root: string;
let physics: string;
let bundle: string;
let target: { projectRoot: string; videoSlug: string; simulation: string };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mds-stage-"));
  target = { projectRoot: root, videoSlug: "demo", simulation: "main" };
  physics = join(root, "videos/demo/physics");
  bundle = join(root, "bundle");
  await mkdir(physics, { recursive: true });
  await writeFile(
    join(physics, "main.json"),
    JSON.stringify({
      source: "world.mjs",
      seed: 1,
      fps: 30,
      stepsPerFrame: 2,
      frameCount: 2,
    }),
  );
  await writeFile(join(physics, "world.mjs"), 'throw new Error("must not execute");');
});

afterEach(async () => rm(root, { recursive: true, force: true }));

it("stages exactly the validated bytes and keeps the copy after a project edit", async () => {
  const {
    source: { fingerprint },
  } = await bakes.prepare(target);
  const { bytes } = createPhysicsBake(2, 1, fingerprint, "b".repeat(64));
  await writeFile(join(root, asset), bytes);
  expect(await bakes.stage(root, video, bundle)).toEqual([
    { simulation: "main", path: asset, fingerprint },
  ]);
  await writeFile(join(root, asset), "replacement");
  expect(await readFile(join(bundle, asset))).toEqual(Buffer.from(bytes));
  await expect(readFile(join(bundle, "videos/demo/physics/world.mjs"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("reports a missing bake before the video executes", async () => {
  await expect(bakes.stage(root, video, bundle)).rejects.toMatchObject({ code: "missing-bake" });
});

it("reports an invalid bake before the video executes", async () => {
  await writeFile(join(root, asset), "bad bake");
  await expect(bakes.stage(root, video, bundle)).rejects.toMatchObject({ code: "invalid-bake" });
});

it("reports source changes as stale even if the existing bake is well formed", async () => {
  const {
    source: { fingerprint },
  } = await bakes.prepare(target);
  const { bytes } = createPhysicsBake(2, 1, fingerprint, "b".repeat(64));
  await writeFile(join(root, asset), bytes);
  await writeFile(join(physics, "world.mjs"), "throw new Error('changed');");
  await expect(bakes.stage(root, video, bundle)).rejects.toMatchObject({ code: "stale-bake" });
});

it("stages a committed bake after a CRLF checkout of the simulation and its dependencies", async () => {
  const world = 'import "./dependency.mjs";\nthrow new Error("must not execute");\n';
  const dependency = "export const value = 2;\nexport const other = 3;\n";
  const manifest = JSON.stringify(
    {
      source: "world.mjs",
      dependencies: ["dependency.mjs"],
      seed: 1,
      fps: 30,
      stepsPerFrame: 2,
      frameCount: 2,
    },
    null,
    2,
  );
  const inputs = [
    ["world.mjs", world],
    ["dependency.mjs", dependency],
    ["main.json", manifest],
  ];
  for (const [file, text] of inputs) await writeFile(join(physics, file), text);
  const {
    source: { fingerprint },
  } = await bakes.prepare(target);
  const { bytes } = createPhysicsBake(2, 1, fingerprint, "b".repeat(64));
  await writeFile(join(root, asset), bytes);
  for (const [file, text] of inputs)
    await writeFile(join(physics, file), text.replaceAll("\n", "\r\n"));
  expect(await bakes.stage(root, video, bundle)).toEqual([
    { simulation: "main", path: asset, fingerprint },
  ]);
  expect(await readFile(join(bundle, asset))).toEqual(Buffer.from(bytes));
});

it.each([
  [{ ...video, fps: 24 }, /30 fps.*24 fps/],
  [{ ...video, durationInFrames: 3 }, /bake frame count \(2\).*video frame count \(3\)/],
  [{ ...video, durationInFrames: 1 }, /bake frame count \(2\).*video frame count \(1\)/],
] as const)("reports a bake as stale when video timing is %j", async (timing, message) => {
  const {
    source: { fingerprint },
  } = await bakes.prepare(target);
  const { bytes } = createPhysicsBake(2, 1, fingerprint, "b".repeat(64));
  await writeFile(join(root, asset), bytes);
  await expect(bakes.stage(root, timing, bundle)).rejects.toMatchObject({
    code: "stale-bake",
    message: expect.stringMatching(message),
  });
  await expect(readFile(join(bundle, asset))).rejects.toMatchObject({ code: "ENOENT" });
});
