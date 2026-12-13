import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { alignmentReceiptPath } from "../../narration/index.js";
import { readGenerationKey } from "../../shared/index.js";
import { renderArtifactsContract } from "../application/ports/render-artifacts.contract.js";
import { NodeRenderArtifacts } from "./node-render-artifacts.js";

renderArtifactsContract(new NodeRenderArtifacts());

it("fingerprints an alignment receipt only for its source audio", async () => {
  const root = await mkdtemp(join(tmpdir(), "mds-render-alignment-"));
  try {
    const audio = join(root, "videos/intro/audio/narration-intro.wav");
    await mkdir(dirname(audio), { recursive: true });
    const first = Buffer.from([1, 2]);
    await writeFile(audio, first);
    const artifacts = new NodeRenderArtifacts();
    const before = await artifacts.fingerprint(root, "intro");
    const digest = readGenerationKey(createHash("sha256").update(first).digest("hex"));
    const receipt = join(root, alignmentReceiptPath("intro", digest));
    await mkdir(dirname(receipt), { recursive: true });
    await writeFile(receipt, '{}');
    expect(await artifacts.fingerprint(root, "intro")).not.toBe(before);
    await writeFile(audio, Buffer.from([2, 1]));
    const edited = await artifacts.fingerprint(root, "intro");
    expect(edited).not.toBeNull();
    await rm(receipt);
    expect(await artifacts.fingerprint(root, "intro")).toBe(edited);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
