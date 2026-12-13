import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ComputerSettings, ProjectSettings } from "./index.js";

describe("Settings values", () => {
  it("shows safe agent identifiers and the status and source of each provider key", () => {
    const html = renderToStaticMarkup(createElement(ComputerSettings, {
      agent: {
        status: "configured", adapter: "codex", executable: "codex-acp",
        forwardedVariables: ["OPENAI_API_KEY"], mcpCommands: [],
      },
      providers: [
        { id: "openai", configured: true, source: "environment" },
        { id: "elevenlabs", configured: false, source: null },
      ],
    }));
    expect(html).toContain("codex-acp");
    expect(html).toContain("OPENAI_API_KEY");
    expect(html).toContain("Configured · Environment");
    expect(html).toContain("Not configured");
  });

  it.each([
    [null, "Budget unavailable"],
    [{ spent: 240_000, budget: null, currency: "USD" }, "No budget set"],
    [{ spent: 240_000, budget: 0, currency: "USD" }, "$0.24 / $0"],
  ] as const)("distinguishes project budget states", (budget, label) => {
    const html = renderToStaticMarkup(createElement(ProjectSettings, {
      budget, videos: [], theme: { status: "missing" },
    }));
    expect(html).toContain(label);
    expect(html).toContain("No videos available.");
    expect(html).toContain("Theme files missing.");
  });

  it.each([
    [undefined, '<p role="status">Loading video settings…</p>'],
    [null, "<p>Video settings unavailable.</p>"],
  ] as const)("distinguishes loading video settings from a failed read", (videos, message) => {
    const html = renderToStaticMarkup(createElement(ProjectSettings, {
      budget: undefined, videos, theme: { status: "missing" },
    }));
    expect(html).toContain(message);
  });

  it("shows render defaults per video and summarizes the theme", () => {
    const html = renderToStaticMarkup(createElement(ProjectSettings, {
      videos: [{ id: "test", title: "Test", format: { width: 1080, height: 1920 }, fps: 24, codec: "gif", durationInFrames: 100 }],
      budget: undefined,
      theme: { status: "configured", background: "#ffffff", text: "#000000", soundCount: 2 },
    }));
    for (const value of ["1080 × 1920", "24 fps", "gif", "#ffffff", "#000000", "Sounds</dt><dd>2"])
      expect(html).toContain(value);
  });
});
