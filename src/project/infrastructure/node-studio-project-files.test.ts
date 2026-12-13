import { expect, it, vi } from "vitest";
import { NodeStudioProjectFiles } from "./node-studio-project-files.js";

const { watch } = vi.hoisted(() => ({
  watch:
    vi.fn<
      (
        root: string,
        options: { recursive: boolean; signal: AbortSignal },
        listener: (event: "rename" | "change", path: string) => void,
      ) => { on(event: "error", handler: () => void): void }
    >(),
}));

vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  watch,
}));

it("classifies an atomic comment write separately from video and scene changes", () => {
  watch.mockReturnValue({ on: vi.fn() });
  const changed = vi.fn();
  new NodeStudioProjectFiles("/fixture").watch(
    changed,
    new AbortController().signal,
  );

  const emit = watch.mock.calls[0][2];
  emit("rename", "videos/example/.mds-comments.json.lock/pending");
  expect(changed).not.toHaveBeenCalled();
  emit("rename", "videos/example/comments.json");
  emit("change", "videos/example/video.json");
  emit("change", "videos/example/scenes/intro.tsx");
  expect(changed.mock.calls).toEqual([["comments"], ["data"], ["scene"]]);
});
