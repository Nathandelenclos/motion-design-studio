import { describe, expect, it } from "vitest";
import { studioPipelineSteps, summarizeVideoStatus } from "./video-status.js";

describe("Studio video status", () => {
  it.each([
    ["script", "voice"],
    ["voice", "music"],
    ["music", "review"],
    ["review", "render"],
    ["render", "render"],
  ] as const)("selects %s before later steps need work", (first, later) => {
    const steps = studioPipelineSteps.map((step) => ({
      step,
      state: step === first ? "stale" as const : step === later ? "missing" as const : "fresh" as const,
    })).reverse();
    expect(summarizeVideoStatus("example", steps).nextStep).toBe(first);
  });

  it("reports a missing voice over a stale one and stale music over fresh music", () => {
    expect(summarizeVideoStatus("example", [
      { step: "script", state: "fresh" },
      { step: "voice", state: "stale" },
      { step: "voice", state: "missing" },
      { step: "voice", state: "fresh" },
      { step: "music", state: "fresh" },
      { step: "music", state: "stale" },
      { step: "music", state: "fresh" },
      { step: "review", state: "fresh" },
      { step: "render", state: "fresh" },
    ])).toEqual({
      videoSlug: "example",
      script: "fresh",
      voice: "missing",
      music: "stale",
      review: "fresh",
      render: "fresh",
      nextStep: "voice",
    });
  });

  it("has no next step when the five Studio steps are fresh", () => {
    const steps = studioPipelineSteps.map((step) => ({ step, state: "fresh" as const }));
    expect(summarizeVideoStatus("example", [
      ...steps,
      { step: "brief", state: "missing" },
      { step: "ducking", state: "stale" },
    ]).nextStep).toBeNull();
  });
});
