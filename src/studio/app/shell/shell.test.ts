import { describe, expect, it } from "vitest";
import { budgetDisplay, currentStep, readRoute, shellAction } from "./model.js";

describe("Studio shell", () => {
  it.each([
    ["#project", { screen: "Home" }],
    ["#video", { screen: "Video" }],
    ["#video/a%20b", { screen: "Video", videoId: "a b" }],
    ["#video/%", { screen: "Video" }],
    ["#render", { screen: "Render" }],
    ["#settings", { screen: "Settings" }],
  ])("recognizes route %s", (hash, route) => expect(readRoute(hash)).toEqual(route));

  it.each([
    ["script", { label: "Review script", focus: "script-title" }],
    ["voice", { label: "Ask agent about voice", focus: "agent-request" }],
    ["music", { label: "Ask agent about music", focus: "agent-request" }],
    ["review", { label: "Review comments", focus: "comments-title" }],
    ["render", { label: "Open Render", href: "#render" }],
    [null, { label: "Review video", focus: "preview-title" }],
  ] as const)("selects the workspace action for %s", (nextStep, action) => {
    expect(shellAction("Video", "demo", undefined, undefined, nextStep)).toEqual(action);
  });

  it("uses the last opened video for Continue and offers the chooser otherwise", () => {
    const video = { id: "demo", title: "Demo" };
    expect(shellAction("Home", undefined, video, video)).toEqual({ label: "Continue Demo", href: "#video/demo" });
    expect(shellAction("Home", undefined, undefined, video)).toEqual({ label: "Choose a video", href: "#video" });
    expect(shellAction("Video", undefined, undefined, video)).toEqual({ label: "Choose a video", focus: "videos" });
    expect(shellAction("Render", undefined, undefined, video)).toEqual({ label: "Back to video", href: "#video/demo" });
    expect(shellAction("Settings", undefined, undefined, undefined)).toEqual({ label: "Back to Home", href: "#project" });
  });

  it("keeps the previous status while refreshing the current video visit", () => {
    const visit = readRoute("#video/demo");
    const status = { route: visit, step: "voice" } as const;
    expect(currentStep(status, visit)).toBe("voice");
    expect(currentStep(status, readRoute("#video/other"))).toBeNull();
    expect(currentStep(status, readRoute("#video/demo"))).toBeNull();
    expect(currentStep({ route: visit, step: "music" }, visit)).toBe("music");
  });

  it.each([
    [240_000, null, "$0.24 spent · No budget set", null],
    [0, 0, "$0.00 / $0", null],
    [240_000, 1_000_000, "$0.24 / $1.00", 0.24],
    [1_020_001, 1_000_000, "$1.020001 / $1.00", 1],
  ] as const)("displays spent %d with limit %s", (spent, budget, text, fill) => {
    expect(budgetDisplay({ spent, budget })).toEqual({ text, fill });
  });
});
