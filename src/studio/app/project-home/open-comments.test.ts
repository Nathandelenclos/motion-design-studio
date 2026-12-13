import { describe, expect, it } from "vitest";
import type { Project } from "../client.js";
import { countOpenComments, summarizeOpenComments } from "./open-comments.js";

const videos = ["first", "second"].map((id) => ({
  id, title: id, format: { width: 1920, height: 1080 }, fps: 30, durationInFrames: 150, codec: "h264",
})) satisfies Project["videos"];

describe("Open comments", () => {
  it("counts open comments and excludes resolved ones", () => {
    expect(countOpenComments([{ status: "resolved" }, { status: "open" }, { status: "open" }])).toBe(2);
    expect(countOpenComments([{ status: "resolved" }])).toBe(0);
  });

  it.each([
    [undefined, "Loading open comments…", false, 0],
    [new Map([["first", null], ["second", null]]), "Open comments unavailable.", false, 2],
    [new Map([["first", 0], ["second", 0]]), "No open comments.", true, 0],
    [new Map([["first", 2], ["second", 1]]), "3 open comments", false, 0],
    [new Map<string, number | null>([["first", 1], ["second", null]]), "1 open comment (partial count)", false, 1],
    [new Map([["first", 1]]), "1 open comment (partial count)", false, 0],
  ] as const)("summarizes %j as %s", (counts, summary, empty, failed) => {
    expect(summarizeOpenComments(videos, counts)).toMatchObject({ summary, empty, failed });
  });

  it("links only affected videos in project order", () => {
    expect(summarizeOpenComments(videos, new Map([["second", 1], ["first", 0], ["removed", 9]])).affected)
      .toEqual([{ video: videos[1], count: 1 }]);
    expect(summarizeOpenComments(videos, new Map([["second", 1], ["first", 2]])).affected)
      .toEqual([{ video: videos[0], count: 2 }, { video: videos[1], count: 1 }]);
  });
});
