import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { GitHubRemotionSkills } from "./github-remotion-skills.js";

function archive(...paths: string[]) {
  const entries = paths.flatMap((path) => {
    const header = Buffer.alloc(512);
    header.write(`skills-fixture/skills/${path}`);
    header.write("00000000001\0", 124);
    header.write("0", 156);
    header.write("ustar\0", 257);
    const data = Buffer.alloc(512, 0);
    data.write("x");
    return [header, data];
  });
  return gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
}

describe("official Remotion skills", () => {
  it("reads only the skill trees from the verified archive", async () => {
    const bytes = archive("remotion-markup/SKILL.md", "remotion-markup/animation.md");
    const fetch = vi.fn(async () => new Response(Uint8Array.from(bytes)));
    const digest = createHash("sha256").update(bytes).digest("hex");

    expect(await new GitHubRemotionSkills(fetch, digest).load()).toEqual([
      {
        name: "remotion-markup",
        files: new Map([
          ["SKILL.md", Buffer.from("x")],
          ["animation.md", Buffer.from("x")],
        ]),
      },
    ]);
    expect(fetch).toHaveBeenCalledWith(
      "https://codeload.github.com/remotion-dev/skills/tar.gz/95b307d6c8b2de01548b5c8f8a1e396c18c83bbd",
      expect.objectContaining({ redirect: "error", signal: expect.any(AbortSignal) }),
    );
  });

  it("discards the entire response if its checksum differs from the pin", async () => {
    const bytes = archive("remotion-markup/SKILL.md");
    const fetch = async () => new Response(Uint8Array.from(bytes));

    expect(await new GitHubRemotionSkills(fetch).load()).toBeUndefined();
  });

  it("discards the entire archive if a skill path escapes its directory", async () => {
    const bytes = archive("remotion-markup/SKILL.md", "remotion-markup/../external.md");
    const fetch = async () => new Response(Uint8Array.from(bytes));
    const digest = createHash("sha256").update(bytes).digest("hex");

    expect(await new GitHubRemotionSkills(fetch, digest).load()).toBeUndefined();
  });
});
