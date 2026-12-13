import { describe, expect, it } from "vitest";
import { createProjectManifest } from "./project-manifest.js";

describe("project manifest", () => {
  it("creates an immutable manifest for the current format", () => {
    const manifest = createProjectManifest("Un projet d'animation");

    expect(manifest).toEqual({
      name: "Un projet d'animation",
      formatVersion: 1,
    });
    expect(Object.isFrozen(manifest)).toBe(true);
  });

  it.each(["", "  ", "bad\u0000name"])("rejects an invalid name %j", (name) => {
    expect(() => createProjectManifest(name)).toThrow("Invalid project name");
  });
});
