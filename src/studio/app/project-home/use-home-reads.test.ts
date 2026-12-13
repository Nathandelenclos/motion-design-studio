import { useEffect, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Project, studioClient, type VideoStatus } from "../client.js";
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

function mountHome() {
  const calls: ReturnType<typeof Promise.withResolvers<VideoStatus>>[] = [];
  const client = {
    ...studioClient("fixture"),
    readVideoStatus: vi.fn(() => {
      const read = Promise.withResolvers<VideoStatus>();
      calls.push(read);
      return read.promise;
    }),
  };
  const queue = { current: null };
  let state: Map<string, VideoStatus | Error> | undefined;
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
    calls,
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
  it("uses two slots, keeps the displayed status during refresh and ignores superseded responses", async () => {
    const home = mountHome();
    expect(home.calls).toHaveLength(2);
    home.calls[0].resolve(ready);
    await Promise.resolve();
    expect(home.calls).toHaveLength(3);

    home.refresh(1);
    expect(home.calls).toHaveLength(3);
    expect(home.current().status?.get("a")).toEqual(ready);

    home.calls[1].resolve({ ...ready, videoSlug: "b" });
    home.calls[2].resolve({ ...ready, videoSlug: "c" });
    await Promise.resolve();
    expect(home.calls).toHaveLength(5);
    expect(home.current().status).toEqual(new Map([["a", ready]]));

    const updated = { ...ready, script: "stale", nextStep: "script" } satisfies VideoStatus;
    home.calls[3].resolve(updated);
    await Promise.resolve();
    expect(home.current().status?.get("a")).toEqual(updated);
    home.close?.();
  });

  it("accepts Retry for a displayed error while the refreshed read is in flight", async () => {
    const home = mountHome();
    home.calls[0].reject(new Error("offline"));
    home.calls[1].resolve({ ...ready, videoSlug: "b" });
    await Promise.resolve();
    expect(home.current().status?.get("a")).toBeInstanceOf(Error);

    home.refresh(1);
    expect(home.current().status?.get("a")).toBeInstanceOf(Error);
    home.current().retry("a");
    expect(home.current().status?.has("a")).toBe(false);
    expect(home.calls).toHaveLength(4);

    home.calls[3].resolve(ready);
    await Promise.resolve();
    expect(home.current().status?.get("a")).toEqual(ready);
    expect(home.calls).toHaveLength(5);
    home.close?.();
  });
});
