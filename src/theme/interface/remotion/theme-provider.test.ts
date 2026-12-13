import {
  createElement,
  type EffectCallback,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readTheme, type Theme } from "../../application/theme.js";
import { loadThemeFont } from "./load-theme-font.js";
import { ThemeProvider, ThemeSound, useTheme } from "./theme-provider.js";

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useLayoutEffect: vi.fn(react.useLayoutEffect),
    useRef: vi.fn(react.useRef),
    useState: vi.fn(react.useState),
  };
});

vi.mock("./load-theme-font.js", () => ({ loadThemeFont: vi.fn() }));

const fontRender = vi.hoisted(() => ({
  delayRender: vi.fn(() => 42),
  continueRender: vi.fn(),
  cancelRender: vi.fn(),
}));

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

vi.mock("remotion", () => ({
  Html5Audio: ({ src }: { src: string }) => createElement("audio", { src }),
  staticFile: (path: string) => `/bundled/${path}`,
  useDelayRender: () => fontRender,
}));

const tokens = {
  color: {
    $type: "color",
    background: {
      $value: { colorSpace: "srgb", components: [0, 0, 0], hex: "#000000" },
    },
    text: {
      $value: { colorSpace: "srgb", components: [1, 1, 1], hex: "#ffffff" },
    },
  },
  type: { body: { $type: "fontFamily", $value: ["sans-serif"] } },
  space: { inset: { $type: "dimension", $value: { value: 64, unit: "px" } } },
  motion: {
    entrance: { $type: "duration", $value: { value: 667, unit: "ms" } },
    linear: { $type: "cubicBezier", $value: [0, 0, 1, 1] },
  },
};
const theme = readTheme(tokens, {
  sounds: { pop: { file: "library/sfx/pop.wav" } },
});

function Scene() {
  const { tokens } = useTheme();
  return createElement("div", {
    style: { backgroundColor: tokens.color.background.$value.hex },
  });
}

function render(theme: Theme, children: ReactNode) {
  return renderToStaticMarkup(
    createElement(ThemeProvider, { theme, children }),
  );
}

describe("the theme in a scene", () => {
  it("uses the current shared tokens in each scene", () => {
    const scenes = createElement(
      "main",
      null,
      createElement(Scene),
      createElement(Scene),
    );
    expect(render(theme, scenes).match(/#000000/g)).toHaveLength(2);
    const changed = structuredClone(tokens);
    changed.color.background.$value.hex = "#ff0000";
    expect(render(readTheme(changed), scenes).match(/#ff0000/g)).toHaveLength(
      2,
    );
  });

  it("releases the frame only after the scene commits with its local font", async () => {
    const fonts = [{ family: "Title", file: "assets/fonts/title.woff2" }];
    const withFont = readTheme({
      ...tokens,
      $extensions: { "motion-design-studio": { fonts } },
    });
    const fontFace = { family: "Title" } as FontFace;
    const registered = new Set<FontFace>();
    vi.stubGlobal("document", { fonts: registered });
    vi.mocked(loadThemeFont).mockResolvedValue(fontFace);

    const effects: EffectCallback[] = [];
    vi.mocked(useLayoutEffect).mockImplementation((effect) => {
      effects.push(effect);
    });
    const attempt = { current: null };
    vi.mocked(useRef).mockReturnValue(attempt);
    let result: unknown = null;
    const publish = vi.fn((loaded: unknown) => {
      result = loaded;
    });
    vi.mocked(useState).mockImplementation((initial?: unknown) =>
      initial === null ? [result, publish] : [initial, vi.fn()],
    );

    const scene = createElement(Scene);
    expect(render(withFont, scene)).toBe("");
    const cleanup = effects[0]?.();
    effects[1]?.();
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith([fontFace]));
    expect(registered.has(fontFace)).toBe(true);
    expect(fontRender.continueRender).not.toHaveBeenCalled();

    const nextEffect = effects.length;
    expect(render(withFont, scene)).toContain("#000000");
    // The font declarations are unchanged, so React only reruns the commit effect.
    effects[nextEffect + 1]?.();
    expect(fontRender.continueRender).toHaveBeenCalledExactlyOnceWith(42);
    cleanup?.();
    expect(registered.size).toBe(0);
  });

  it("requires a theme created by readTheme", () => {
    const plainTheme = { tokens: theme.tokens, sounds: theme.sounds };
    // @ts-expect-error A plain object lacks the validated theme brand.
    const element = ThemeProvider({ theme: plainTheme, children: null });
    expect(renderToStaticMarkup(element)).toBe("");
  });

  it("reports missing theme data to the scene author", () => {
    expect(() => renderToStaticMarkup(createElement(Scene))).toThrow(
      "ThemeProvider",
    );
  });

  it("plays the named sound from bundled assets", () => {
    expect(render(theme, createElement(ThemeSound, { name: "pop" }))).toContain(
      'src="/bundled/library/sfx/pop.wav"',
    );
  });

  it("fails when a scene requests an unknown sound", () => {
    expect(() =>
      render(theme, createElement(ThemeSound, { name: "absent" })),
    ).toThrow("sounds.absent");
  });
});
