import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useCurrentFrame } from "remotion";
import { describe, expect, it, vi } from "vitest";
import { readTheme, type Theme, type ThemeTokens } from "../../../theme/index.js";
import { useProductShotPreset } from "./use-product-shot-preset.js";

const composition = vi.hoisted(() => ({ width: 1920, height: 1080 }));

vi.mock("remotion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("remotion")>()),
  useCurrentFrame: vi.fn(),
  useVideoConfig: () => ({ fps: 30, ...composition }),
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
  type: { body: { $type: "fontFamily", $value: "sans-serif" } },
  space: { inset: { $type: "dimension", $value: { value: 64, unit: "px" } } },
  motion: {
    entrance: { $type: "duration", $value: { value: 1000, unit: "ms" } },
    linear: { $type: "cubicBezier", $value: [0, 0, 1, 1] },
  },
};

function Scene({
  capture,
  tokens,
}: {
  capture: (shot: ReturnType<typeof useProductShotPreset>) => void;
  tokens: ThemeTokens;
}) {
  capture(useProductShotPreset(tokens));
  return null;
}

function shotAt(
  frame: number,
  theme: Theme = readTheme(tokens),
  { width, height } = { width: 1920, height: 1080 },
) {
  Object.assign(composition, { width, height });
  vi.mocked(useCurrentFrame).mockReturnValue(frame);
  const capture = vi.fn<(shot: ReturnType<typeof useProductShotPreset>) => void>();
  renderToStaticMarkup(createElement(Scene, { capture, tokens: theme.tokens }));
  return capture.mock.calls[0][0];
}

describe("the product shot preset", () => {
  it("draws the same camera pose after seeking backward", () => {
    const first = shotAt(12);
    expect(shotAt(29).camera.position).not.toEqual(first.camera.position);
    expect(shotAt(12)).toEqual(first);
  });

  it("pulls the camera back for a portrait composition throughout the move", () => {
    const theme = readTheme(tokens);
    for (const frame of [0, 15, 30]) {
      const landscape = shotAt(frame, theme).camera.position;
      const portrait = shotAt(frame, theme, { width: 360, height: 640 }).camera.position;
      expect(portrait).toEqual(landscape.map((coordinate) => coordinate * (640 / 360)));
    }
  });

  it("uses the theme's camera easing for the dolly and holds its end pose", () => {
    const eased = readTheme({
      ...tokens,
      motion: {
        ...tokens.motion,
        entrance: { $type: "duration", $value: { value: 1, unit: "s" } },
        camera: { $type: "cubicBezier", $value: [0, 1, 1, 1] },
      },
    });
    expect(shotAt(15, eased).camera.position[2]).toBeLessThan(shotAt(15).camera.position[2]);
    expect(shotAt(0, eased).camera).toEqual(shotAt(0).camera);
    expect(shotAt(30, eased).camera).toEqual(shotAt(90, eased).camera);
  });

  it("uses the theme palette for the stage, light and material", () => {
    const light = {
      $value: { colorSpace: "srgb", components: [1, 0, 0], hex: "#ff0000" },
    };
    const accent = {
      $value: { colorSpace: "srgb", components: [0, 1, 0], hex: "#00ff00" },
    };
    const custom = readTheme({
      ...tokens,
      color: { ...tokens.color, light, accent },
    });
    expect(shotAt(0, custom)).toMatchObject({
      background: "#000000",
      keyLight: { color: "#ff0000" },
      material: { color: "#00ff00" },
    });
    expect(shotAt(0)).toMatchObject({
      keyLight: { color: "#ffffff" },
      material: { color: "#ffffff" },
    });
  });
});
