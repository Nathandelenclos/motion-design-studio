import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { readTheme, type Theme } from "../../application/theme.js";
import { ThemeProvider, ThemeSound, useTheme } from "./theme-provider.js";

vi.mock("remotion", () => ({
  Html5Audio: ({ src }: { src: string }) => createElement("audio", { src }),
  staticFile: (path: string) => `/bundled/${path}`,
  useDelayRender: () => ({}),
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
  return renderToStaticMarkup(createElement(ThemeProvider, { theme, children }));
}

describe("the theme in a scene", () => {
  it("uses the current shared tokens in each scene", () => {
    const scenes = createElement("main", null, createElement(Scene), createElement(Scene));
    expect(render(theme, scenes).match(/#000000/g)).toHaveLength(2);
    const changed = structuredClone(tokens);
    changed.color.background.$value.hex = "#ff0000";
    expect(render(readTheme(changed), scenes).match(/#ff0000/g)).toHaveLength(2);
  });

  it("holds the scene while local fonts are still pending", () => {
    const withFont = {
      ...theme,
      tokens: {
        ...theme.tokens,
        $extensions: {
          "motion-design-studio": {
            fonts: [{ family: "Title", file: "assets/fonts/title.woff2" }],
          },
        },
      },
    };
    expect(render(withFont, createElement(Scene))).toBe("");
  });

  it("reports missing theme data to the scene author", () => {
    expect(() => renderToStaticMarkup(createElement(Scene))).toThrow("ThemeProvider");
  });

  it("plays the named sound from bundled assets", () => {
    expect(render(theme, createElement(ThemeSound, { name: "pop" }))).toContain(
      'src="/bundled/library/sfx/pop.wav"',
    );
  });

  it("fails when a scene requests an unknown sound", () => {
    expect(() => render(theme, createElement(ThemeSound, { name: "absent" }))).toThrow(
      "sounds.absent",
    );
  });
});
