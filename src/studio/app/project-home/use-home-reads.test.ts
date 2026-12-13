import { useEffect, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Comments, type Project, studioClient, type VideoStatus } from "../client.js";
import { useHomeReads } from "./home-reads.js";

vi.mock("react", async (importOriginal) => ({
  ...await importOriginal<typeof import("react")>(),
  useEffect: vi.fn(),
  useRef: vi.fn(),
  useState: vi.fn(),
}));

const project: Project = {
  name: "Kitchen demo",
  errors: [],
  videos: ["a", "b", "c"].map((id) => ({
    id, title: id, format: { width: 1920, height: 1080 }, fps: 30, durationInFrames: 150, codec: "h264",
  })),
};
const ready: VideoStatus = {
  videoSlug: "a", script: "fresh", voice: "fresh", music: "fresh",
  review: "fresh", render: "fresh", nextStep: null,
};
const frameComment = { id: "first", startFrame: 0, endFrame: 0, text: "First frame", status: "open" } as const;

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function mountHome() {
  const statusReads: ReturnType<typeof Promise.withResolvers<VideoStatus>>[] = [];
  const commentReads: ReturnType<typeof Promise.withResolvers<Comments>>[] = [];
  const client = {
    ...studioClient("fixture"),
    readVideoStatus: vi.fn((_videoSlug: string) => {
      const read = Promise.withResolvers<VideoStatus>();
      statusReads.push(read);
      return read.promise;
    }),
  };
  const commentSlugs: string[] = [];
  vi.spyOn(client, "command").mockImplementation((name, input) => {
    expect(name).toBe("comments");
    commentSlugs.push((input as { videoSlug: string }).videoSlug);
    const read = Promise.withResolvers<Comments>();
    commentReads.push(read);
    return read.promise;
  });
  const queue = { current: null };
  let state: Map<string, VideoStatus | number | Error> | undefined;
  const render = (revision: number) => {
    vi.mocked(useEffect).mockClear();
    vi.mocked(useRef).mockReturnValueOnce(queue);
    vi.mocked(useState<typeof state>).mockReturnValueOnce([state, (update) => {
      state = typeof update === "function" ? update(state) : update;
    }]);
    return useHomeReads(client, project, revision);
  };
  render(0);
  const [[mount], [firstRefresh]] = vi.mocked(useEffect).mock.calls;
  const close = mount();
  firstRefresh();
  return {
    statusReads,
    commentReads,
    started: () => statusReads.length + commentReads.length,
    statusSlugs: () => client.readVideoStatus.mock.calls.map(([videoSlug]) => videoSlug),
    commentSlugs,
    current: () => render(0),
    refresh(revision: number) {
      render(revision);
      vi.mocked(useEffect).mock.calls[1][0]();
    },
    close,
  };
}

afterEach(() => vi.clearAllMocks());

describe("useHomeReads", () => {
  it("uses two shared slots, keeps the displayed status during refresh and ignores superseded responses", async () => {
    const home = mountHome();
    expect(home.started()).toBe(2);
    home.statusReads[0].resolve(ready);
    await flush();
    expect(home.started()).toBe(3);

    home.refresh(1);
    expect(home.started()).toBe(3);
    expect(home.current().status.get("a")).toEqual(ready);

    home.statusReads[1].resolve({ ...ready, videoSlug: "b" });
    home.commentReads[0].resolve({ path: "videos/a/comments.json", revision: null, comments: [frameComment] });
    await flush();
    expect(home.started()).toBe(5);
    expect(home.current().status).toEqual(new Map([["a", ready]]));
    expect(home.current().comments.size).toBe(0);

    const updated = { ...ready, script: "stale", nextStep: "script" } satisfies VideoStatus;
    home.statusReads[2].resolve(updated);
    await flush();
    expect(home.current().status.get("a")).toEqual(updated);
    home.close?.();
  });

  it("accepts Retry for a displayed error while the refreshed read is in flight", async () => {
    const home = mountHome();
    home.statusReads[0].reject(new Error("offline"));
    await flush();
    expect(home.current().status.get("a")).toBeInstanceOf(Error);

    home.refresh(1);
    home.statusReads[1].resolve({ ...ready, videoSlug: "b" });
    await flush();
    expect(home.statusSlugs()).toEqual(["a", "b", "a"]);
    expect(home.current().status.get("a")).toBeInstanceOf(Error);
    home.current().retry("a");
    expect(home.current().status.has("a")).toBe(false);
    expect(home.started()).toBe(4);

    home.statusReads[2].resolve(ready);
    await flush();
    expect(home.current().status.get("a")).toEqual(ready);
    expect(home.statusSlugs()).toEqual(["a", "b", "a", "b"]);
    home.close?.();
  });

  it("publishes all comment failures and retries only failed comment reads", async () => {
    const home = mountHome();
    home.statusReads[0].resolve(ready);
    home.commentReads[0].resolve({
      path: "videos/a/comments.json", revision: null,
      comments: [frameComment, { ...frameComment, id: "second", status: "resolved", note: "Done." }],
    });
    await flush();
    home.statusReads[1].reject(new Error("pipeline unavailable"));
    home.commentReads[1].reject(new Error("comments unavailable"));
    await flush();
    home.statusReads[2].resolve({ ...ready, videoSlug: "c" });
    home.commentReads[2].reject(new Error("comments unavailable"));
    await flush();

    expect(home.current().comments).toEqual(new Map<string, number | null>([["a", 1], ["b", null], ["c", null]]));
    home.current().retryComments();
    expect(home.commentSlugs).toEqual(["a", "b", "c", "b", "c"]);
    expect(home.statusSlugs()).toEqual(["a", "b", "c"]);
    expect(home.current().status.get("b")).toBeInstanceOf(Error);
    expect(home.current().comments).toEqual(new Map([["a", 1]]));

    home.commentReads[3].resolve({ path: "videos/b/comments.json", revision: null, comments: [] });
    home.commentReads[4].resolve({ path: "videos/c/comments.json", revision: null, comments: [frameComment] });
    await flush();
    expect(home.current().comments).toEqual(new Map([["a", 1], ["b", 0], ["c", 1]]));
    home.current().retryComments();
    expect(home.commentReads).toHaveLength(5);
    home.close?.();
  });
});
