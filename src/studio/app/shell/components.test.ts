import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BudgetGauge, PrimaryAction, ShellEmptyState, StudioRail } from "./index.js";

describe("Studio shell components", () => {
  it("marks the current rail link and returns to the last video", () => {
    const html = renderToStaticMarkup(createElement(StudioRail, { screen: "Video", lastVideo: "my demo" }));
    expect(html).toContain('aria-label="Studio"');
    expect(html).toContain('href="#video/my%20demo" aria-current="page">Video</a>');
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  });

  it("opens the chooser on the rail before any video is selected", () => {
    const html = renderToStaticMarkup(createElement(StudioRail, { screen: "Home" }));
    expect(html).toContain('href="#video">Video</a>');
  });

  it("announces the budget text in a live status in every state", () => {
    const unavailable = renderToStaticMarkup(createElement(BudgetGauge, { budget: null }));
    expect(unavailable).toContain('role="status">Budget unavailable</span>');

    const loading = renderToStaticMarkup(createElement(BudgetGauge, { budget: undefined }));
    expect(loading).toContain('role="status">Loading budget…</span>');

    const ready = renderToStaticMarkup(createElement(BudgetGauge, { budget: { spent: 240_000, budget: 1_000_000, currency: "USD" } }));
    expect(ready).toContain('role="status">$0.24 / $1.00</span>');
    expect(ready).toContain('<meter value="0.24" aria-label="Budget used"');
  });

  it("renders a link for navigation and a button for focus", () => {
    const link = renderToStaticMarkup(createElement(PrimaryAction, { action: { label: "Open Render", href: "#render" } }));
    expect(link).toContain('href="#render">Open Render</a>');
    const button = renderToStaticMarkup(createElement(PrimaryAction, { action: { label: "Review script", focus: "script-title" } }));
    expect(button).toContain('type="button">Review script</button>');
  });

  it.each([
    ["Render", "No renders yet", "Choose a video to render"],
    ["Settings", "No project settings yet", "Go to Appearance"],
  ] as const)("shows a title and next step in the %s empty state", (screen, title, action) => {
    const html = renderToStaticMarkup(createElement(ShellEmptyState, { screen }));
    expect(html).toContain(`<h2 id="shell-empty-title">${title}</h2>`);
    expect(html).toContain(`>${action}</`);
  });
});
