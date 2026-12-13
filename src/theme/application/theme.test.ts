import { describe, expect, it } from "vitest";
import { readTheme, resolveThemeSound } from "./theme.js";

const tokens = () => ({
  $schema: "../.schemas/theme.json",
  color: {
    $type: "color",
    background: {
      $value: {
        colorSpace: "srgb",
        components: [0.063, 0.102, 0.18],
        hex: "#101a2e",
      },
    },
    text: {
      $value: {
        colorSpace: "srgb",
        components: [0.937, 0.965, 1],
        hex: "#eff6ff",
      },
    },
  },
  type: { body: { $type: "fontFamily", $value: ["system-ui", "sans-serif"] } },
  space: { inset: { $type: "dimension", $value: { value: 64, unit: "px" } } },
  motion: {
    entrance: { $type: "duration", $value: { value: 667, unit: "ms" } },
    linear: { $type: "cubicBezier", $value: [0, 0, 1, 1] },
  },
});

describe("reading a theme", () => {
  it("reads the default tokens", () => {
    const theme = readTheme(tokens());
    expect(theme.tokens.color.background.$value.hex).toBe("#101a2e");
    expect(theme.tokens.type.body.$value).toEqual(["system-ui", "sans-serif"]);
    expect(theme.sounds).toEqual({});
  });

  it("uses the ducking setting default for existing themes", () => {
    expect(readTheme(tokens()).musicDucking).toBe(0.65);
  });

  it.each([-0.01, 1.01])("rejects a ducking value of %s", (value) => {
    expect(() =>
      readTheme({
        ...tokens(),
        $extensions: {
          "motion-design-studio": { musicDucking: { $type: "number", $value: value } },
        },
      }),
    ).toThrow("musicDucking.$value");
  });

  it.each([
    [
      "color.background.$value.components.0",
      (data: ReturnType<typeof tokens>) => {
        data.color.background.$value.components[0] = 2;
      },
    ],
    [
      "type.body.$value",
      (data: ReturnType<typeof tokens>) => {
        data.type.body.$value = [];
      },
    ],
    [
      "space.inset.$value.unit",
      (data: ReturnType<typeof tokens>) => {
        data.space.inset.$value.unit = "banana";
      },
    ],
    [
      "motion.entrance.$value.value",
      (data: ReturnType<typeof tokens>) => {
        data.motion.entrance.$value.value = -1;
      },
    ],
    [
      "motion.linear.$value.0",
      (data: ReturnType<typeof tokens>) => {
        data.motion.linear.$value[0] = -1;
      },
    ],
    [
      "color.accent.$value",
      (data: ReturnType<typeof tokens>) => {
        Object.assign(data.color, { accent: { $value: "bad" } });
      },
    ],
  ] as const)("identifies the invalid token at %s", (path, invalidate) => {
    const data = tokens();
    invalidate(data);
    expect(() => readTheme(data)).toThrow(path);
  });

  it.each([
    "https://example.com/font.woff2",
    "assets/fonts/../face.woff2",
    "assets/fonts/%2e%2e/a.woff2",
  ])("rejects a font outside the local font assets (%s)", (file) => {
    expect(() =>
      readTheme({
        ...tokens(),
        $extensions: {
          "motion-design-studio": { fonts: [{ family: "Title", file }] },
        },
      }),
    ).toThrow("fonts.0.file");
  });

  it.each(["https://example.com/pop.wav", "library/sfx/pop.json"])(
    "reports the name of the invalid sound entry (%s)",
    (file) => {
      expect(() =>
        readTheme(tokens(), {
          sounds: { pop: { file } },
        }),
      ).toThrow("sounds.pop.file");
    },
  );
});

describe("resolving a theme sound", () => {
  const theme = readTheme(tokens(), {
    sounds: {
      pop: { file: "library/sfx/pop.wav" },
      tick: { prompt: "A short, dry tick" },
    },
  });

  it("returns the bundled file for a known name", () => {
    expect(resolveThemeSound(theme, "pop")).toBe("library/sfx/pop.wav");
  });

  it.each(["missing", "toString"])("identifies %s as an unknown sound name", (name) => {
    expect(() => resolveThemeSound(theme, name)).toThrow(`sounds.${name}`);
  });

  it("requires a file to play a sound with a generation prompt", () => {
    expect(() => resolveThemeSound(theme, "tick")).toThrow("sounds.tick.file");
  });
});
