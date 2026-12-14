import { createElement, useEffect, useRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { studioClient } from "../client.js";
import { AgentPanel } from "./index.js";
import { type Entry, useAgent } from "./use-agent.js";

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return { ...react, useEffect: vi.fn(), useRef: vi.fn(react.useRef) };
});

vi.mock("./use-agent.js", () => ({ useAgent: vi.fn() }));

const session = "session";
const permission = {
  type: "permission", session, id: "edit",
  request: { title: "Edit scene", effect: "edit", target: "tracked.txt", canAllow: true },
} as const;
const client = studioClient("fixture");

function panel(entries: Entry[], props: Partial<Parameters<typeof AgentPanel>[0]> = {}) {
  vi.mocked(useAgent).mockReturnValue({
    session: { id: session, working: false, entries }, connected: true, busy: false, error: "", launch: undefined,
    answer: vi.fn(), reconnect: vi.fn(), cancel: vi.fn(), preview: vi.fn(), start: vi.fn(), message: vi.fn(), stop: vi.fn(),
  });
  return renderToStaticMarkup(createElement(AgentPanel, {
    client, videoSlug: "example", active: true, onAnnouncement: vi.fn(), onStatus: vi.fn(), onFinished: vi.fn(),
    ...props,
  }));
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("shows conversation entries as text and names each pending permission action by its target", () => {
  const entries: Entry[] = [
    { at: 1, event: { type: "message", session, turn: 1, text: "Check the scene" } },
    { at: 2, event: { type: "output", session, turn: 1, text: "<b>Checking</b>" } },
    { at: 3, event: permission },
  ];
  const html = panel(entries);
  expect(html).toContain("<h3>You</h3>");
  expect(html).toContain("<h3>Agent reply</h3>");
  expect(html).toContain("&lt;b&gt;Checking&lt;/b&gt;");
  expect(html).toContain('aria-label="Deny: Edit scene (tracked.txt)"');
  expect(html).toContain('aria-label="Allow once: Edit scene (tracked.txt)"');
  const decided = panel([{ at: 3, event: permission, outcome: "denied" }]);
  expect(decided).toContain('role="status">Denied');
  expect(decided).not.toContain('aria-label="Allow once:');
  expect(decided).not.toContain('aria-label="Deny:');
});

it("shows per-file disclosures, unavailable text and omitted changes in the result", () => {
  const html = panel([{ at: 1, event: {
    type: "finished", session, reason: "Stopped", cleanupUncertain: false,
    review: {
      priorEdits: false, uncertain: false, untracked: ["new.txt"],
      staged: { files: [], omitted: false },
      unstaged: { omitted: true, files: [
        { path: "tracked.txt", additions: 1, removals: 1, lines: ["-before", "+after"] },
        { path: "binary", additions: 0, removals: 0, lines: null },
      ] },
    },
  } }]);
  expect(html).toContain("Staged changes cleared.");
  expect(html).toContain("<details><summary><code>tracked.txt</code> <span>+1 / −1</span></summary>");
  expect(html).toContain("<pre>-before\n+after</pre>");
  expect(html).toContain("Text diff unavailable.");
  expect(html).toContain("Some changes could not be displayed safely.");
  expect(html).toContain("<code>new.txt</code>");
});

it("announces tool failures in a live region outside the conversation log", () => {
  const step = { type: "tool-step", session, turn: 1, id: 1, title: "Edit scene", kind: "edit" } as const;
  expect(panel([{ at: 1, event: { ...step, status: "completed" } }])).not.toContain("Agent tool failed:");
  const html = panel([{ at: 1, event: { ...step, status: "failed" } }]);
  expect(html).toContain('aria-live="polite"><p>Agent tool failed: Edit scene</p></div><div id="agent-conversation"');
  expect(html).toContain("Tool · edit · Failed");
});

it.each([true, false])("announces a new permission and only moves focus with an active panel (%s)", (active) => {
  const onAnnouncement = vi.fn();
  const button = {};
  const focus = vi.fn();
  const getElementById = vi.fn(() => ({ focus }));
  vi.stubGlobal("document", { activeElement: button, getElementById });
  const previous = { current: [] };
  vi.mocked(useRef).mockReturnValueOnce({ current: null })
    .mockReturnValueOnce({ current: null })
    .mockReturnValueOnce({ current: { contains: (element: unknown) => element === button } })
    .mockReturnValueOnce(previous);
  const html = panel([{ at: 1, event: permission }], { active, onAnnouncement });
  const [announce] = vi.mocked(useEffect).mock.calls[0];
  announce();
  announce();
  expect(onAnnouncement).toHaveBeenCalledExactlyOnceWith("Agent permission requested.");
  if (active) {
    const headingId = html.match(/<h3 id="([^"]+)" tabindex="-1">Agent permission/)?.[1];
    expect(headingId).toBeDefined();
    expect(getElementById).toHaveBeenCalledExactlyOnceWith(headingId);
    expect(focus).toHaveBeenCalledTimes(1);
  } else {
    expect(focus).not.toHaveBeenCalled();
  }
});
