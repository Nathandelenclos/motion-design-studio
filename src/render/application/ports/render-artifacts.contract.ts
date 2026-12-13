import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RenderArtifacts } from "./render-artifacts.js";

const video = "videos/demo";
const output = `${video}/out/demo.mp4`;
const receipt = `${video}/render-receipts/demo.mp4.json`;
const scene = `${video}/scenes/title.tsx`;
const imported = "shared.tsx";
const binary = "assets/test.png";

export function renderArtifactsContract(artifacts: RenderArtifacts) {
  describe("render artifacts", () => {
    let temp: string;
    let root: string;

    beforeEach(async () => {
      temp = await mkdtemp(join(tmpdir(), "mds-render-artifacts-"));
      root = join(temp, "project");
      for (const dir of ["assets", `${video}/out`, `${video}/scenes`, `${video}/render-receipts`]) {
        await mkdir(join(root, dir), { recursive: true });
      }
      await writeFile(join(root, scene), "export { Title as default } from '../../../shared';\n");
      await writeFile(join(root, imported), `//${"a".repeat(65_533)}\nexport const Title = () => null;\n`);
      await writeFile(join(root, output), Buffer.from([0, 13, 10, 4]));
      await writeFile(join(root, binary), Buffer.from([0, 13, 10, 9]));
    });

    afterEach(async () => rm(temp, { recursive: true, force: true }));

    async function record() {
      const inputs = await artifacts.fingerprint(root, "demo");
      if (!inputs) throw new Error("Missing fingerprint for the fixture");
      await artifacts.record(root, output, inputs, {
        paths: [imported],
        readStartedAt: Date.now(),
      });
    }

    it("verifies the export after Git checks out scene sources and imports with CRLF", async () => {
      await record();
      const clone = join(temp, "clone");
      const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
      git("init", "--quiet");
      git("-c", "core.autocrlf=false", "add", ".");
      git("-c", "core.autocrlf=false", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
        "commit", "--quiet", "--no-gpg-sign", "-m", "Record an export");
      git("clone", "--quiet", "--no-hardlinks", "--config", "core.autocrlf=true", root, clone);

      expect(await readFile(join(clone, scene), "utf8")).toContain("\r\n");
      expect(await readFile(join(clone, imported), "utf8")).toContain("\r\n");
      await expect(artifacts.find(clone, "demo", "mp4")).resolves.toEqual({ verified: true, matches: true });
    });

    it.each([output, binary])("keeps every byte significant in %s", async (file) => {
      await record();
      const original = await readFile(join(root, file));
      await writeFile(join(root, file), Buffer.from([original[0], 10, original[3]]));

      await expect(artifacts.find(root, "demo", "mp4")).resolves.toEqual({ verified: true, matches: false });
    });

    it.each(["{invalid", '{"version":99}'])(
      "cannot verify an export with malformed receipt %s", async (contents) => {
        await writeFile(join(root, receipt), contents);

        await expect(artifacts.find(root, "demo", "mp4")).resolves.toEqual({ verified: false, matches: false });
      },
    );

    it("refuses a receipt naming an import outside the project", async () => {
      await record();
      const decoded = JSON.parse(await readFile(join(root, receipt), "utf8"));
      decoded.imports.paths = ["../outside"];
      await writeFile(join(root, receipt), JSON.stringify(decoded));

      await expect(artifacts.find(root, "demo", "mp4")).resolves.toEqual({ verified: false, matches: false });
    });

    it("keeps the export fresh when Finder adds directory metadata", async () => {
      await record();
      await writeFile(join(root, "assets/.DS_Store"), "Finder metadata");

      await expect(artifacts.find(root, "demo", "mp4")).resolves.toEqual({ verified: true, matches: true });
    });

    it("marks an MP4 receipt from before loudness normalization stale", async () => {
      await record();
      const saved = JSON.parse(await readFile(join(root, receipt), "utf8"));
      saved.inputs = await artifacts.fingerprint(root, "demo");
      await writeFile(join(root, receipt), JSON.stringify(saved));
      await expect(artifacts.find(root, "demo", "mp4")).resolves.toEqual({ verified: true, matches: false });
    });

    it("fingerprints referenced music fits while ignoring obsolete fits", async () => {
      const current = `library/music/fit-${"a".repeat(64)}.wav`;
      const obsolete = `library/music/fit-${"b".repeat(64)}.wav`;
      await mkdir(join(root, "library/music"), { recursive: true });
      await writeFile(join(root, video, "video.json"), JSON.stringify({
        $schema: "video", title: "Demo", render: { codec: "h264" },
        format: { width: 1920, height: 1080 }, fps: 30,
        musicBeds: [{
          trackId: "cue", startSeconds: 0, endSeconds: 1,
          fit: { file: current, fps: 30, durationInFrames: 30 },
        }],
      }));
      await writeFile(join(root, current), Buffer.of(0, 1));
      await record();
      await writeFile(join(root, obsolete), Buffer.of(0, 2));
      await expect(artifacts.find(root, "demo", "mp4")).resolves.toEqual({ verified: true, matches: true });
      await writeFile(join(root, current), Buffer.of(0, 3));
      await expect(artifacts.find(root, "demo", "mp4")).resolves.toEqual({ verified: true, matches: false });
    });

    it("preserves a receipt replaced by another writer before recording", async () => {
      await record();
      const replacement = `${await readFile(join(root, receipt), "utf8")}\n`;
      await writeFile(join(root, receipt), replacement);

      await expect(record()).rejects.toMatchObject({ code: "EEXIST" });
      expect(await readFile(join(root, receipt), "utf8")).toBe(replacement);
    });
  });
}
