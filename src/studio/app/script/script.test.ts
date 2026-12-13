import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { studioClient } from "../client.js";
import { ScriptPanel } from "./index.js";
import { type Scene, useScript } from "./use-script.js";

vi.mock("./use-script.js", () => ({ useScript: vi.fn() }));

const scene: Scene = {
  id: "intro",
  narration: "Original",
  intent: "Introduce the video",
  targetDurationSeconds: 2,
  visualNotes: "",
  stale: false,
};

describe("Script scene disclosures", () => {
  it.each([
    ["removed", [], "This scene was removed", true],
    ["changed on disk", [{ ...scene, intent: "External edit" }], "This scene changed on disk", true],
    ["unchanged", [scene], "This scene changed on disk", false],
  ] as const)("shows a draft when its scene is %s", (_, scenes, alert, open) => {
    vi.mocked(useScript).mockReturnValue({
      snapshot: { revision: "saved", scenes: [...scenes] },
      error: "",
      refresh: vi.fn(),
      write: vi.fn(),
    });

    const markup = renderToStaticMarkup(createElement(ScriptPanel, {
      active: true,
      client: studioClient("fixture"),
      videoSlug: "example",
      revision: 1,
      drafts: new Map([[scene.id, { scene, narration: "My draft" }]]),
      changeDraft: vi.fn(),
    }));

    expect(markup).toContain(open ? '<details open="">' : "<details>");
    expect(markup.includes(alert)).toBe(open);
    expect(markup).toContain("My draft");
  });
});
