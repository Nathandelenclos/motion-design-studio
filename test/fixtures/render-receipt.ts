import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NodeRenderArtifacts } from "../../src/render/infrastructure/node-render-artifacts.js";

export async function writeRenderReceiptFixture(project: string, videoSlug: string) {
  const artifacts = new NodeRenderArtifacts();
  const fingerprint = await artifacts.fingerprint(project, videoSlug);
  if (!fingerprint) throw new Error("Missing fixture fingerprint");
  const directory = `videos/${videoSlug}`;
  const media = `${directory}/out/${videoSlug}.mp4`;
  await writeFile(join(project, media), "Fixture media");
  await artifacts.record(project, media, fingerprint, {
    paths: [`${directory}/scenes/intro.tsx`], readStartedAt: Date.now(),
  });
  return [media, `${directory}/render-receipts/${videoSlug}.mp4.json`];
}
