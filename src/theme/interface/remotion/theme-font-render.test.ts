import { afterEach, describe, expect, it, vi } from "vitest";
import { loadThemeFont } from "./load-theme-font.js";
import { startThemeFontRender, type ThemeFontResult } from "./theme-font-render.js";

vi.mock("./load-theme-font.js", () => ({ loadThemeFont: vi.fn() }));

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

const fonts = [{ family: "Title", file: "assets/fonts/title.woff2" }];
const titleFace = { family: "Title" } as FontFace;

function setup() {
  const registered = new Set<FontFace>();
  vi.stubGlobal("document", { fonts: registered });
  const render = {
    delayRender: vi.fn(() => 42),
    continueRender: vi.fn(),
    cancelRender: vi.fn(),
  };
  const publish = vi.fn<(result: ThemeFontResult) => void>();
  return { registered, render, publish };
}

describe("rendering a scene with local theme fonts", () => {
  it("waits for the font and releases the frame only after the scene commits", async () => {
    const { registered, render, publish } = setup();
    const load = Promise.withResolvers<FontFace>();
    vi.mocked(loadThemeFont).mockReturnValue(load.promise);

    const attempt = startThemeFontRender(fonts, render, publish);
    expect(render.delayRender).toHaveBeenCalledOnce();
    expect(publish).not.toHaveBeenCalled();
    expect(registered.size).toBe(0);
    expect(render.continueRender).not.toHaveBeenCalled();

    load.resolve(titleFace);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith([titleFace]));
    expect(registered.has(titleFace)).toBe(true);
    expect(render.continueRender).not.toHaveBeenCalled();

    attempt.commit(publish.mock.calls[0][0]);
    expect(render.continueRender).toHaveBeenCalledExactlyOnceWith(42);
    attempt.cleanup();
    expect(registered.size).toBe(0);
    expect(render.continueRender).toHaveBeenCalledOnce();
  });

  it("waits for fonts to be registered again when effects restart with an earlier result", async () => {
    const { registered, render, publish } = setup();
    vi.mocked(loadThemeFont).mockResolvedValueOnce(titleFace);
    const first = startThemeFontRender(fonts, render, publish);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());

    const previousResult = publish.mock.calls[0][0];
    first.cleanup();
    expect(registered.size).toBe(0);

    const reload = Promise.withResolvers<FontFace>();
    const reloadedFace = { family: "Title" } as FontFace;
    vi.mocked(loadThemeFont).mockReturnValueOnce(reload.promise);
    render.delayRender.mockReturnValueOnce(43);
    const second = startThemeFontRender(fonts, render, publish);
    second.commit(previousResult);
    expect(render.continueRender.mock.calls).toEqual([[42]]);

    reload.resolve(reloadedFace);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
    second.commit(previousResult);
    expect(render.continueRender.mock.calls).toEqual([[42]]);
    expect(registered.has(reloadedFace)).toBe(true);

    second.commit(publish.mock.calls[1][0]);
    expect(render.continueRender.mock.calls).toEqual([[42], [43]]);
  });

  it("cancels the frame with the font loading error", async () => {
    const { registered, render, publish } = setup();
    const error = new Error("Could not load theme font");
    vi.mocked(loadThemeFont).mockRejectedValue(error);

    const attempt = startThemeFontRender(fonts, render, publish);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith(error));
    attempt.commit(error);

    expect(render.cancelRender).toHaveBeenCalledExactlyOnceWith(error);
    expect(render.continueRender).not.toHaveBeenCalled();
    expect(registered.size).toBe(0);
  });

  it.each(["success", "failure"] as const)(
    "releases the frame on unmount and ignores a late load %s",
    async (outcome) => {
      const { registered, render, publish } = setup();
      const load = Promise.withResolvers<FontFace>();
      vi.mocked(loadThemeFont).mockReturnValue(load.promise);

      const attempt = startThemeFontRender(fonts, render, publish);
      attempt.cleanup();
      expect(render.continueRender).toHaveBeenCalledExactlyOnceWith(42);

      if (outcome === "success") load.resolve(titleFace);
      else load.reject(new Error("Could not load theme font"));
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(registered.size).toBe(0);
      expect(publish).not.toHaveBeenCalled();
      expect(render.cancelRender).not.toHaveBeenCalled();
    },
  );
});
