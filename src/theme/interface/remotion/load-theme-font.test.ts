import { afterEach, describe, expect, it, vi } from "vitest";
import { loadThemeFont } from "./load-theme-font.js";

vi.mock("remotion", () => ({
  staticFile: (path: string) => `/bundled/${path}`,
}));
afterEach(() => vi.unstubAllGlobals());

describe("loading a theme font", () => {
  const font = {
    family: "Title",
    file: "assets/fonts/title.woff2",
    weight: 600,
  };

  it("waits for the local face to load", async () => {
    let finish!: (value: object) => void;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const load = vi.fn(() => pending);
    const FontFace = vi.fn(
      class {
        load = load;
      },
    );
    vi.stubGlobal("FontFace", FontFace);

    const ready = vi.fn();
    const loaded = loadThemeFont(font).then(ready);
    expect(FontFace).toHaveBeenCalledWith("Title", 'url("/bundled/assets/fonts/title.woff2")', {
      style: undefined,
      weight: "600",
    });
    expect(ready).not.toHaveBeenCalled();
    const face = {};
    finish(face);
    await loaded;
    expect(ready).toHaveBeenCalledWith(face);
  });

  it("identifies which local file could not be loaded", async () => {
    vi.stubGlobal(
      "FontFace",
      class {
        load() {
          return Promise.reject(new Error("not found"));
        }
      },
    );
    await expect(loadThemeFont(font)).rejects.toThrow("assets/fonts/title.woff2");
  });
});
